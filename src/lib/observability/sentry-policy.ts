import type * as Sentry from "@sentry/nextjs";
import type {
  Breadcrumb,
  ErrorEvent,
  EventHint,
  Log,
  Metric,
} from "@sentry/nextjs";

import { maskEmailsInText } from "~/lib/logging/mask";
import { isVercelPreview } from "~/lib/runtime-env";

const SUPABASE_AUTH_COLD_START_MESSAGE = "Tenant or user not found";
const MAX_SANITIZE_DEPTH = 64;
const MAX_CAUSE_DEPTH = 10;

// Patterns are anchored so user text deep inside a message cannot raise a P1,
// but each must accept the exact string production stores: Supavisor sends
// `(EMAXCONN) max client connections reached, limit: 200` (parenthesized code,
// 2026-12-10 outage) and postgres-js prefixes its timeout codes with `write `.
const EMAXCONN_MESSAGE_PATTERN =
  /^(?:FATAL:\s*)?(?:Max client connections reached|MaxClients?InSessionMode:|max clients reached\b|no more connections allowed \(max_client_conn\)|\(?EMAXCONN\b)/iu;
const QUERY_TIMEOUT_MESSAGE_PATTERN =
  /^(?:(?:write\s+)?\(?QUERY_TIMEOUT\b|Query read timeout\b)/iu;
const CONNECT_TIMEOUT_MESSAGE_PATTERN =
  /^(?:(?:write\s+)?\(?CONNECT_TIMEOUT\b|timeout exceeded when trying to connect\b)/iu;
const SERIALIZED_QUERY_CANCELED_PATTERN =
  /^(?:57014:|canceling statement due to (?:user request|statement timeout))/iu;
const DRIZZLE_WRAPPER_MESSAGE_PREFIX = "Failed query:";
// Drizzle's `DrizzleQueryError` message is `Failed query: <sql>\nparams: <bind
// values>`. The bind values are user data (ids, UUIDs, free text), so every
// outbound string keeps the SQL and replaces the values. The replacement runs
// to the end of the string, or to the first V8 stack frame line when the text
// is a whole stack (a log attribute, a chained cause). The line break may be a
// real newline or, in text that was JSON-encoded before it reached a hook, the
// two characters `\n`.
const DRIZZLE_QUERY_PARAMS_PATTERN =
  /(Failed query: [\s\S]*?(?:\n|\\n)params: )[\s\S]*?(?=(?:\n|\\n) {4}at |$)/gu;
/** Text that replaces the bind values of a Drizzle `Failed query` message. */
export const REDACTED_QUERY_PARAMS = "[redacted]";

/**
 * Indexed DB/pooler error codes surfaced as the Sentry `db_error_code` tag.
 * Covers both `postgres-js` (explicit `.code`) and `node-postgres` (`pg`,
 * message-matched timeouts) plus fail-closed response integrity failures.
 */
export type DbAlertErrorCode =
  | "DB_RESPONSE_INTEGRITY"
  | "EMAXCONN"
  | "QUERY_TIMEOUT"
  | "CONNECT_TIMEOUT"
  | "57014";

/**
 * Indexed alert routing tier surfaced as the Sentry `alert_tier` tag:
 * - `p0`: data integrity breach or commit-loss tripwire (instant page; never downgraded)
 * - `p1`: DB/pooler degradation or platform kill (<5 min page; never downgraded)
 * - `p2`: normal primary-path error
 * - `best_effort`: tolerated post-commit / non-critical failure
 */
export type AlertTier = "p0" | "p1" | "p2" | "best_effort";

export interface SentryErrorTags {
  readonly best_effort: "true" | "false";
  readonly alert_tier: AlertTier;
  readonly db_error_code?: DbAlertErrorCode;
}

const ALERT_TIER_PRIORITY: Record<AlertTier, number> = {
  p0: 4,
  p1: 3,
  p2: 2,
  best_effort: 1,
};

/**
 * Codes that mean the database or pooler is unavailable, not that one query is
 * wrong. Every event carrying one groups into a single Sentry issue per code
 * (`["db-outage", code]`), so one outage is one issue rather than one issue per
 * failed SQL statement. `DB_RESPONSE_INTEGRITY` and constraint violations
 * (23xxx, untagged) keep default grouping: each points at a distinct bug.
 */
const DB_OUTAGE_ERROR_CODES: ReadonlySet<DbAlertErrorCode> = new Set([
  "EMAXCONN",
  "QUERY_TIMEOUT",
  "CONNECT_TIMEOUT",
  "57014",
]);

/** First fingerprint element of an outage-class DB error event. */
export const DB_OUTAGE_FINGERPRINT = "db-outage";

const DB_ERROR_CODE_PRIORITY: Record<DbAlertErrorCode, number> = {
  DB_RESPONSE_INTEGRITY: 5,
  EMAXCONN: 4,
  QUERY_TIMEOUT: 3,
  CONNECT_TIMEOUT: 2,
  "57014": 1,
};

interface ClassifiedErrorSignal {
  readonly alertTier?: "p0" | "p1";
  readonly dbErrorCode?: DbAlertErrorCode;
}

function isAlertTier(value: unknown): value is AlertTier {
  return (
    value === "p0" ||
    value === "p1" ||
    value === "p2" ||
    value === "best_effort"
  );
}

function isDbAlertErrorCode(value: unknown): value is DbAlertErrorCode {
  return (
    value === "DB_RESPONSE_INTEGRITY" ||
    value === "EMAXCONN" ||
    value === "QUERY_TIMEOUT" ||
    value === "CONNECT_TIMEOUT" ||
    value === "57014"
  );
}

function pickHigherTier(a: AlertTier, b: AlertTier): AlertTier {
  return ALERT_TIER_PRIORITY[a] >= ALERT_TIER_PRIORITY[b] ? a : b;
}

function pickHigherDbErrorCode(
  a: DbAlertErrorCode | undefined,
  b: DbAlertErrorCode | undefined
): DbAlertErrorCode | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return DB_ERROR_CODE_PRIORITY[a] >= DB_ERROR_CODE_PRIORITY[b] ? a : b;
}

function mergeSignals(
  current: ClassifiedErrorSignal,
  candidate: ClassifiedErrorSignal
): ClassifiedErrorSignal {
  if (current.alertTier === undefined) return candidate;
  if (candidate.alertTier === undefined) return current;

  const currentPriority = ALERT_TIER_PRIORITY[current.alertTier];
  const candidatePriority = ALERT_TIER_PRIORITY[candidate.alertTier];
  if (currentPriority > candidatePriority) return current;
  if (candidatePriority > currentPriority) return candidate;

  const dbErrorCode = pickHigherDbErrorCode(
    current.dbErrorCode,
    candidate.dbErrorCode
  );
  return {
    alertTier: current.alertTier,
    ...(dbErrorCode !== undefined && { dbErrorCode }),
  };
}

function readStringProperty(value: object, key: string): string | undefined {
  try {
    const prop: unknown = Reflect.get(value, key);
    return typeof prop === "string" ? prop : undefined;
  } catch {
    return undefined;
  }
}

function classifySingleLink(
  name: string | undefined,
  code: string | undefined,
  message: string | undefined,
  matchSerializedQueryCanceled: boolean
): ClassifiedErrorSignal {
  if (name === "DbResponseIntegrityError" || code === "DB_RESPONSE_INTEGRITY") {
    return { alertTier: "p0", dbErrorCode: "DB_RESPONSE_INTEGRITY" };
  }
  if (name === "IssueCommitVerificationError") {
    return { alertTier: "p0" };
  }

  // DrizzleQueryError embeds the SQL and bound parameters in `Failed query: …`.
  // Skip message matching on that wrapper so user-supplied text never triggers
  // a false P1 alert; the underlying driver error is classified on `.cause`.
  const matchableMessage =
    message !== undefined && !message.startsWith(DRIZZLE_WRAPPER_MESSAGE_PREFIX)
      ? message
      : undefined;

  if (
    code === "EMAXCONN" ||
    (matchableMessage !== undefined &&
      EMAXCONN_MESSAGE_PATTERN.test(matchableMessage))
  ) {
    return { alertTier: "p1", dbErrorCode: "EMAXCONN" };
  }
  if (
    code === "QUERY_TIMEOUT" ||
    (matchableMessage !== undefined &&
      QUERY_TIMEOUT_MESSAGE_PATTERN.test(matchableMessage))
  ) {
    return { alertTier: "p1", dbErrorCode: "QUERY_TIMEOUT" };
  }
  if (
    code === "CONNECT_TIMEOUT" ||
    (matchableMessage !== undefined &&
      CONNECT_TIMEOUT_MESSAGE_PATTERN.test(matchableMessage))
  ) {
    return { alertTier: "p1", dbErrorCode: "CONNECT_TIMEOUT" };
  }
  if (
    code === "57014" ||
    (matchSerializedQueryCanceled &&
      matchableMessage !== undefined &&
      SERIALIZED_QUERY_CANCELED_PATTERN.test(matchableMessage))
  ) {
    return { alertTier: "p1", dbErrorCode: "57014" };
  }
  return {};
}

function classifyErrorSignal(error: unknown): ClassifiedErrorSignal {
  let result: ClassifiedErrorSignal = {};
  let current: unknown = error;
  const seen = new Set<object>();

  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (typeof current !== "object" || current === null) break;
    if (seen.has(current)) break;
    seen.add(current);

    const name = readStringProperty(current, "name");
    const code = readStringProperty(current, "code");
    const message = readStringProperty(current, "message");
    result = mergeSignals(
      result,
      classifySingleLink(name, code, message, false)
    );

    let next: unknown;
    try {
      next = Reflect.get(current, "cause");
    } catch {
      break;
    }
    current = next;
  }

  return result;
}

function classifySerializedEventSignal(
  event: ErrorEvent
): ClassifiedErrorSignal {
  let result: ClassifiedErrorSignal = {};
  const values = event.exception?.values;
  if (Array.isArray(values)) {
    for (const exception of values) {
      result = mergeSignals(
        result,
        classifySingleLink(exception.type, undefined, exception.value, true)
      );
    }
  }
  return result;
}

/**
 * Build indexed Sentry alert tags (`best_effort`, `alert_tier`, and optional
 * `db_error_code`) from an error and its reporting context. P0/P1 errors are
 * never downgraded to `best_effort`.
 */
export function buildSentryErrorTags(
  error: unknown,
  options: { bestEffort?: boolean | undefined } = {}
): SentryErrorTags {
  const isBestEffort = options.bestEffort === true;
  const signal = classifyErrorSignal(error);
  const alertTier: AlertTier =
    signal.alertTier ?? (isBestEffort ? "best_effort" : "p2");

  return {
    best_effort: isBestEffort ? "true" : "false",
    alert_tier: alertTier,
    ...(signal.dbErrorCode !== undefined && {
      db_error_code: signal.dbErrorCode,
    }),
  };
}

function readPinpointBestEffortContext(event: ErrorEvent): boolean | undefined {
  try {
    const pinpoint: unknown = event.contexts?.["pinpoint"];
    if (typeof pinpoint !== "object" || pinpoint === null) return undefined;
    const raw: unknown = Reflect.get(pinpoint, "bestEffort");
    return typeof raw === "boolean" ? raw : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Enrich an outgoing Sentry error event with indexed alert tags (`best_effort`,
 * `alert_tier`, and optional `db_error_code`).
 *
 * Intentionally runs only when an exception or `contexts.pinpoint.bestEffort`
 * is present: hint-less `Sentry.captureMessage` events without pinpoint context
 * are left untagged (and caught by the primary-path alert's negated filters in
 * `docs/runbooks/sentry-alert-best-effort.md`).
 * Runs even if `reportError` already tagged the event so a direct caller
 * passing partial/lower tags can never downgrade a P0/P1 exception.
 *
 * On a frozen/non-writable `event`, returns a shallow clone carrying the
 * enriched `tags` so P0/P1 alerts still route accurately; `sanitizeChannelPayload`
 * still runs afterward as the fail-closed PII boundary.
 */
function enrichSentryEventTags(
  event: ErrorEvent,
  hint?: EventHint
): ErrorEvent {
  const existingTags = event.tags;
  const existingBestEffortTag = existingTags?.["best_effort"];
  const contextBestEffort = readPinpointBestEffortContext(event);
  const isBestEffort =
    existingBestEffortTag === "true" || contextBestEffort === true;

  const originalSignal =
    hint?.originalException !== undefined
      ? classifyErrorSignal(hint.originalException)
      : {};
  const eventSignal = classifySerializedEventSignal(event);
  const signal = mergeSignals(originalSignal, eventSignal);

  const shouldEnrich =
    signal.alertTier !== undefined ||
    signal.dbErrorCode !== undefined ||
    hint?.originalException !== undefined ||
    contextBestEffort !== undefined;

  if (!shouldEnrich) return event;

  const existingTierRaw = existingTags?.["alert_tier"];
  const existingTier = isAlertTier(existingTierRaw)
    ? existingTierRaw
    : undefined;
  const computedTier: AlertTier =
    signal.alertTier ?? (isBestEffort ? "best_effort" : "p2");
  const alertTier =
    existingTier !== undefined
      ? pickHigherTier(existingTier, computedTier)
      : computedTier;

  const existingDbCodeRaw = existingTags?.["db_error_code"];
  const existingDbCode = isDbAlertErrorCode(existingDbCodeRaw)
    ? existingDbCodeRaw
    : undefined;
  const signalMatchesWinningTier =
    signal.alertTier === undefined || signal.alertTier === alertTier;
  const dbErrorCode = signalMatchesWinningTier
    ? pickHigherDbErrorCode(existingDbCode, signal.dbErrorCode)
    : existingDbCode;

  const bestEffortTag: "true" | "false" =
    existingBestEffortTag === "true" || existingBestEffortTag === "false"
      ? existingBestEffortTag
      : isBestEffort
        ? "true"
        : "false";

  const nextTags = {
    ...existingTags,
    best_effort: bestEffortTag,
    alert_tier: alertTier,
    ...(dbErrorCode !== undefined && { db_error_code: dbErrorCode }),
  };

  try {
    event.tags = nextTags;
    return event;
  } catch {
    return { ...event, tags: nextTags };
  }
}

/**
 * Group an outage-class DB error event (`db_error_code` tag in
 * `DB_OUTAGE_ERROR_CODES`) into one Sentry issue per code. Reads the final tag
 * rather than the exception class, because production minifies class names
 * (`m`, `f`). On a frozen event, returns a shallow clone carrying the
 * fingerprint.
 */
function groupDbOutageEvent(event: ErrorEvent): ErrorEvent {
  const code = event.tags?.["db_error_code"];
  if (!isDbAlertErrorCode(code) || !DB_OUTAGE_ERROR_CODES.has(code)) {
    return event;
  }

  const fingerprint = [DB_OUTAGE_FINGERPRINT, code];
  try {
    event.fingerprint = fingerprint;
    if (event.fingerprint === fingerprint) return event;
  } catch {
    // Frozen or sealed event: fall through to the clone.
  }
  return { ...event, fingerprint };
}

type SentryInitOptions = Parameters<typeof Sentry.init>[0];
type SentrySpan = Parameters<
  NonNullable<SentryInitOptions["beforeSendSpan"]>
>[0];
type SpanCorrelation = Pick<
  SentrySpan,
  "is_segment" | "span_id" | "start_timestamp" | "status" | "trace_id"
> &
  Partial<Pick<SentrySpan, "end_timestamp" | "parent_span_id">>;

const FALLBACK_SPAN_CORRELATION = {
  is_segment: false,
  span_id: "0000000000000001",
  start_timestamp: 0,
  status: "ok",
  trace_id: "00000000000000000000000000000001",
} satisfies SpanCorrelation;

/** Name carried by a span whose real name could not be sanitized in place. */
const REDACTED_SPAN_NAME = "[redacted]";

const CAPTURED_URL_DETAIL_KEYS = new Set([
  "http.fragment",
  "http.query",
  "query_string",
  "url.fragment",
  "url.query",
]);

/** Strict, explicit collection contract shared by browser, server, and edge. */
export const SENTRY_DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: { request: false, response: false },
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  databaseQueryData: false,
  stackFrameVariables: false,
  frameContextLines: 7,
} satisfies NonNullable<SentryInitOptions["dataCollection"]>;

/**
 * Remove query and fragment data from a captured URL while preserving its
 * scheme, host, and path. URL-looking values are recognized even when nested
 * under a neutral array index; URL-named fields are handled defensively too.
 */
function stripCapturedUrlDetails(value: string, key: string): string {
  const normalizedKey = key.toLowerCase();
  const hasUrlKey =
    normalizedKey === "url" ||
    normalizedKey === "href" ||
    normalizedKey === "uri" ||
    normalizedKey.endsWith(".url") ||
    normalizedKey.endsWith("_url") ||
    normalizedKey.endsWith("-url") ||
    normalizedKey.endsWith("url");
  const looksLikeUrl =
    /^[a-z][a-z\d+.-]*:\/\//iu.test(value) || /^\/{1,2}[^/]/u.test(value);

  if (!hasUrlKey && !looksLikeUrl) return value;

  const queryIndex = value.indexOf("?");
  const fragmentIndex = value.indexOf("#");
  const cutAt =
    queryIndex === -1
      ? fragmentIndex
      : fragmentIndex === -1
        ? queryIndex
        : Math.min(queryIndex, fragmentIndex);

  return cutAt === -1 ? value : value.slice(0, cutAt);
}

function stripDrizzleQueryParams(value: string): string {
  if (!value.includes(DRIZZLE_WRAPPER_MESSAGE_PREFIX)) return value;
  return value.replace(
    DRIZZLE_QUERY_PARAMS_PATTERN,
    `$1${REDACTED_QUERY_PARAMS}`
  );
}

function sanitizeSentryString(value: string, key: string): string {
  return maskEmailsInText(
    stripDrizzleQueryParams(stripCapturedUrlDetails(value, key))
  );
}

function deleteOwnProperty(value: object, key: string): boolean {
  try {
    if (!Reflect.deleteProperty(value, key)) return false;
    return !Object.hasOwn(value, key);
  } catch {
    return false;
  }
}

/**
 * Sanitize strings in an SDK-created structured payload without claiming that
 * an arbitrary transformed value preserves a generic caller type. The Sentry
 * hooks intentionally receive mutable payload objects. String leaves and
 * email-bearing keys are rewritten in place; channel adapters fail closed when
 * the payload cannot be inspected or changed safely.
 */
function sanitizeStructuredData(
  value: unknown,
  depth: number,
  seen: WeakSet<object>
): boolean {
  if (value === null) return true;
  if (typeof value === "function") {
    try {
      return !Reflect.has(value, "toJSON");
    } catch {
      return false;
    }
  }
  if (typeof value !== "object") return true;
  if (depth >= MAX_SANITIZE_DEPTH) return false;
  if (seen.has(value)) return true;
  seen.add(value);

  // JSON.stringify invokes inherited as well as own toJSON methods after this
  // hook runs. Without replacing the object, no in-place walk can guarantee
  // that later serialization will not reveal data hidden behind that method.
  try {
    if (Reflect.has(value, "toJSON")) return false;
  } catch {
    return false;
  }

  let keys: string[];
  try {
    keys = Object.keys(value);
  } catch {
    return false;
  }

  for (const key of keys) {
    if (CAPTURED_URL_DETAIL_KEYS.has(key.toLowerCase())) {
      if (!deleteOwnProperty(value, key)) return false;
      continue;
    }

    let child: unknown;
    try {
      child = Reflect.get(value, key);
    } catch {
      return false;
    }

    if (typeof child === "string") {
      const sanitized = sanitizeSentryString(child, key);
      if (sanitized !== child) {
        try {
          if (!Reflect.set(value, key, sanitized)) return false;
          if (Reflect.get(value, key) !== sanitized) return false;
          child = sanitized;
        } catch {
          return false;
        }
      }
    } else if (!sanitizeStructuredData(child, depth + 1, seen)) {
      return false;
    }

    const sanitizedKey = maskEmailsInText(key);
    if (sanitizedKey === key) continue;

    try {
      if (Object.hasOwn(value, sanitizedKey)) return false;
      if (
        !Reflect.defineProperty(value, sanitizedKey, {
          configurable: true,
          enumerable: true,
          value: child,
          writable: true,
        })
      ) {
        return false;
      }
      if (!deleteOwnProperty(value, key)) return false;
    } catch {
      return false;
    }
  }

  return true;
}

function sanitizeChannelPayload(value: object): boolean {
  return sanitizeStructuredData(value, 0, new WeakSet());
}

/**
 * Error/message hook. Sentry emits Feedback through its separate
 * `beforeSendFeedback` channel, so the deliberately entered contact email is
 * not rewritten here.
 */
export function sentryBeforeSend(
  event: ErrorEvent,
  hint?: EventHint
): ErrorEvent | null {
  if (isVercelPreview()) {
    const inMessage =
      event.message?.includes(SUPABASE_AUTH_COLD_START_MESSAGE) ?? false;
    const inException =
      event.exception?.values?.some(
        (exception) =>
          exception.value?.includes(SUPABASE_AUTH_COLD_START_MESSAGE) ?? false
      ) ?? false;
    if (inMessage || inException) return null;
  }

  const enriched = groupDbOutageEvent(enrichSentryEventTags(event, hint));

  return sanitizeChannelPayload(enriched) ? enriched : null;
}

export function sentryBeforeBreadcrumb(
  breadcrumb: Breadcrumb
): Breadcrumb | null {
  return sanitizeChannelPayload(breadcrumb) ? breadcrumb : null;
}

function readSpanCorrelation(span: SentrySpan): SpanCorrelation | null {
  let spanId: unknown;
  let startTimestamp: unknown;
  let traceId: unknown;
  let isSegment: unknown;
  let status: unknown;
  let endTimestamp: unknown;
  let parentSpanId: unknown;
  try {
    spanId = Reflect.get(span, "span_id");
    startTimestamp = Reflect.get(span, "start_timestamp");
    traceId = Reflect.get(span, "trace_id");
    isSegment = Reflect.get(span, "is_segment");
    status = Reflect.get(span, "status");
    endTimestamp = Reflect.get(span, "end_timestamp");
    parentSpanId = Reflect.get(span, "parent_span_id");
  } catch {
    return null;
  }

  if (
    typeof spanId !== "string" ||
    !/^(?!0{16}$)[\da-f]{16}$/iu.test(spanId) ||
    typeof startTimestamp !== "number" ||
    !Number.isFinite(startTimestamp) ||
    typeof traceId !== "string" ||
    !/^(?!0{32}$)[\da-f]{32}$/iu.test(traceId)
  ) {
    return null;
  }

  return {
    is_segment: isSegment === true,
    span_id: spanId,
    start_timestamp: startTimestamp,
    status: status === "error" ? "error" : "ok",
    trace_id: traceId,
    ...(typeof endTimestamp === "number" &&
      Number.isFinite(endTimestamp) && { end_timestamp: endTimestamp }),
    ...(typeof parentSpanId === "string" &&
      /^(?!0{16}$)[\da-f]{16}$/iu.test(parentSpanId) && {
        parent_span_id: parentSpanId,
      }),
  };
}

function minimalSafeSpan(correlation: SpanCorrelation): SentrySpan {
  return { attributes: {}, name: REDACTED_SPAN_NAME, ...correlation };
}

/**
 * Span hook. Sentry v11 streams spans by default and hands this hook the
 * streamed shape (`name`, `attributes`, `is_segment`); it also never emits
 * transaction events, so there is no separate transaction hook to maintain.
 */
export function sentryBeforeSendSpan(span: SentrySpan): SentrySpan {
  const correlation = readSpanCorrelation(span);
  if (!correlation) return minimalSafeSpan(FALLBACK_SPAN_CORRELATION);
  if (sanitizeChannelPayload(span)) return span;
  return minimalSafeSpan(correlation);
}

export function sentryBeforeSendLog(log: Log): Log | null {
  return sanitizeChannelPayload(log) ? log : null;
}

export function sentryBeforeSendMetric(metric: Metric): Metric | null {
  return sanitizeChannelPayload(metric) ? metric : null;
}

type SentryPrivacyOptionKeys =
  | "dataCollection"
  | "beforeSend"
  | "beforeBreadcrumb"
  | "beforeSendSpan"
  | "beforeSendLog"
  | "beforeSendMetric";

/**
 * Sentry `environment` for Vercel deployments, kept at the v10 names
 * (`vercel-production`, `vercel-preview`) because Sentry alert rules filter on
 * them; v11 would default to the bare `production`/`preview`. Off Vercel
 * (`vercelEnv` unset) it returns nothing, so the SDK falls back to
 * `SENTRY_ENVIRONMENT` or `NODE_ENV`, exactly as v10 did.
 *
 * Callers pass the variable their runtime exposes, read with a literal key so
 * Next can inline it: `VERCEL_ENV` on server and edge,
 * `NEXT_PUBLIC_VERCEL_ENV` in the browser.
 */
export function sentryEnvironmentOption(vercelEnv: string | undefined): {
  environment?: string;
} {
  if (!vercelEnv || process.env["SENTRY_ENVIRONMENT"]) return {};
  return { environment: `vercel-${vercelEnv}` };
}

/** PinPoint-owned privacy boundary shared verbatim by all Sentry runtimes. */
export const SENTRY_PRIVACY_OPTIONS = {
  dataCollection: SENTRY_DATA_COLLECTION,
  beforeSend: sentryBeforeSend,
  beforeBreadcrumb: sentryBeforeBreadcrumb,
  beforeSendSpan: sentryBeforeSendSpan,
  beforeSendLog: sentryBeforeSendLog,
  beforeSendMetric: sentryBeforeSendMetric,
} satisfies Pick<SentryInitOptions, SentryPrivacyOptionKeys>;
