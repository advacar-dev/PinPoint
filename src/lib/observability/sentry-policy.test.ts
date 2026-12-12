// @vitest-environment node
import type { Breadcrumb, ErrorEvent, Log, Metric } from "@sentry/nextjs";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DB_OUTAGE_FINGERPRINT,
  REDACTED_QUERY_PARAMS,
  SENTRY_DATA_COLLECTION,
  SENTRY_PRIVACY_OPTIONS,
  sentryBeforeBreadcrumb,
  sentryBeforeSend,
  sentryBeforeSendLog,
  sentryBeforeSendMetric,
  sentryEnvironmentOption,
  sentryBeforeSendSpan,
} from "~/lib/observability/sentry-policy";

type SentrySpan = Parameters<typeof sentryBeforeSendSpan>[0];

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("strict Sentry collection", () => {
  it("opts out of every automatic data category while preserving seven context lines", () => {
    expect(SENTRY_DATA_COLLECTION).toEqual({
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
    });
  });

  it("owns all outbound sanitization hooks", () => {
    expect(SENTRY_PRIVACY_OPTIONS).toEqual({
      dataCollection: SENTRY_DATA_COLLECTION,
      beforeSend: sentryBeforeSend,
      beforeBreadcrumb: sentryBeforeBreadcrumb,
      beforeSendSpan: sentryBeforeSendSpan,
      beforeSendLog: sentryBeforeSendLog,
      beforeSendMetric: sentryBeforeSendMetric,
    });
  });
});

