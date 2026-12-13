# Sentry Alert Rules: Data Integrity, DB/Pooler Degradation, and Primary-Path vs Best-Effort Failures

## Overview

PinPoint attaches **indexed Sentry tags** to captured exceptions so Issue Alerts
can route failures accurately in production without missing uncaught server
renders:

- `alert_tier`: `"p0"` | `"p1"` | `"p2"` | `"best_effort"`
- `best_effort`: `"true"` | `"false"`
- `db_error_code` (when applicable): `"DB_RESPONSE_INTEGRITY"` | `"EMAXCONN"` | `"QUERY_TIMEOUT"` | `"CONNECT_TIMEOUT"` | `"57014"`

> **Important (two historical footguns fixed here):**
>
> 1. **Sentry `environment` is `vercel-production`, not `production`.**
>    `sentryEnvironmentOption()` in `src/lib/observability/sentry-policy.ts`
>    explicitly preserves the `vercel-production` / `vercel-preview` names. Any
>    alert rule filtered to `production` matches **zero** production events.
> 2. **Filter on indexed `tags`, not `contexts.pinpoint.*`.** Sentry custom
>    `contexts` are unindexed diagnostic metadata and cannot be matched by "The
>    event's tags match" conditions in Issue Alerts. `reportError()` still
>    attaches `contexts.pinpoint` for debugging, while alert rules key on the
>    indexed tags below.

## How tags are populated

1. **Caught errors (`reportError()` in `src/lib/observability/report-error.ts`):**
   Calls `buildSentryErrorTags(error, context)` and passes `{ tags, contexts: { pinpoint: context } }`
   to `Sentry.captureException`.
2. **Uncaught errors (`onRequestError` / `Sentry.captureException`):**
   `sentryBeforeSend(event, hint)` in `src/lib/observability/sentry-policy.ts`
   inspects `hint?.originalException` (walking the `.cause` chain) and the
   serialized exception before sanitization, stamping the same indexed tags onto
   uncaught RSC, Route Handler, and Server Action throws.
3. **Non-exception messages (`Sentry.captureMessage` without `contexts.pinpoint.bestEffort`):**
   Intentionally left untagged; Rule 2's negated tag filters catch them as
   primary-path events.

Classification precedence (highest wins — a `p0` or `p1` error is **never**
downgraded to `best_effort`, even if `bestEffort: true` was passed):

| `alert_tier`  | Matches                                                                                                                                                                             | `db_error_code` (if set)                                |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `p0`          | `DbResponseIntegrityError` (`code: "DB_RESPONSE_INTEGRITY"`), `IssueCommitVerificationError` (silent commit-loss read-back tripwire)                                                | `DB_RESPONSE_INTEGRITY` (for integrity errors)          |
| `p1`          | Pooler/DB failures: `EMAXCONN` / `Max client connections reached`, `QUERY_TIMEOUT` / `Query read timeout`, `CONNECT_TIMEOUT` / connect timeout, Postgres `57014` (`query_canceled`) | `EMAXCONN`, `QUERY_TIMEOUT`, `CONNECT_TIMEOUT`, `57014` |
| `p2`          | All other primary-path errors (`best_effort` is `"false"`)                                                                                                                          | —                                                       |
| `best_effort` | Non-P0/P1 errors explicitly marked `bestEffort: true` (post-commit notifications, blob deletions, etc.)                                                                             | —                                                       |

### Issue grouping, query params, and user

- **One issue per outage code.** `sentryBeforeSend` sets `event.fingerprint` to
  `["db-outage", <code>]` when the final `db_error_code` tag is `EMAXCONN`,
  `QUERY_TIMEOUT`, `CONNECT_TIMEOUT`, or `57014`. Every failed query of one
  outage lands in the same issue instead of one issue per SQL statement (11
  issues for the 2026-12-10 outage). Rule 1b's per-issue count therefore reaches
  its threshold sooner. `DB_RESPONSE_INTEGRITY` and constraint violations
  (23xxx, untagged) keep default grouping, because each points at a distinct bug.
- **No bind values.** Drizzle's `Failed query: <sql>\nparams: <values>` text keeps
  its SQL, and the values become `[redacted]`, on every channel the policy
  sanitizes (exception values including chained causes, messages, breadcrumbs,
  spans, logs, metrics).
