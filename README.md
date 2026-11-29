# LendLoop

> Borrow what you need. Lend what you don't.

A neighbourhood tool-lending board: list a drill, ask to borrow a ladder, approve
requests for your own tools, get notified, and get reminded when something is overdue.

**Stack:** Next.js 16 (App Router) + TypeScript · Clerk (auth) · Convex (database +
backend logic) · n8n self-hosted in Docker (automations) · Tailwind CSS.

The reasoning behind every non-obvious choice is in [DECISIONS.md](DECISIONS.md).

---

## Contents

1. [Features](#features)
2. [Architecture](#architecture)
3. [Local setup](#local-setup)
4. [Environment variables](#environment-variables)
5. [Project structure](#project-structure)
6. [Roles and permissions](#roles-and-permissions)
7. [Security and data minimisation](#security-and-data-minimisation)
8. [Automations: idempotency, retries, errors](#automations-idempotency-retries-errors)
9. [Testing](#testing)
10. [What I'd change for production](#what-id-change-for-production)

---

## Features

| Who | Can |
|---|---|
| Anyone | See the public list of available tools (**name + category only**) and sign in |
| Signed-in user | List / edit / remove own tools · browse all tools with availability, filtered by category · request a tool for a date range · cancel own pending request · approve / decline / mark returned on requests for own tools |
| | Views: **My listings**, **My requests**, **Incoming requests** |
| Admin | Remove any listing · see all loans · mark a lender as **Trusted Lender** |
| Automations | Lender/borrower notified on every request status change · daily overdue reminders written back to Convex · each loan card shows recent automation activity ("✓ Overdue reminder sent 2 h ago") |

---

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI["Next.js app<br/>(React, App Router)"]
  end

  Clerk["Clerk<br/>sign-in, issues JWT"]

  subgraph Convex["Convex cloud"]
    FN["queries / mutations<br/>permission checks in convex/lib/auth.ts"]
    DB[("tables: users, tools,<br/>loans, automationEvents")]
    ACT["notifications.send<br/>(action, signs + retries)"]
    HTTP["http.ts<br/>GET /overdue-loans<br/>POST /reminder-status"]
  end

  subgraph Docker["Docker on my machine"]
    N8N["n8n<br/>3 workflows"]
    TUN["cloudflared<br/>quick tunnel"]
  end

  UI -- "sign in" --> Clerk
  UI -- "JWT on every call<br/>(websocket)" --> FN
  FN <--> DB
  FN -- "schedule (same transaction)" --> ACT
  ACT -- "HMAC-signed POST" --> TUN --> N8N
  N8N -- "HMAC-signed GET / POST<br/>(daily 09:00)" --> HTTP
  HTTP <--> DB
```

**Who owns what**

- **Convex is the source of truth and makes every decision**: who may do what, which
  loans are overdue, what "today" is, whether a write-back is a duplicate.
- **n8n only delivers**: it receives events and sends messages, and runs the daily
  schedule. If n8n is down, the app still works; failures are recorded.
- **Next.js is a thin UI**. `proxy.ts` redirects signed-out visitors, but that's
  convenience: real access control is inside each Convex function.

### Flow 1: request notification (Convex → n8n)

```mermaid
sequenceDiagram
  participant B as Borrower (browser)
  participant C as Convex mutation
  participant S as Scheduler
  participant A as notifications.send
  participant N as n8n "Loan notifications"
  B->>C: loans.request(toolId, dates)
  C->>C: requireUser, not own tool, dates, not still out, overlap
  C->>S: runAfter(0, send) — same transaction
  S->>A: run
  A->>A: build minimal payload, HMAC-sign "ts.body"
  A->>N: POST /webhook/lendloop-loan-event
  N->>N: verify signature + 5-min window
  alt valid
    N->>N: build message, send unless eventId already sent (mock email, 3 tries)
    N-->>A: 200 {ok, eventId}
    A->>C: automationEvents = sent
  else bad signature
    N-->>A: 401 (no retry)
    A->>C: automationEvents = failed
    N->>N: fail the run → "Error handler" logs it
  end
  Note over A: network error / 429 / 5xx → retry after 10 s, then 60 s
```

### Flow 2: overdue reminders (n8n → Convex)

```mermaid
sequenceDiagram
  participant N as n8n "Overdue reminders"
  participant H as Convex http.ts
  participant Q as reminders.overdueLoans
  participant M as reminders.recordReminder
  N->>N: 09:00 Europe/Tirane (or "Run now")
  N->>H: GET /overdue-loans (signed)
  H->>H: verify HMAC first
  H->>Q: today (UTC, decided by Convex)
  Q-->>H: approved loans with endDate < today,<br/>minus ones already "sent" today (max 100)
  H-->>N: {today, loans[], hasMore}
  loop each loan
    N->>N: send reminder (mock, up to 3 tries for this loan;<br/>failure → "failed", run continues)
    N->>H: POST /reminder-status {loanId, date: today, status} (signed)
    H->>M: key overdue:{loanId}:{date}
    M-->>H: created | updated | duplicate
    H-->>N: 200
  end
  Note over N,H: no response / 429 / 5xx → retry (3 attempts); other 4xx → fail at once
  Note over N: execution fails → "Error handler" workflow logs it
```

---

## Local setup

Prerequisites: Node 22+, Docker (on macOS e.g. `colima start`), a Clerk account,
a Convex account.

1. **Install**
   ```bash
   npm install
   cp .env.example .env.local
   ```

2. **Clerk** ([dashboard.clerk.com](https://dashboard.clerk.com)): create an application.
   - Copy the publishable and secret keys into `.env.local`.
   - Activate the Convex integration (*Integrations → Convex*). This makes the session
     token carry `aud: "convex"`, so no JWT template is needed.
   - Add name and email to the session token (*Sessions → Customize session token*):
     ```json
     { "aud": "convex", "name": "{{user.full_name}}", "email": "{{user.primary_email_address}}" }
     ```
     Without this, users are saved as "Anonymous" with no email.
   - Copy the **Frontend API URL** (e.g. `https://xxx.clerk.accounts.dev`).

3. **Convex**
   ```bash
   npx convex dev     # log in, create a project; writes CONVEX_* into .env.local; keep it running
   ```
   In a second terminal:
   ```bash
   npx convex env set CLERK_JWT_ISSUER_DOMAIN https://xxx.clerk.accounts.dev
   ```
   On a new project the first push stops with an error that
   `CLERK_JWT_ISSUER_DOMAIN` is not set. That is expected: leave `convex dev`
   running, set the variable, and the push carries on by itself.

4. **Run the app**
   ```bash
   npm run dev        # http://localhost:3000
   ```
   Sign in once, then make yourself admin (internal function, needs deploy access):
   ```bash
   npx convex run users:setRole '{"email":"you@example.com","role":"admin"}'
   ```

5. **n8n + tunnel.** One shared secret is written to `n8n/.env` and to Convex
   without ever being printed:
   ```bash
   S=$(openssl rand -hex 32) && umask 077 \
     && printf 'LENDLOOP_WEBHOOK_SECRET=%s\nLENDLOOP_CONVEX_SITE_URL=https://<deployment>.convex.site\n' "$S" > n8n/.env \
     && npx convex env set LENDLOOP_WEBHOOK_SECRET "$S" && unset S

   docker compose up -d
   ```
   **Right away**, open http://localhost:5678 and create the n8n owner account. The
   tunnel makes all of n8n reachable from the internet, so until an owner exists
   anyone with the URL could claim it.
   ```bash
   ./n8n/import-workflows.sh     # import + publish the 3 workflows from n8n/workflows/
   docker compose logs tunnel | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com'
   npx convex env set N8N_WEBHOOK_URL https://<that-url>/webhook/lendloop-loan-event
   ```
   The quick-tunnel URL changes whenever the `tunnel` container restarts. When it
   does, set `N8N_WEBHOOK_URL` again.

6. **Try it**
   - Request a tool as one user, approve it as the owner. Mock emails appear in
     `docker compose logs n8n | grep "mock email"`.
   - Make an approved loan overdue and run the reminder workflow now:
     ```bash
     npx convex run testing:backdateLoan '{"loanId":"<id>","startDate":"2026-11-18","endDate":"2026-11-22"}'
     docker compose exec -e N8N_RUNNERS_BROKER_PORT=5690 n8n n8n execute --id=LendLoopOverdue1
     ```
     (The extra port is needed because the running n8n already uses the default
     task-broker port. You can also click *Execute workflow* in the n8n editor.)
   - The loan card then shows "✓ Overdue reminder sent just now".

**After editing a workflow in the n8n UI**, run `./n8n/export-workflows.sh`. It
exports to `n8n/workflows/`, strips instance and owner info, and **fails if the
shared secret appears in any file**.

---

## Environment variables

Every variable is also in `.env.example` / `n8n/.env.example` with a comment.

| Variable | Where it lives | Secret? | Purpose |
|---|---|---|---|
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | `.env.local` | no | Clerk in the browser |
| `CLERK_SECRET_KEY` | `.env.local` | **yes** | Clerk on the Next.js server (`proxy.ts`) |
| `CONVEX_DEPLOYMENT` | `.env.local` | no | which deployment the CLI pushes to (written by `convex dev`) |
| `NEXT_PUBLIC_CONVEX_URL` | `.env.local` | no | browser → Convex (written by `convex dev`) |
| `NEXT_PUBLIC_CONVEX_SITE_URL` | `.env.local` | no | base URL of HTTP actions (written by `convex dev`) |
| `CLERK_JWT_ISSUER_DOMAIN` | Convex env | no | which JWT issuer Convex trusts (`convex/auth.config.ts`) |
| `N8N_WEBHOOK_URL` | Convex env | no* | where Convex posts loan events |
| `LENDLOOP_WEBHOOK_SECRET` | Convex env **and** `n8n/.env` | **yes** | shared HMAC key, same value on both sides |
| `LENDLOOP_CONVEX_SITE_URL` | `n8n/.env` | no | base URL n8n calls for overdue loans / write-back |

\* Not secret, but anyone with it can hit the webhook. They still can't forge a signature.

`N8N_WEBHOOK_URL` and `LENDLOOP_WEBHOOK_SECRET` are typed in
`convex/convex.config.ts`; `CLERK_JWT_ISSUER_DOMAIN` is read by
`convex/auth.config.ts`. All three are set with `npx convex env set`. `.env*` files are git-ignored, except the two examples.

---

## Project structure

```
app/                     Next.js pages (App Router)
  page.tsx               public landing page (name + category only)
  tools/ listings/ requests/ incoming/ admin/
components/              LoanCard (with activity list), Header, badges, auth gates
proxy.ts                 Clerk: redirect signed-out visitors (convenience, not security)
convex/
  schema.ts              tables + indexes + shared validators
  lib/auth.ts            ALL permission checks (pure checks + require* helpers)
  lib/loanRules.ts       pure rules: date validation, overlap, state machine, overdue
  lib/hmac.ts            sign / verify, constant-time compare (Web Crypto)
  lib/loanView.ts        what a loan looks like to the UI (names, no emails, activity)
  users.ts tools.ts loans.ts admin.ts    public API, every function checks permissions first
  notifications.ts       Convex → n8n signed webhook with retries
  reminders.ts           overdue query + idempotent write-back (internal)
  http.ts                the two signed HTTP endpoints n8n calls
  testing.ts             internal demo helper (backdate a loan)
  *.test.ts              Vitest + convex-test (never deployed: files with two dots are skipped)
n8n/
  workflows/*.json       exported workflows (no secrets, no owner info)
  import-workflows.sh / export-workflows.sh
docker-compose.yml       n8n (pinned) + Cloudflare quick tunnel
DECISIONS.md             what / why / alternatives / trade-offs for each choice
```

---

## Roles and permissions

**Enforced in Convex, not in the UI.** The UI hides buttons for convenience. Every
public query and mutation starts with one of these helpers from `convex/lib/auth.ts`:

| Helper | Allows |
|---|---|
| `requireUser` | any signed-in, stored user |
| `requireAdmin` | `role === "admin"`, read from **our** `users` table |
| `requireToolOwner` | owner of a non-removed tool (edit) |
| `requireLender` | the loan's lender (approve, decline, mark returned) |
| `requireBorrower` | the loan's borrower (cancel) |
| `canRemoveTool` | owner **or** admin (remove listing) |

- **Identity comes from the verified Clerk JWT** (`ctx.auth.getUserIdentity()`), never
  from arguments. `ownerId`, `lenderId` and `borrowerId` are set from the caller or the
  DB, never passed in by the client.
- **There is no way to become admin from the client.** `storeUser` hard-codes
  `role: "user"`, and the only function that changes a role is the
  **internal** `users:setRole`. The server refuses public calls to it
  (`Could not find public function`); it runs only via `npx convex run` or the
  dashboard, which need deploy access.
- **The state machine is enforced server-side**: pending → approved / declined /
  cancelled, approved → returned. Everything else is rejected.
- **Overlap is checked twice.** When the request is made, so the user gets
  early feedback. Again on approve, which is authoritative: Convex mutations are
  serializable transactions, so two approvals racing for the same dates can't
  both succeed.
- **An overdue tool is still out.** An approved loan past its end date blocks the
  tool until the lender marks it returned: the tools page shows "Overdue, still
  out" instead of "Available", and new requests and approvals are refused.
- **Stale requests expire.** A pending request whose dates have passed (start
  before yesterday, or end before today) can't be approved (it would be overdue
  the moment it's approved); it shows as "Expired" and the lender can only
  decline it. For the same reason a new request can't end before today.
- **One "today".** Every rule uses the UTC date, and so do the UI's badges and
  buttons, so the UI never applies a different date from the server. (A stale
  button can still be refused for other reasons, e.g. an overlap approved
  meanwhile; the server answers with a clear error.)

---

## Security and data minimisation

**Signed webhooks in both directions** (`convex/lib/hmac.ts`, n8n Code nodes)
- `HMAC-SHA256(secret, "<unix-ts>.<raw body>")` in `X-LendLoop-Signature`, with the
  timestamp in `X-LendLoop-Timestamp`. The same scheme is used both ways.
- The receiver rejects missing headers, non-numeric timestamps, anything outside a
  **5-minute window** (replay protection), and mismatches. The comparison is
  **constant-time**.
- The signature covers the **raw bytes** as sent. The n8n webhook uses the raw-body
  option, so re-serialised JSON can't break or bypass it.
- Convex HTTP routes verify **before** parsing or touching the database. If the
  secret is not configured, they **fail closed** (500).
- The caller only learns "invalid signature"; the reason goes to the server logs.

**Secrets**
- Only in `.env.local`, Convex env vars and `n8n/.env` (the Docker `env_file`).
  All are git-ignored.
- Workflows read the secret through `$env`, so it's never stored in a node. The
  export script fails if the secret appears in any exported file. Final check
  before submitting: `grep -F "$secret" n8n/workflows/*.json` → **no matches**; no
  `credentials` blocks; no email addresses.
- Setup writes the secret to both places without printing it.

**Data minimisation**
- **Public page:** `tools.listPublic` returns **name + category only**. A `returns`
  validator makes that a hard contract: if someone adds a field later, Convex
  rejects the response instead of leaking it.
- **Other users' emails never reach the browser.** Loan and tool views show names
  and the Trusted badge. Only the admin users table includes emails.
- **Webhook payloads carry only what the message needs:** event id (for dedupe),
  event, tool name, dates, recipient name + email, and the other party's **name**
  (not their email). No user ids, no loan status, no descriptions.
- **The overdue endpoint returns only:** loan id, tool name, end date, days overdue,
  borrower name + email, lender name.
- **Error details** (`automationEvents.detail`) stay in the DB and dashboard. The UI
  gets a label, a status and a time.
- Exported workflows have the instance and owner info stripped.

**Infrastructure**
- n8n is pinned (`2.49.8`), and its editor port is bound to `127.0.0.1`.
- Code nodes may only `require('crypto')`. Telemetry is off.
- Known demo limitation: the quick tunnel exposes all of n8n, protected by the
  owner login (see production notes).

---

## Automations: idempotency, retries, errors

| Workflow | Trigger | What it does |
|---|---|---|
| **LendLoop - Loan notifications** | webhook from Convex | verify → build message → send once per `eventId` (mock email) → 200; invalid → 401, then the run fails so the Error handler logs it |
| **LendLoop - Overdue reminders** | daily 09:00 Europe/Tirane + manual | GET overdue loans → per loan: send reminder → write-back (both Convex calls signed) |
| **LendLoop - Error handler** | error trigger for both | logs `[automation error] workflow=… node=… error=… execution=…` |

**Idempotency**
- **Overdue write-back key:** `overdue:{loanId}:{date}`, one row per loan per day.
  - A repeat report → `duplicate` (still **200**, so a retry after a lost response
    succeeds).
  - `failed` → `sent` upgrades the row. A late `failed` never downgrades a `sent`.
  - Convex mutations are serializable, so two identical write-backs racing can't
    both insert.
- **Re-running the workflow** the same day skips loans already `sent` today and retries
  the ones that `failed`.
- **One run handles at most 100 loans.** Already-reminded loans are skipped *before*
  the cap, so a second run picks up the next batch; the response's `hasMore` flag
  makes n8n log a warning when that's needed.
- **The date in the key is decided by Convex** (UTC) and echoed back by n8n. A run
  that crosses midnight still uses one date, and only today or yesterday is accepted.
- **Notifications:** `eventId = notify:{loanId}:{event}` is stable across retries.
  Each event happens at most once per loan (the state machine guarantees it), so n8n
  drops repeats: seen ids are kept for 7 days in the workflow's static data, and a
  repeat (a Convex retry after a lost 200, or a replay inside the 5-minute window)
  gets a 200 without a second email.

**Retries**

| Where | What | Policy |
|---|---|---|
| Convex → n8n | `notifications.send` via the scheduler | network error / timeout (10 s) / 429 / 5xx → retry after 10 s, then 60 s (3 attempts); other 4xx → fail immediately |
| n8n → Convex | GET overdue, POST write-back (Code nodes) | same policy as above: no response / 429 / 5xx → retry after 2 s, then 5 s (3 attempts), re-signed each time; other 4xx → fail immediately |
| n8n reminder | mock email, **per loan** | transient error → retry after 1 s, then 3 s (3 attempts); permanent error (rejected address) → no retry. A final failure is written back as `failed`; the other borrowers still get theirs |
| n8n notification | mock email | node-level Retry On Fail, 3 tries, 2 s apart (one event per run, so a retry can't re-send to anyone else) |

Why the reminder retries live in code: n8n's node-level Retry On Fail never fires
in per-item mode with "continue on error", and without that setting it re-runs
*every* item, re-sending to borrowers who already got their reminder.

**Failures are never silent**
- Every final notification outcome is an `automationEvents` row (`sent` / `failed`
  plus detail), shown on the loan card. That includes missing config, a recipient
  with no email, and most unexpected crashes in the send action (not one that
  kills the action outright, such as hitting its time limit).
- Per-loan reminder failures are written back as `failed` and show on the card.
- Run-level failures (Convex down, bad signature, a bug) fail the execution, which
  triggers the **Error handler**. A failed write-back doesn't stop the others: every
  loan is reported, then the run fails if any write-back failed.
- Inbound requests n8n rejects (bad signature) get their 401 and then fail the run,
  so they show up in the Error handler's log too. (The tunnel URL is public, so
  anyone who finds it can add noise to that log, though nothing gets sent.)
- Known gap: delivery is **at-least-once**. If a reminder is sent but every write-back
  retry fails, Convex has no `sent` row for today, so a re-run the same day sends it
  again; two runs at the same moment can also both send. An extra email is better
  than a missed one.

---

## Testing

```bash
npm test          # Vitest: 92 tests, ~0.4 s
```

| File | Covers |
|---|---|
| `convex/lib/hmac.test.ts` | sign/verify round trip, tampered body, wrong secret, fresh timestamp on an old signature, stale / future / edge of window, missing headers, bad timestamps, uppercase hex, matches Node `crypto` (what n8n uses) |
| `convex/lib/auth.test.ts` | pure permission checks: owner, admin, lender, borrower, admin is *not* the lender |
| `convex/lib/loanRules.test.ts` | overlap edge cases (shared day, back-to-back, nested, year boundary, symmetry), date validation, 30-day limit, state machine, overdue, expired requests (including a request that covers only yesterday) |
| `convex/permissions.test.ts` | convex-test: new users are never admins; admin functions reject users; internal functions are registered as internal; only the owner edits; admin can remove; can't borrow your own tool; only the lender approves / declines / returns; only the borrower cancels; illegal transitions; overlap refused on request and on approve; returning frees dates; an overdue tool shows as still out and can't be requested or approved until returned; an expired request can't be approved but can be declined; a request ending yesterday can't be made or approved; `setRole` needs one exact email match (empty, unknown and shared emails refused, spaces trimmed); a 60-day-overdue loan's card shows its newest activity |
| `convex/notifications.test.ts` | convex-test with a stubbed `fetch`: signed payload that verifies and matches the exact field list (no borrower email); 4xx fails once without retry; 5xx, 429 and network errors retried, success on attempt 2 recorded once; gives up after 3; missing config, missing recipient email and a crash each recorded as `failed` |
| `convex/reminders.test.ts` | convex-test: overdue query, skip-if-sent, per-run cap (a re-run gets the rest), idempotent write-back (one row, no downgrade), unsigned / tampered HTTP → 401 with nothing written, signed retry → 200 duplicate, bad input → 400/404, no secret → 500 |

**Checked by hand** (the n8n side): signed / tampered / stale / unsigned requests
against the live tunnel and the Convex endpoints; workflow re-runs (no duplicates);
a failing reminder (`.invalid` address) failing once without retry and not blocking
the others, and a transient one (`.flaky`) succeeding on the second attempt; a wrong
secret → one 401, no retry, Error handler fires; Convex unreachable → 3 attempts,
then the Error handler; the same signed notification sent twice → one email; a
forged notification → 401 and an `[automation error]` line.

---

## What I'd change for production

- **Real email provider** (Postmark / SES / Resend) instead of the mock node. Store
  the API key as an n8n credential and pass `eventId` / the reminder key to the
  provider as its idempotency key, so a send whose result was lost isn't repeated.
  Move the seen-`eventId` list from workflow static data to an n8n Data Table or
  Redis, which is shared across n8n workers and atomic.
- **Don't expose the n8n editor.** Use a named Cloudflare Tunnel or a reverse proxy that
  forwards only `/webhook/*`, with the editor behind SSO or a VPN and a stable
  hostname (no more re-setting `N8N_WEBHOOK_URL`).
- **Secret rotation:** accept two secrets during a rotation window (verify against
  current *or* previous), then retire the old one. Use a secret manager instead of
  `.env` files.
- **Rate limiting:** on mutations, e.g. requests per user per hour
  (`@convex-dev/rate-limiter`), and on the public HTTP endpoints.
- **Audit log:** an append-only table for admin actions (role changes, removals,
  trusted-lender toggles) and loan transitions: who, what, when.
- **Monitoring / alerts:** send the error workflow to Slack or PagerDuty, not just a
  log line. Alert on "no reminder run in 26 h" (a dead-man's switch), on a rising
  `failed` rate, and on 401 spikes, which could mean an attack or a secret mismatch.
  Stream Convex logs to a log service.
- **n8n queue mode** (Redis + workers) with Postgres instead of SQLite, so executions
  survive restarts and scale out. Also prune execution data, since it contains emails.
- **Backups:** Convex scheduled snapshot exports with a tested restore, and backups of
  the n8n database and encryption key.
- **Timezones for "overdue":** today everything is UTC (a loan is overdue the day
  after `endDate` in UTC). For a real neighbourhood, store a timezone per
  user or community, compute "today" there, and send reminders at a local hour.
- **Tests in CI:** run `tsc`, `eslint` and `vitest` on every PR. Add an end-to-end
  test (Playwright) for the main flows, plus a contract test that runs the n8n verify
  code against `lib/hmac.ts`.
- **Smaller things:** remove `convex/testing.ts` from production; add pagination
  instead of fixed `take()` limits; don't send user ids to the client; let users opt
  out of email; set a GDPR-style retention period for `automationEvents` and n8n
  executions; and add a Content-Security-Policy.