describe("sentryBeforeSend", () => {
  it("masks raw and encoded emails throughout error/message event data", () => {
    const recipient = "victim@example.com";
    const event: ErrorEvent = {
      type: undefined,
      message: `Resend rejected ${recipient}`,
      exception: {
        values: [
          {
            type: "Error",
            value: `550 5.1.1 <${recipient}> recipient unknown`,
          },
        ],
      },
      request: {
        url: "https://pinpoint.example/signup?email=victim@example.com#form",
      },
      contexts: {
        mail: {
          response: `rejected ${recipient}`,
          retryValue: "victim%40example.com",
        },
      },
      extra: {
        rejected: [recipient, "victim%40example.com"],
      },
      user: { email: recipient },
      tags: { transport: "resend" },
    };

    const result = sentryBeforeSend(event);

    expect(result).not.toBeNull();
    expect(result?.message).toBe("Resend rejected vic***");
    expect(result?.exception?.values?.[0]?.value).toBe(
      "550 5.1.1 <vic***> recipient unknown"
    );
    expect(result?.request?.url).toBe("https://pinpoint.example/signup");
    expect(result?.contexts?.mail).toEqual({
      response: "rejected vic***",
      retryValue: "vic***",
    });
    expect(result?.extra?.rejected).toEqual(["vic***", "vic***"]);
    expect(result?.user?.email).toBe("vic***");
    expect(result?.tags).toEqual({ transport: "resend" });
  });

  it("masks recursively encoded emails and fails closed past the decode limit", () => {
    const nestedRedirect = encodeURIComponent(
      "/signup?email=victim%40example.com"
    );
    let overEncoded = "victim@example.com";
    for (let pass = 0; pass < 65; pass += 1) {
      overEncoded = encodeURIComponent(overEncoded);
    }
    const event: ErrorEvent = {
      type: undefined,
      message: `Invite redirect ${nestedRedirect}`,
      extra: { overEncoded },
    };

    const result = sentryBeforeSend(event);

    expect(result?.message).toBe("Invite redirect /signup?email=vic***");
    expect(result?.extra?.overEncoded).toBe("[redacted]");
  });

  it("preserves encoded non-email text and redacts undecodable email candidates", () => {
    const event: ErrorEvent = {
      type: undefined,
      extra: {
        malformedCandidate: "victim%40example.com%ZZ",
        nonEmailEncoding: "status%40",
      },
    };

    expect(sentryBeforeSend(event)?.extra).toEqual({
      malformedCandidate: "[redacted]",
      nonEmailEncoding: "status%40",
    });
  });

  it("drops the known Supabase cold-start transient on previews", () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    const event: ErrorEvent = {
      type: undefined,
      exception: {
        values: [{ type: "Error", value: "Tenant or user not found" }],
      },
    };

    expect(sentryBeforeSend(event)).toBeNull();
  });

  it("keeps the same Supabase error outside previews", () => {
    vi.stubEnv("VERCEL_ENV", "production");
    const event: ErrorEvent = {
      type: undefined,
      message: "Tenant or user not found",
    };

    expect(sentryBeforeSend(event)).toBe(event);
  });

  it("drops payloads whose nested data exceeds the sanitization boundary", () => {
    let nested: Record<string, unknown> = {
      recipient: "victim@example.com",
    };
    for (let depth = 0; depth < 65; depth += 1) nested = { nested };
    const event: ErrorEvent = { type: undefined, extra: { nested } };

    expect(sentryBeforeSend(event)).toBeNull();
  });

  it("drops payloads whose sensitive fields cannot be rewritten", () => {
    const event: ErrorEvent = {
      type: undefined,
      extra: Object.freeze({ recipient: "victim@example.com" }),
    };

    expect(sentryBeforeSend(event)).toBeNull();
  });

  it("masks email-bearing keys and drops collisions", () => {
    const safeEvent: ErrorEvent = {
      type: undefined,
      extra: { "victim@example.com": "recipient" },
    };
    const collidingEvent: ErrorEvent = {
      type: undefined,
      extra: {
        "victim@example.com": "recipient",
        "vic***": "existing",
      },
    };

    expect(sentryBeforeSend(safeEvent)?.extra).toEqual({
      "vic***": "recipient",
    });
    expect(sentryBeforeSend(collidingEvent)).toBeNull();
  });

  it("drops payloads when an email-bearing key cannot be deleted", () => {
    const extra: Record<string, unknown> = {};
    Object.defineProperty(extra, "victim@example.com", {
      configurable: false,
      enumerable: true,
      value: "recipient",
    });
    const event: ErrorEvent = { type: undefined, extra };

    expect(sentryBeforeSend(event)).toBeNull();
  });

  it.each([
    {
      label: "DbResponseIntegrityError by name (wrapped in cause)",
      originalException: new Error("Failed query", {
        cause: Object.assign(new Error("column mismatch"), {
          name: "DbResponseIntegrityError",
        }),
      }),
      expectedTags: {
        best_effort: "false",
        alert_tier: "p0",
        db_error_code: "DB_RESPONSE_INTEGRITY",
      },
    },
    {
      label: "DbResponseIntegrityError by code",
      originalException: Object.assign(new Error("ownership mismatch"), {
        code: "DB_RESPONSE_INTEGRITY",
      }),
      expectedTags: {
        best_effort: "false",
        alert_tier: "p0",
        db_error_code: "DB_RESPONSE_INTEGRITY",
      },
    },
    {
      label: "IssueCommitVerificationError (silent commit-loss tripwire)",
      originalException: Object.assign(new Error("committed row missing"), {
        name: "IssueCommitVerificationError",
      }),
      expectedTags: {
        best_effort: "false",
        alert_tier: "p0",
      },
    },
    {
      label: "postgres-js QUERY_TIMEOUT wrapping 57014 cause",
      originalException: new Error("Failed query", {
        cause: Object.assign(new Error("query timed out"), {
          code: "QUERY_TIMEOUT",
          cause: Object.assign(new Error("canceling statement"), {
            code: "57014",
          }),
        }),
      }),
      expectedTags: {
        best_effort: "false",
        alert_tier: "p1",
        db_error_code: "QUERY_TIMEOUT",
      },
    },
    {
      label: "node-postgres pg Query read timeout (no .code)",
      originalException: new Error("Failed query", {
        cause: new Error("Query read timeout"),
      }),
      expectedTags: {
        best_effort: "false",
        alert_tier: "p1",
        db_error_code: "QUERY_TIMEOUT",
      },
    },
    {
      label: "node-postgres pg connection timeout (no .code)",
      originalException: new Error("timeout exceeded when trying to connect"),
      expectedTags: {
        best_effort: "false",
        alert_tier: "p1",
        db_error_code: "CONNECT_TIMEOUT",
      },
    },
    {
      label: "postgres-js CONNECT_TIMEOUT code",
      originalException: Object.assign(new Error("connect failed"), {
        code: "CONNECT_TIMEOUT",
      }),
      expectedTags: {
        best_effort: "false",
        alert_tier: "p1",
        db_error_code: "CONNECT_TIMEOUT",
      },
    },
    {
      label: "Supavisor EMAXCONN via Postgres error message",
      originalException: new Error("Failed query", {
        cause: Object.assign(new Error("Max client connections reached"), {
          code: "XX000",
        }),
      }),
      expectedTags: {
        best_effort: "false",
        alert_tier: "p1",
        db_error_code: "EMAXCONN",
      },
    },
    {
      label: "Supavisor session-mode MaxClientsInSessionMode",
      originalException: new Error(
        "MaxClientsInSessionMode: max clients reached - in Session mode max clients are limited to pool_size"
      ),
      expectedTags: {
        best_effort: "false",
        alert_tier: "p1",
        db_error_code: "EMAXCONN",
      },
    },
    {
      label: "PgBouncer max_client_conn exhaustion",
      originalException: new Error(
        "no more connections allowed (max_client_conn)"
      ),
      expectedTags: {
        best_effort: "false",
        alert_tier: "p1",
        db_error_code: "EMAXCONN",
      },
    },
    {
      label: "Supavisor EMAXCONN verbatim production message",
      originalException: Object.assign(
        new Error("(EMAXCONN) max client connections reached, limit: 200"),
        { code: "XX000" }
      ),
      expectedTags: {
        best_effort: "false",
        alert_tier: "p1",
        db_error_code: "EMAXCONN",
      },
    },
    {
      label: "postgres-js connect timeout message without a code",
      originalException: new Error(
        "write CONNECT_TIMEOUT db.example.test:6543"
      ),
      expectedTags: {
        best_effort: "false",
        alert_tier: "p1",
        db_error_code: "CONNECT_TIMEOUT",
      },
    },
    {
      label: "Supavisor EMAXCONN via code",
      originalException: Object.assign(new Error("pooler limit"), {
        code: "EMAXCONN",
      }),
      expectedTags: {
        best_effort: "false",
        alert_tier: "p1",
        db_error_code: "EMAXCONN",
      },
    },
    {
      label: "standalone Postgres 57014 query_canceled",
      originalException: new Error("Failed query", {
        cause: Object.assign(
          new Error("canceling statement due to user request"),
          { code: "57014" }
        ),
      }),
      expectedTags: {
        best_effort: "false",
        alert_tier: "p1",
        db_error_code: "57014",
      },
    },
    {
      label: "ordinary uncaught server error defaults to p2",
      originalException: new Error("unexpected null"),
      expectedTags: {
        best_effort: "false",
        alert_tier: "p2",
      },
    },
  ])(
    "tags uncaught $label via hint.originalException before sanitization",
    ({ originalException, expectedTags }) => {
      const event: ErrorEvent = {
        type: undefined,
        message: "Failed for victim@example.com",
        tags: { route: "/dashboard" },
      };

      const result = sentryBeforeSend(event, { originalException });

      expect(result).not.toBeNull();
      expect(result?.tags).toEqual({
        route: "/dashboard",
        ...expectedTags,
      });
      expect(result?.message).toBe("Failed for vic***");
    }
  );

  it("never downgrades a P0 error or pre-tagged P1 log-drain event", () => {
    const p0Event: ErrorEvent = {
      type: undefined,
      tags: { best_effort: "true", alert_tier: "best_effort" },
      contexts: { pinpoint: { bestEffort: true } },
    };
    const p0Hint = {
      originalException: Object.assign(new Error("mismatch"), {
        name: "DbResponseIntegrityError",
        code: "DB_RESPONSE_INTEGRITY",
      }),
    };
    expect(sentryBeforeSend(p0Event, p0Hint)?.tags).toEqual({
      best_effort: "true",
      alert_tier: "p0",
      db_error_code: "DB_RESPONSE_INTEGRITY",
    });

    const drainEvent: ErrorEvent = {
      type: undefined,
      tags: { source: "vercel-log-drain", alert_tier: "p1" },
    };
    expect(
      sentryBeforeSend(drainEvent, { originalException: new Error("504") })
        ?.tags
    ).toEqual({
      source: "vercel-log-drain",
      best_effort: "false",
      alert_tier: "p1",
    });
  });

  it("handles circular cause chains and serialized exception fallbacks safely", () => {
    const cyclic = new Error("Query read timeout");
    cyclic.cause = cyclic;
    const cyclicEvent: ErrorEvent = { type: undefined };

    expect(
      sentryBeforeSend(cyclicEvent, { originalException: cyclic })?.tags
    ).toEqual({
      best_effort: "false",
      alert_tier: "p1",
      db_error_code: "QUERY_TIMEOUT",
    });

    const serializedOnlyEvent: ErrorEvent = {
      type: undefined,
      exception: {
        values: [
          {
            type: "DbResponseIntegrityError",
            value: "column count mismatch",
          },
        ],
      },
    };
    expect(sentryBeforeSend(serializedOnlyEvent)?.tags).toEqual({
      best_effort: "false",
      alert_tier: "p0",
      db_error_code: "DB_RESPONSE_INTEGRITY",
    });
  });

  it.each([
    {
      label: "EMAXCONN as stored for the 2026-12-10 outage",
      type: "m",
      value: "(EMAXCONN) max client connections reached, limit: 200",
      expectedTags: { alert_tier: "p1", db_error_code: "EMAXCONN" },
    },
    {
      label: "57014 statement timeout as stored for PINPOINT-3K",
      type: "m",
      value: "canceling statement due to statement timeout",
      expectedTags: { alert_tier: "p1", db_error_code: "57014" },
    },
  ])(
    "tags a serialized-only event carrying $label",
    ({ type, value, expectedTags }) => {
      const event: ErrorEvent = {
        type: undefined,
        exception: { values: [{ type, value }] },
      };

      expect(sentryBeforeSend(event)?.tags).toEqual({
        best_effort: "false",
        ...expectedTags,
      });
    }
  );

  it("does not misclassify user text inside Drizzle wrapper messages as P1", () => {
    const uniqueViolation = Object.assign(
      new Error('duplicate key value violates unique constraint "issues_pkey"'),
      { code: "23505" }
    );
    const drizzleWrapper = new Error(
      'Failed query: insert into "issues" ("title") values ($1)\nparams: Machine shows QUERY_TIMEOUT and EMAXCONN on boot',
      { cause: uniqueViolation }
    );
    const event: ErrorEvent = {
      type: undefined,
      exception: {
        values: [
          {
            type: "DrizzleQueryError",
            value: drizzleWrapper.message,
          },
        ],
      },
    };

    const result = sentryBeforeSend(event, {
      originalException: drizzleWrapper,
    });

    expect(result?.tags).toEqual({
      best_effort: "false",
      alert_tier: "p2",
    });
  });

  it("ties db_error_code to the winning alert tier so P0 commit-loss is not tagged with an inner P1 code", () => {
    const timeoutCause = Object.assign(new Error("Query read timeout"), {
      code: "QUERY_TIMEOUT",
    });
    const commitLoss = Object.assign(
      new Error("createIssue: committed row missing", { cause: timeoutCause }),
      { name: "IssueCommitVerificationError" }
    );
    const event: ErrorEvent = { type: undefined };

    expect(
      sentryBeforeSend(event, { originalException: commitLoss })?.tags
    ).toEqual({
      best_effort: "false",
      alert_tier: "p0",
    });
  });

  it("clones a frozen event to attach alert tags while preserving fail-closed PII sanitization", () => {
    const frozenEvent: ErrorEvent = Object.freeze({
      type: undefined,
      message: "Query read timeout",
    });

    const tagged = sentryBeforeSend(frozenEvent, {
      originalException: new Error("Query read timeout"),
    });
    expect(tagged).not.toBeNull();
    expect(tagged?.tags).toEqual({
      best_effort: "false",
      alert_tier: "p1",
      db_error_code: "QUERY_TIMEOUT",
    });

    const frozenWithPii: ErrorEvent = Object.freeze({
      type: undefined,
      extra: Object.freeze({ recipient: "victim@example.com" }),
    });
    expect(
      sentryBeforeSend(frozenWithPii, {
        originalException: new Error("Query read timeout"),
      })
    ).toBeNull();
  });
});