- **User id only.** `createClient()` in `src/lib/supabase/server.ts` wraps
  `auth.getUser()` and sets the request's Sentry user to `{ id }`, so issues
  count users impacted. No email or name (CORE-SEC-007).

## Sentry alert rule configuration

Sentry has four alert rules for PinPoint, in **Alerts → Issue Alerts**, all scoped to **Environment: `vercel-production`** (never `production`): Rule 0, Rule 1a, Rule 1b, and the high-priority issue rule. Rules 2 and 3 below are planned and not created; until they exist, the high-priority issue rule covers primary-path errors.

### Notification routing

The Sentry org is on the free Developer plan, which has no Slack, Discord, or PagerDuty integration. Every rule notifies Tim's phone through Home Assistant, and the P0 rule also sends email.

- **Sentry side:** the internal integration **Home Assistant alerts** (Settings → Custom Integrations, slug `home-assistant-alerts-479359`) has Alert Action on and no API permissions. Its webhook URL is the Home Assistant Nabu Casa remote URL plus `/api/webhook/<webhook id>`. In a rule, the action is **Send a notification via Home Assistant alerts**.
- **Home Assistant side:** the automation `automation.pinpoint_sentry_alert_to_phone` receives the webhook and sends a push to Tim's phone. The push title is `PinPoint <level>: <issue title>`, and tapping it opens the Sentry issue.
- **Testing:** **Send Test Notification** on a rule's edit page sends a sample event. The automation's trace in Home Assistant shows whether the push was sent.
- **When it fails:** the path depends on Nabu Casa remote access and on Home Assistant running. If either is down, phone pushes stop and only the P0 email arrives.

### Rule 0 — P0 Data Integrity (instant page)

| Field       | Value                                                    |
| ----------- | -------------------------------------------------------- |
| Name        | `P0: Data integrity tripwire`                            |
| Environment | `vercel-production`                                      |
| Trigger     | Every time an event is seen                              |
| Filter      | The event's tags match `alert_tier` `equals` `p0`        |
| Action      | Home Assistant alerts (phone push) + email to Tim        |
| Frequency   | 1 min (alert on the very first event — threshold `>= 1`) |

### Rule 1a — P1 Pooler Faults: EMAXCONN & 57014 (instant page)

| Field       | Value                                                                                                                                                                  |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name        | `P1: Pooler exhaustion / canceled query (EMAXCONN, 57014)`                                                                                                             |
| Environment | `vercel-production`                                                                                                                                                    |
| Trigger     | Every time an event is seen (`>= 1` event)                                                                                                                             |
| Filter      | The event's tags match `alert_tier` `equals` `p1` AND `db_error_code` `is` `EMAXCONN` (or duplicate rule for `57014`, or match `db_error_code` in `[EMAXCONN, 57014]`) |
| Action      | Home Assistant alerts (phone push)                                                                                                                                     |
| Frequency   | 5 min                                                                                                                                                                  |

> Neither `EMAXCONN` nor `57014` should occur during normal PinPoint traffic, so
> paging on the first event gives immediate notice of pooler exhaustion or
> protocol desync.

### Rule 1b — P1 DB Timeouts (<5 min page)

| Field       | Value                                                                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Name        | `P1: DB query / connect timeouts`                                                                                                          |
| Environment | `vercel-production`                                                                                                                        |
| Trigger     | The issue is seen `>= 3` times in `5 minutes`                                                                                              |
| Filter      | The event's tags match `alert_tier` `equals` `p1` AND `db_error_code` does not equal `EMAXCONN` AND `db_error_code` does not equal `57014` |
| Action      | Home Assistant alerts (phone push)                                                                                                         |
| Frequency   | 5 min                                                                                                                                      |

> Thresholding `QUERY_TIMEOUT` / `CONNECT_TIMEOUT` at `>= 3` events in 5 minutes
> avoids paging on a single transient network blip while still catching a real
> pooler hang within 5 minutes (typically under a minute during active page-load
> bursts).
>
> **Limitation — Vercel platform kills are not yet covered by Rule 1a/1b:**
> Vercel hard kills (`504 FUNCTION_INVOCATION_TIMEOUT`, OOM/SIGKILL) terminate
> outside Node.js and never reach Sentry's SDK. Until the `/api/log-drain`
> forwarder (`PP-th3mj.4`, `docs/runbooks/vercel-log-drain-sentry.md`) is
> implemented and configured to emit `alert_tier: p1`, platform kills are not
> caught by these rules.