// Verbatim production strings (2026-12-10 Supavisor outage). The exception
// type is minified in production builds, so grouping must not use it.
const EMAXCONN_PRODUCTION_MESSAGE =
  "(EMAXCONN) max client connections reached, limit: 200";
const FAILED_QUERY_SQL =
  'select "id", "name" from "user_profiles" where "user_profiles"."id" = $1 limit $2';
const QUERY_PARAMS = "8b7c2f8e-5d1a-4c1e-9a4b-0f6b1d2e3c4d,1";

function drizzleOutageEvent(causeMessage: string): {
  event: ErrorEvent;
  originalException: Error;
} {
  const cause = Object.assign(new Error(causeMessage), { code: "XX000" });
  const wrapper = new Error(
    `Failed query: ${FAILED_QUERY_SQL}\nparams: ${QUERY_PARAMS}`,
    { cause }
  );
  return {
    originalException: wrapper,
    event: {
      type: undefined,
      exception: {
        values: [
          { type: "m", value: causeMessage },
          { type: "f", value: wrapper.message },
        ],
      },
    },
  };
}

describe("sentryBeforeSend DB outage grouping", () => {
  it("groups every failed query of one EMAXCONN outage into one issue, whatever its SQL", () => {
    const first = drizzleOutageEvent(EMAXCONN_PRODUCTION_MESSAGE);
    const second = drizzleOutageEvent(EMAXCONN_PRODUCTION_MESSAGE);
    second.originalException.message = second.originalException.message.replace(
      "user_profiles",
      "issues"
    );

    const results = [first, second].map(({ event, originalException }) =>
      sentryBeforeSend(event, { originalException })
    );

    for (const result of results) {
      expect(result?.fingerprint).toEqual([DB_OUTAGE_FINGERPRINT, "EMAXCONN"]);
      // The P1 rules filter on these tags; grouping must leave them intact.
      expect(result?.tags).toMatchObject({
        alert_tier: "p1",
        db_error_code: "EMAXCONN",
      });
    }
  });

  it.each([
    {
      code: "57014",
      originalException: Object.assign(
        new Error("canceling statement due to statement timeout"),
        { code: "57014" }
      ),
    },
    {
      code: "QUERY_TIMEOUT",
      originalException: Object.assign(
        new Error(
          "QUERY_TIMEOUT: The query did not finish within query_timeout (7 seconds)"
        ),
        { code: "QUERY_TIMEOUT" }
      ),
    },
    {
      code: "CONNECT_TIMEOUT",
      originalException: new Error(
        "write CONNECT_TIMEOUT db.example.test:6543"
      ),
    },
  ])(
    "groups $code events into one issue per code",
    ({ code, originalException }) => {
      const result = sentryBeforeSend(
        { type: undefined },
        { originalException }
      );

      expect(result?.fingerprint).toEqual([DB_OUTAGE_FINGERPRINT, code]);
    }
  );

  it("groups an event already tagged by reportError without an exception hint", () => {
    const result = sentryBeforeSend({
      type: undefined,
      tags: { alert_tier: "p1", db_error_code: "57014" },
    });

    expect(result?.fingerprint).toEqual([DB_OUTAGE_FINGERPRINT, "57014"]);
  });

  it.each([
    {
      label: "a unique violation (23505)",
      originalException: Object.assign(
        new Error(
          'duplicate key value violates unique constraint "issues_pkey"'
        ),
        { code: "23505" }
      ),
    },
    {
      label: "a foreign-key violation (23503)",
      originalException: Object.assign(
        new Error("insert or update violates foreign key constraint"),
        { code: "23503" }
      ),
    },
    {
      label: "a P0 response-integrity failure",
      originalException: Object.assign(new Error("ownership mismatch"), {
        code: "DB_RESPONSE_INTEGRITY",
      }),
    },
  ])("keeps default grouping for $label", ({ originalException }) => {
    const result = sentryBeforeSend({ type: undefined }, { originalException });

    expect(result).not.toBeNull();
    expect(result?.fingerprint).toBeUndefined();
  });

  it("clones a frozen outage event to attach the fingerprint", () => {
    const frozen: ErrorEvent = Object.freeze({
      type: undefined,
      tags: Object.freeze({ alert_tier: "p1", db_error_code: "EMAXCONN" }),
    });

    const result = sentryBeforeSend(frozen);

    expect(result).not.toBe(frozen);
    expect(result?.fingerprint).toEqual([DB_OUTAGE_FINGERPRINT, "EMAXCONN"]);
  });
});

describe("Drizzle query params redaction", () => {
  const failedQuery = `Failed query: ${FAILED_QUERY_SQL}\nparams: ${QUERY_PARAMS}`;
  const redacted = `Failed query: ${FAILED_QUERY_SQL}\nparams: ${REDACTED_QUERY_PARAMS}`;

  it("keeps the SQL and removes bind values from exception values, chained causes and messages", () => {
    const { event, originalException } = drizzleOutageEvent(
      EMAXCONN_PRODUCTION_MESSAGE
    );
    event.message = failedQuery;
    event.extra = { stack: `Error: ${failedQuery}\n    at query (db.js:1:1)` };

    const result = sentryBeforeSend(event, { originalException });

    expect(result?.exception?.values).toEqual([
      { type: "m", value: EMAXCONN_PRODUCTION_MESSAGE },
      { type: "f", value: redacted },
    ]);
    expect(result?.message).toBe(redacted);
    expect(result?.extra).toEqual({
      stack: `Error: ${redacted}\n    at query (db.js:1:1)`,
    });
    expect(JSON.stringify(result)).not.toContain("8b7c2f8e");
  });

  it("removes multi-line free-text params", () => {
    const result = sentryBeforeSend({
      type: undefined,
      message: `Failed query: insert into "issues" ("title") values ($1)\nparams: Flipper sticks\nsecond line of the description`,
    });

    expect(result?.message).toBe(
      `Failed query: insert into "issues" ("title") values ($1)\nparams: ${REDACTED_QUERY_PARAMS}`
    );
  });

  it("removes bind values from breadcrumbs and logs", () => {
    expect(sentryBeforeBreadcrumb({ message: failedQuery })?.message).toBe(
      redacted
    );
    expect(
      sentryBeforeSendLog({
        level: "error",
        message: "db error",
        attributes: { error: failedQuery },
      })?.attributes
    ).toEqual({ error: redacted });
  });

  it("removes bind values from JSON-encoded error text", () => {
    const encoded = JSON.stringify({
      err: 'Failed query: insert into "issues" ("title") values ($1)\nparams: Flipper sticks',
    });

    const result = sentryBeforeSendLog({
      level: "error",
      message: "db error",
      attributes: { payload: encoded },
    });

    expect(result?.attributes).toEqual({
      payload: `{"err":"Failed query: insert into \\"issues\\" (\\"title\\") values ($1)\\nparams: ${REDACTED_QUERY_PARAMS}`,
    });
  });

  it("leaves text that only mentions params untouched", () => {
    const message = "Validation failed\nparams: id must be a UUID";
    expect(sentryBeforeSend({ type: undefined, message })?.message).toBe(
      message
    );
  });
});