### High-priority issue rule

| Field       | Value                                                                                    |
| ----------- | ---------------------------------------------------------------------------------------- |
| Name        | `Send a notification for high priority issues`                                           |
| Environment | `vercel-production`                                                                      |
| Trigger     | Any of: a new high-priority issue, an existing issue becomes high priority, a regression |
| Filter      | None                                                                                     |
| Action      | Home Assistant alerts (phone push)                                                       |
| Frequency   | 30 min                                                                                   |

### Rule 2 — Primary-path error (notify promptly) — not created

| Field       | Value                                                                                                                                                                      |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Name        | `Primary-path error`                                                                                                                                                       |
| Environment | `vercel-production`                                                                                                                                                        |
| Filter      | All of (ANDed): `best_effort` `does not equal` `true`, `alert_tier` `does not equal` `p0`, `alert_tier` `does not equal` `p1`, `alert_tier` `does not equal` `best_effort` |
| Action      | Home Assistant alerts (phone push)                                                                                                                                         |
| Frequency   | 5–15 min (deduplicated per issue)                                                                                                                                          |

> Using negated `does not equal` conditions (Sentry ANDs tag filters) catches
> both `alert_tier: p2` exceptions and untagged events (such as
> `Sentry.captureMessage`) without double-alerting on P0, P1, or best-effort
> events.

### Rule 3 — Best-effort error (soft notify) — not created

| Field       | Value                                                      |
| ----------- | ---------------------------------------------------------- |
| Name        | `Best-effort error`                                        |
| Environment | `vercel-production`                                        |
| Filter      | The event's tags match `alert_tier` `equals` `best_effort` |
| Action      | Home Assistant alerts (phone push)                         |
| Frequency   | 15 min                                                     |

## Cron monitor

The Sentry plan includes one cron monitor. It watches the hourly Pinball Map sync (`/api/cron/pinballmap-sync`), slug `pinballmap-sync`. The code creates and updates it on every production check-in from `PINBALLMAP_SYNC_MONITOR` in `src/lib/cron/monitors.ts`, so change its schedule or thresholds there, not in the Sentry UI. `runCron` checks in only when `VERCEL_ENV` is `production`. The monitor opens an issue after two failed or missed runs in a row; a single failure already reaches Sentry as an error. The other six cron jobs have no monitor: a job that stops running produces no event. Sentry's other free monitor is the uptime check on `/api/health/db`.

## Verifying tags in Sentry

1. Trigger a non-prod error or inspect a recent event in **Sentry → Issues**.
2. Confirm the **Environment** pill reads `vercel-production` (or
   `vercel-preview` on preview deployments).
3. Under **Tags** (top of the issue detail page, NOT only **Contexts → pinpoint**),
   confirm `alert_tier`, `best_effort`, and (for DB/integrity errors)
   `db_error_code` appear.
4. Confirm in **Alerts → Issue Alerts → Preview** that each rule matches the
   corresponding test event.

## Call sites that set `bestEffort: true`

| File                                              | Action tag                      | Reason                                              |
| ------------------------------------------------- | ------------------------------- | --------------------------------------------------- |
| `src/lib/notifications/channels/email-channel.ts` | `email-channel.deliver`         | Pre/during-send failure on post-commit notification |
| `src/lib/notifications/dispatch.ts`               | `notifications.dispatch.fanout` | Per-channel delivery failure in fan-out loop        |
| `src/lib/notifications/channels/registry.ts`      | `getChannels.discord`           | Discord channel lookup fallback                     |
| `src/lib/auth/viewer.ts`                          | `viewer.auth.getUser`           | Failed auth lookup falls back to signed-out view    |

Primary-path call sites (no `bestEffort: true`) receive `best_effort: "false"`
and `alert_tier: "p2"` (or `"p0"` / `"p1"` when classified as a data-integrity
or DB/pooler error).