describe("sentryBeforeBreadcrumb", () => {
  it("sanitizes breadcrumb messages, nested data, and captured URLs", () => {
    const breadcrumb: Breadcrumb = {
      message: "Invite for victim@example.com",
      data: {
        url: "/signup?email=victim%40example.com#form",
        recipient: "victim%40example.com",
      },
    };

    expect(sentryBeforeBreadcrumb(breadcrumb)).toEqual({
      message: "Invite for vic***",
      data: { url: "/signup", recipient: "vic***" },
    });
  });
});

describe("sentryBeforeSendSpan", () => {
  const correlation = {
    is_segment: false,
    span_id: "1234567890abcdef",
    start_timestamp: 1,
    status: "ok",
    trace_id: "1234567890abcdef1234567890abcdef",
  } satisfies Partial<SentrySpan>;

  it("sanitizes span names, attributes, and captured URLs", () => {
    const span: SentrySpan = {
      ...correlation,
      name: "invite victim%40example.com",
      attributes: {
        recipient: "victim@example.com",
        "http.url":
          "https://pinpoint.example/signup?email=victim%40example.com#form",
        "http.query": "?token=secret",
        "http.fragment": "form",
        "url.query": "?token=secret",
        "url.fragment": "form",
        query_string: "token=secret",
      },
    };

    const result = sentryBeforeSendSpan(span);

    expect(result.attributes).toEqual({
      recipient: "vic***",
      "http.url": "https://pinpoint.example/signup",
    });
    expect(result.name).toBe("invite vic***");
  });

  it("sanitizes typed attribute values on a segment span", () => {
    const span: SentrySpan = {
      ...correlation,
      is_segment: true,
      name: "GET /signup",
      attributes: {
        "url.full": {
          value: "https://pinpoint.example/signup?email=a%40b.example#x",
          unit: "none",
        },
      },
    };

    const result = sentryBeforeSendSpan(span);

    expect(result.is_segment).toBe(true);
    expect(result.attributes).toEqual({
      "url.full": { value: "https://pinpoint.example/signup", unit: "none" },
    });
  });

  it("returns a minimal safe span with original trace correlation when a sensitive field is unwritable", () => {
    const span: SentrySpan = {
      ...correlation,
      is_segment: true,
      parent_span_id: "fedcba0987654321",
      status: "error",
      name: "invite victim@example.com",
      attributes: Object.freeze({ recipient: "victim@example.com" }),
    };

    expect(sentryBeforeSendSpan(span)).toEqual({
      attributes: {},
      name: "[redacted]",
      is_segment: true,
      parent_span_id: "fedcba0987654321",
      span_id: "1234567890abcdef",
      start_timestamp: 1,
      status: "error",
      trace_id: "1234567890abcdef1234567890abcdef",
    });
  });

  it("returns a contract-valid safe span when trace correlation cannot be read", () => {
    const span: SentrySpan = {
      ...correlation,
      name: "invite victim@example.com",
      attributes: { recipient: "victim@example.com" },
    };
    Object.defineProperty(span, "span_id", {
      enumerable: true,
      get() {
        throw new Error("opaque span");
      },
    });

    expect(sentryBeforeSendSpan(span)).toEqual({
      attributes: {},
      name: "[redacted]",
      is_segment: false,
      span_id: "0000000000000001",
      start_timestamp: 0,
      status: "ok",
      trace_id: "00000000000000000000000000000001",
    });
  });
});

describe("sentryBeforeSendLog", () => {
  it("sanitizes log messages and nested attributes", () => {
    const log: Log = {
      level: "error",
      message: "Invite victim@example.com failed",
      attributes: {
        recipient: "victim%40example.com",
        request: { url: "/signup?email=victim%40example.com#form" },
      },
    };

    expect(sentryBeforeSendLog(log)).toEqual({
      level: "error",
      message: "Invite vic*** failed",
      attributes: {
        recipient: "vic***",
        request: { url: "/signup" },
      },
    });
  });

  it("drops logs whose attributes can serialize hidden email data", () => {
    class ContactAttribute {
      toJSON(): string {
        return "victim@example.com";
      }
    }

    const log: Log = {
      level: "error",
      message: "Invite failed",
      attributes: { contact: new ContactAttribute() },
    };

    expect(sentryBeforeSendLog(log)).toBeNull();
  });
});

describe("sentryBeforeSendMetric", () => {
  it("sanitizes metric names and nested attributes", () => {
    const metric: Metric = {
      name: "invite.victim@example.com",
      type: "counter",
      value: 1,
      attributes: {
        recipient: "victim%40example.com",
        requestUrl:
          "https://pinpoint.example/signup?email=victim%40example.com#form",
      },
    };

    expect(sentryBeforeSendMetric(metric)).toEqual({
      name: "inv***",
      type: "counter",
      value: 1,
      attributes: {
        recipient: "vic***",
        requestUrl: "https://pinpoint.example/signup",
      },
    });
  });

  it("drops metrics whose attributes can serialize hidden email data", () => {
    class ContactAttribute {
      toJSON(): string {
        return "victim@example.com";
      }
    }

    const metric: Metric = {
      name: "invite.failed",
      type: "counter",
      value: 1,
      attributes: { contact: new ContactAttribute() },
    };

    expect(sentryBeforeSendMetric(metric)).toBeNull();
  });
});

describe("sentryEnvironmentOption", () => {
  it("keeps the v10 vercel-prefixed names on Vercel", () => {
    expect(sentryEnvironmentOption("production")).toEqual({
      environment: "vercel-production",
    });
    expect(sentryEnvironmentOption("preview")).toEqual({
      environment: "vercel-preview",
    });
  });

  it("leaves the SDK default (NODE_ENV) off Vercel", () => {
    expect(sentryEnvironmentOption(undefined)).toEqual({});
    expect(sentryEnvironmentOption("")).toEqual({});
  });

  it("defers to SENTRY_ENVIRONMENT when it is set", () => {
    vi.stubEnv("SENTRY_ENVIRONMENT", "staging");
    expect(sentryEnvironmentOption("production")).toEqual({});
  });

  it("treats an empty SENTRY_ENVIRONMENT as unset", () => {
    vi.stubEnv("SENTRY_ENVIRONMENT", "");
    expect(sentryEnvironmentOption("production")).toEqual({
      environment: "vercel-production",
    });
  });
});
