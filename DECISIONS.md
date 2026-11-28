# Decisions

One entry per important decision: what, why, alternatives, trade-offs.

---

## 1. Authorization lives in Convex, not in the UI or proxy

**What:** Every Convex query/mutation starts with a helper from `convex/lib/auth.ts`
(`requireUser`, `requireAdmin`, `requireToolOwner`). `proxy.ts` only redirects
signed-out visitors away from private pages.

**Why:** The browser talks to Convex directly over a websocket. Anyone can call
any public Convex function with any arguments from the devtools console, so a
hidden button is not a security control. The backend function is the only place
that can't be bypassed.

**Alternatives:** Check in Next.js server actions / API routes (adds a hop and
Convex would still be reachable directly); rely on proxy.ts (only sees the URL,
not the data).

**Trade-off:** Small amount of repeated "call the helper" boilerplate in each
function. Kept explicit rather than wrapping functions in a custom builder, so
each check is visible when reading the function.

## 2. User identity: Clerk JWT -> `users` row via `storeUser`

**What:** Clerk's native Convex integration makes the normal session token a
Convex token (`aud: "convex"`); Convex verifies it (`convex/auth.config.ts`,
`applicationID: "convex"`). On sign-in the client calls `storeUser`, which upserts
a `users` row keyed by `tokenIdentifier` (`"<issuer>|<subject>"`, provided by
Convex). Name and email are read from the verified token, never from mutation
arguments.

I first keyed on `subject` (Clerk's user id) as `clerkId`, then switched to
`tokenIdentifier` because the Convex guidelines recommend it: `subject` is only
unique per issuer, so if a second auth provider were ever added, two users
could collide. See #9 for how the existing row was migrated.

The session token doesn't include name/email by default, so I added two custom
claims in Clerk (`name`, `email`). Found this the practical way: the first
sign-in stored "Anonymous" with an empty email; after adding the claims the
same row was patched on the next page load.

**Why native integration over a "convex" JWT template:** it's Clerk's current
recommended path, one fewer thing to configure, and the same token is used for
Clerk and Convex. `ConvexProviderWithClerk` supports both: it checks
`aud === "convex"` and otherwise asks for the `convex` template.

**Why:** We need our own `users` table to hold app data Clerk doesn't own
(`role`, `isTrustedLender`) and to reference users by Convex `Id<"users">`.

**Alternatives:** Clerk webhook (`user.created`) -> Convex HTTP action. More
robust (works even if the user never opens the app after sign-up), but needs
another signed webhook and a public endpoint. Client-side upsert is simpler and
enough here. I'd add the webhook in production to also handle deletes/updates.

**Trade-off:** For a moment after sign-in the user exists in Clerk but not in
Convex. The UI handles that (`me === null` -> "Saving your profile…"), and every
mutation throws "You must be signed in" until the row exists.

## 3. Admin role can only be granted from the CLI/dashboard

**What:** `users:setRole` is an `internalMutation`. Internal functions are not
exposed to clients; they can only be run by someone with deploy access:
`npx convex run users:setRole '{"email":"me@example.com","role":"admin"}'`.

**Why:** No client code path can ever write `role`. `storeUser` deliberately
never touches it.

**Alternatives:** Clerk public metadata / Clerk roles read from the JWT. Would
work, but then the source of truth is split between Clerk and Convex. Keeping
it in one table is easier to reason about and to audit.

## 4. Dates are stored as `"YYYY-MM-DD"` strings

**What:** `loans.startDate` / `endDate` are date-only ISO strings; timestamps
(`createdAt`, `returnedAt`) are epoch milliseconds.

**Why:** A loan is "the 3rd to the 5th", not an instant in time. Date-only
strings avoid timezone shifts (a midnight UTC timestamp shows as the previous
day in the US), and they sort/compare correctly as plain strings, which makes
the overlap check and the `by_status_endDate` index for overdue loans simple.

**Trade-off:** "today" depends on timezone. The server uses UTC for every rule
(with one day of slack on a new request's start, see #13), and the UI uses the
same UTC date for anything that mirrors a rule (see #11). A real app would store
a timezone per neighbourhood. Listed under production changes.

## 5. Enums as Convex union validators, shared from `schema.ts`

**What:** `category`, `condition`, `status`, `role` are `v.union(v.literal(...))`
validators exported from `schema.ts` and reused in function `args`.

**Why:** Convex rejects invalid values at the boundary before our handler runs,
and TypeScript gets exact union types end-to-end (backend -> generated API ->
React). `condition` was a free string in my initial plan; I made it an enum
(`like_new | good | fair | worn`) so the UI can show a consistent badge and
users can't put arbitrary text there.

## 6. Soft delete for tools (`isRemoved`)

**Why:** Loans reference tools. Hard-deleting a tool would leave dangling
`toolId`s in loan history and in automation events. Soft delete keeps history
and lets admin removals be explained later.

**Trade-off:** Every tool query must filter `isRemoved`. There's an index
(`by_isRemoved_and_category`) for the main listing query, which also serves
the category filter.

**Side effects of removing:** pending requests for the tool are cancelled (they
can never be approved now). Approved loans are left alone: the borrower may
already have the tool and the lender still needs to mark it returned.

## 7. Next.js 16 `cacheComponents` turned off

**What:** `create-next-app` now enables `cacheComponents` by default. I removed it
from `next.config.ts`.

**Why:** All app data comes from Convex through client-side reactive queries
(`useQuery`), so Next's server-side caching has nothing to cache. With it on,
every Clerk/session read would need its own `<Suspense>` boundary or it's a
build error — complexity with no benefit for this app.

**Trade-off:** No static shell prerendering of signed-in pages. Irrelevant here;
I'd revisit if we added server-rendered, SEO-relevant pages.

## 8. Gate UI on Convex auth state, not Clerk's

**What:** Components use Convex's `<Authenticated>` / `<Unauthenticated>` /
`<AuthLoading>` and `useConvexAuth()` instead of Clerk's equivalents.

**Why:** Clerk can say "signed in" slightly before Convex has received and
validated the token. Using Convex's state means we never fire an authenticated
query that would fail with "not signed in".


## 9. Schema change on live data: widen → backfill → narrow

**What:** Renaming `clerkId` to `tokenIdentifier` failed to deploy, because Convex
validates existing documents against the new schema. I did it in three pushes:
1. Schema with both fields optional (old and new docs both valid).
2. A one-off `internalMutation` that set `tokenIdentifier` from `clerkId` and
   removed `clerkId`, run with `npx convex run`.
3. Schema back to `tokenIdentifier: v.string()` only; deleted the migration.

**Why:** It's the standard safe pattern. The user kept the same `_id`, so
nothing that references them broke.

**Alternative:** Wipe the table. Fine for one dev row, but it's the habit you
need in production, so I practised it.

## 10. Data minimisation on the public page is enforced with `returns`

**What:** `tools.listPublic` is the only function callable signed-out. It maps
to `{ name, category }` AND declares `returns: v.array(v.object({ name, category }))`.

**Why:** The mapping is what hides the data; the `returns` validator makes it a
contract. If someone later returns the whole document, Convex throws instead of
leaking owner ids or descriptions. No `_id` is returned either, so the landing
page has no handle to probe other functions with.

**Elsewhere:** loan lists return names only (`convex/lib/loanView.ts`), never the
other party's email. Only `admin.allUsers` returns emails.

## 11. `today` is passed in by the client for display queries

**What:** `tools.list({ today })` takes the date as an argument.

**Why:** Convex caches query results and re-runs them only when the data they
read changes. A query that read the clock would serve a stale "today" from the
cache, so Convex guidelines forbid it.

**Which date:** the client sends **UTC** today (`utcToday()` in `lib/ui.ts`),
the same date the mutations use. So does every badge and button that mirrors a
rule ("Overdue", "Expired", hiding Approve). With the viewer's local date, a
user east of UTC just after midnight would see a tool as "Overdue, still out"
while the server still lets it be booked, and a user west of UTC late in the
evening would see an Approve button the server then refuses. The user's local
date is only used to pre-fill the date pickers.

**Safe because:** it only affects what's *displayed*. Every rule that matters
(can I request these dates?) runs in a mutation, which may read the clock.

## 12. Loan status is a small state machine

**What:** `convex/lib/loanRules.ts` has a table of allowed moves:
`pending → approved | declined | cancelled`, `approved → returned`. Everything
else is final. Every status change goes through `setStatus`, which checks it.

**Why:** One place to read the rules, one place to test them. It also makes the
UI simpler: buttons are shown per status, and a stale tab clicking an old
button gets a clear error instead of corrupting state.

## 13. Request validation rules

- **Start ≤ end, valid real dates** (`2026-02-30` is rejected via a Date round-trip).
- **Start not in the past**, with **one day of slack**: the server's "today" is
  UTC, so a user west of UTC (e.g. New York at 9 pm, when it's already tomorrow
  in UTC) is a day behind the server late in their evening. Without slack they
  couldn't request their own "today". Users east of UTC are ahead of the
  server, so they never need it.
- **End not before (UTC) today**, no slack. Otherwise a request covering only
  yesterday would pass the start check and be overdue the moment it was
  approved. Trade-off: that New York user at 9 pm can't book a loan that ends on
  their local today; they can start today and end tomorrow.
- **At most 30 days** (`MAX_LOAN_DAYS`). Not in the brief; stops a single request
  blocking a tool for a year.
- **One pending request per borrower per tool.** Keeps the lender's inbox clean
  and avoids accidental double-submits.
- **Can't borrow your own tool.**
- **Approve refuses an expired request** (`isExpiredRequest`: still pending and
  the dates would no longer be accepted, i.e. the start is more than a day in
  the past or the end is before today). Nothing expires requests on a
  timer, and approving one would create a loan that is overdue at once, so the
  next reminder run would email someone about a tool they never got. The UI
  shows "Expired" and hides Approve; the lender declines and the borrower asks
  again with new dates.

All live in pure functions (no database), so they are unit-tested directly.

## 14. Overlap is checked on request AND on approve

**What:** Two loans overlap when `a.start <= b.end && b.start <= a.end`
(inclusive ranges: returning on the 3rd and starting on the 3rd is a clash).

- On **request**: a friendly early "already booked" error.
- On **approve**: the authoritative check. Several *pending* requests may
  overlap each other (they're just asks); the first one approved wins, and
  approving a second gets "Overlaps an approved loan… Decline this one instead."

**Why approve is safe under concurrency:** Convex mutations are serializable
transactions. If two approvals race, one commits first and the other is
retried by Convex, sees the new approved loan in its read, and fails. No locks
or unique constraints needed.

**Index:** `by_toolId_and_status_and_endDate` lets the check read only approved
loans for that tool that end on/after the requested start, then filter the few
remaining in code.

**An overdue loan still blocks the tool.** Date overlap alone isn't enough: an
approved loan whose end date has passed means the tool is in the borrower's
garage until the lender marks it returned. `findOverdueLoan` (same index,
`endDate < today`, first match) makes `request` and `approve` refuse with
"This tool hasn't come back from its last loan yet", and `tools.list` returns
`overdueSince` so the page shows "Overdue, still out" instead of "Available".
Both checks live in `convex/lib/availability.ts`.

## 15. One "remove listing" path for owners and admins

**What:** Admin removal calls the same `tools.remove` mutation; the check is
`canRemoveTool(user, tool)` = owner OR admin.

**Why:** Removal has side effects (cancel pending requests). Two mutations would
mean two copies of those side effects that could drift apart.

## 16. `SignedInGate` for every signed-in page

**What:** Pages render only after Convex has validated the token AND the user's
`users` row exists.

**Why:** Right after sign-in there's a moment where Convex knows the token but
`storeUser` hasn't finished. Queries run then would throw "You must be signed
in." The gate waits for `users.me` to return a row.

## 17. Clerk's `createRouteMatcher` deprecation warning

Clerk now warns that path-based checks in middleware can drift from Next's
routing. That's exactly why `proxy.ts` is only a convenience redirect here
(#1): every piece of data is protected inside the Convex function that returns
it. I left `createRouteMatcher` in place for the redirect; replacing it is a
cosmetic change.

## 18. Verified permissions with fake identities

`npx convex run --identity '{"subject":"test_bob","issuer":"https://test.local",...}'`
calls functions as a made-up user against the dev deployment. I used it to
check every refusal (borrow own tool, approve someone else's request, edit or
remove another user's tool, non-admin calling admin functions, signed-out
calling `tools.list`). The same checks now run as automated tests in
`convex/permissions.test.ts`.

## 19. Webhooks are scheduled from the mutation, sent from an action

**What:** Loan mutations call `notifyLoanEvent(...)`, which does
`ctx.scheduler.runAfter(0, internal.notifications.send, ...)`. The action does
the `fetch`.

**Why:** Mutations can't call the network (they must be deterministic so Convex
can retry them). Scheduling is part of the mutation's transaction: if the
mutation throws, nothing is scheduled; if it commits, the send is guaranteed to
be attempted. That's the "transactional outbox" pattern without building an
outbox table.

**Alternatives:** Call the action from the client after the mutation (lost if the
tab closes; and a client could trigger notifications without the state change).
A polling worker reading an outbox table (more moving parts).

## 20. Signature: HMAC-SHA256 over `timestamp + "." + rawBody`

**What:** `convex/lib/hmac.ts`. Headers `X-LendLoop-Timestamp` (unix seconds) and
`X-LendLoop-Signature` (hex). Receiver rejects if the timestamp is more than
5 minutes off, then compares in constant time.

**Why each part:**
- **HMAC with a shared secret** proves the request came from someone who knows
  the secret and that the body wasn't changed.
- **Timestamp inside the signed string** stops replays: a captured request
  stops working after 5 minutes, and the attacker can't refresh the timestamp
  without breaking the signature.
- **Raw body**: n8n's Webhook node has "Raw Body" on, and the Code node hashes
  those exact bytes. Re-serialising the parsed JSON could reorder or re-escape
  and break valid signatures.
- **Constant-time compare**: `===` stops at the first wrong character, and
  that timing difference can be measured to guess a signature byte by byte.
  n8n uses Node's `crypto.timingSafeEqual`; the Convex runtime has no
  equivalent, so `constantTimeEqual` is a small XOR loop.

**Why Web Crypto in Convex:** `crypto.subtle` exists in the default runtime, so
no `"use node"` file is needed.

**Alternatives:** n8n's built-in Header Auth (a static token: no body integrity,
replayable forever); mTLS (strong, but heavy for this setup).

## 21. Retry only what can succeed later

**What:** `send` retries network errors, 429 and 5xx, up to 3 attempts (after
10 s, then 60 s) by scheduling itself with `attempt + 1`. Other 4xx responses
(like 401) fail immediately. The final outcome is recorded once in
`automationEvents` with a reason, e.g. `HTTP 502 after 3 attempt(s)`.

**Why:** A wrong secret or bad payload will fail forever. Retrying it just
hides the problem for a minute. A restarting n8n or a tunnel blip is worth
retrying. The scheduler, not `setTimeout`, waits between attempts, so no
action sits idle (actions have a time limit and cost while running).

**Delivery is at-least-once:** if n8n handled the request but the response was
lost, we send again. The payload's `eventId` (`notify:<loanId>:<event>`) is
stable across retries, and n8n skips ids it has already sent (#29), so the
borrower still gets one email.

**Same policy on the n8n side:** n8n's HTTP Request node retries *any* error,
4xx included. So n8n's calls to Convex are Code nodes using
`this.helpers.httpRequest` with `ignoreHttpStatusErrors`, which retry only no
response / 429 / 5xx (3 attempts, 2 s then 5 s) and re-sign every attempt.

**Verified:** wrong secret in Convex → 401 → failed after 1 attempt; n8n
stopped → 502 → failed after 3 attempts.

## 22. Minimal webhook payload

**What:** `{ eventId, event, loan: { toolName, startDate, endDate },
recipient: { name, email }, otherParty: { name } }`. Every field is used by
the message or the dedupe; the loan id, loan status and recipient role were
dropped because nothing read them. The payload is built from the live rows on
each attempt (`buildPayload`), so a retry sends current names and dates. That's
fine: `eventId` is fixed by the event, which is what the dedupe needs, and the
only fields that can change between attempts (a renamed tool, an updated name
or email) are better current than stale. A deleted row makes the send fail with
"loan, tool or user not found"; a recipient with no email is recorded as failed
without posting.

**Why:** The brief asks for "only the fields it needs". n8n gets the one email
address it must send to, not the other party's, no user ids, no tool
description. Less data in n8n's execution logs means less to leak.

## 23. The secret is never typed, printed or committed

**What:** Generated with `openssl rand -hex 32` inside a shell variable, written
to `n8n/.env` (`chmod 600` via `umask 077`, git-ignored) and to Convex with
`npx convex env set`, then unset. n8n reads it with `$env.LENDLOOP_WEBHOOK_SECRET`
in the Code node (`N8N_BLOCK_ENV_ACCESS_IN_NODE=false`), so the workflow JSON
only contains the variable *name*.

**Export check:** `./n8n/export-workflows.sh` greps the exported files for the
secret value and exits non-zero if found. It also removes n8n's `shared` block
(the owner's project, which would include your name/email) and clears
`staticData` (runtime state such as the seen-`eventId` list).

**Alternative:** an n8n Credential (encrypted in n8n's DB). Better in a team
instance, but Code nodes can't read credentials, and HMAC over the raw body
needs a Code node.

## 24. Cloudflare quick tunnel

**What:** a `cloudflared` container next to n8n: `tunnel --url http://n8n:5678`.

**Why:** Convex runs in the cloud and needs a public HTTPS URL for n8n. A quick
tunnel needs no account and no port forwarding; the HMAC check means a public
URL is fine (unsigned requests get 401).

**Trade-off:** the URL is random and changes when the tunnel container restarts,
so `N8N_WEBHOOK_URL` must be re-set. Production: a named tunnel or n8n on a real
domain.

## 25. Pinned image versions

`n8n:2.49.8` and `cloudflared:2026.11.2` instead of `:latest`, so a
`docker compose pull` can't silently change behaviour (n8n changed Code node
execution between majors). Upgrading becomes a visible diff.

## 26. Overdue reminders: n8n schedules, Convex decides

**What:** n8n's Schedule Trigger (daily 09:00 Europe/Tirane) calls
`GET /overdue-loans`; Convex returns approved loans with `endDate < today`
(index `by_status_and_endDate`), minus loans already reminded successfully
today. n8n sends, then reports each result to `POST /reminder-status`.

**Per-run cap:** at most 100 loans per run (and at most 1,000 rows scanned).
Already-reminded loans are skipped *before* the cap, so a second run the same
day gets the next batch instead of the same 100; `hasMore: true` tells n8n to
log a warning. Taking 100 and then filtering would starve loan 101 onwards
forever.

**Why:** The brief puts the schedule in n8n. Keeping the *query* in Convex
means the overdue rule lives in one place (`isOverdue` / the index) and n8n
never needs database access or a Convex deploy key; it sees only what one
reminder needs (borrower name + email, tool, end date, days overdue).

**Alternative:** a Convex cron that emails directly. Simpler, but the brief
asks for n8n, and n8n gives a visual, retryable, swappable delivery step.

## 27. `today` is decided by Convex, in UTC

**What:** `GET /overdue-loans` returns `{ today, loans }`; n8n echoes `today`
in each write-back, and the idempotency key uses that date.

**Why:** One clock decides. If n8n (Tirane time) and Convex (UTC) each computed
the date, a run near midnight could produce two different keys for the same day.
The write-back only accepts today or yesterday (UTC) so a run that straddles
midnight still succeeds, but a buggy or replayed old date is rejected (400).

**Trade-off:** "overdue" flips at 00:00 UTC, not local midnight. Production:
store a timezone per user/community (listed in the README).

## 28. Idempotent write-back: `overdue:{loanId}:{date}`

**What:** `reminders.recordReminder` looks the key up first:
no row → insert (`created`); row is `sent` → no change (`duplicate`);
row is `failed` and the new report is `sent` → upgrade (`updated`).
Duplicates still return **200**.

**Why:** n8n retries the write-back when it gets no response, so Convex can
receive the same report twice (the first succeeded but the response was lost). Returning 200
for a duplicate lets the retry succeed instead of failing the workflow.
Convex mutations are serializable transactions, so two identical reports
arriving at the same time can't both insert: one commits, the other re-runs
and sees the row.

**Verified:** 3 replays of the same signed report → 3 × `200 duplicate`, row count unchanged.

## 29. One failed reminder doesn't stop the others

**What:** "Send reminder" retries **each loan on its own**, inside the Code
node: a transient error is retried after 1 s, then 3 s (3 attempts); a
permanent one (address rejected) isn't retried. A loan that still fails comes
out as `{ error }` and is written back as `status: "failed"`. The demo treats
addresses ending in `.invalid` as rejected and `.flaky` as failing once.

**Why not n8n's Retry On Fail:** it works per node, not per item. With
"continue on error" in per-item mode the node never fails, so it never
retries (checked in n8n's task-runner source). Without it, a retry re-runs
every item and re-sends to borrowers who already got their reminder.

**Why continue:** a bad address is a per-loan problem; it should be visible on
that loan ("Overdue reminder failed"), not abort the run for every other
borrower. The write-back step works the same way: it reports every loan, then
fails the run if any report failed. Whole-run problems (Convex down, bad
signature) fail the execution, which triggers the Error workflow (#30).

**Notifications dedupe on `eventId`:** "Send notification" keeps the ids it
has sent in the workflow's static data (7-day expiry) and answers a repeat
with 200 without sending. That covers a Convex retry after a lost 200 and a
replay inside the 5-minute signature window. Limits: static data is per n8n
instance, saved when the run ends (two copies arriving at the same moment
could both send), and re-importing the workflow resets it. Production: an n8n
Data Table or Redis, plus the provider's idempotency key.

**Known gap:** a reminder can be sent twice on the same day. If it is sent but
the write-back fails after its retries, Convex has no `sent` row for today, so
a re-run the same day (manual "Run now", or the run retried) sends it again.
Two runs at the same moment can also both send before either writes back.
Tomorrow's reminder is not a duplicate: it has its own key. That is
at-least-once delivery: an extra email is better than a missed one.
Production: pass `overdue:{loanId}:{date}` to the mail provider as its
idempotency key.

## 30. Error workflow logs; it doesn't write to Convex

**What:** "LendLoop - Error handler" (Error Trigger → Code) is set as
`settings.errorWorkflow` on both workflows and logs one greppable line:
`[automation error] workflow=… node=… error=… execution=…`.

**Why not report to Convex:** `automationEvents` rows belong to a loan; a
workflow-level failure (e.g. Convex unreachable) has no loan, and if Convex is
the thing that's down the report would fail too. Per-loan failures are already
recorded through the normal write-back (#29).

**Rejected inbound requests count too:** in "Loan notifications" the 401
branch responds, then a Stop and Error node fails the run ("Rejected loan
event: signature mismatch"), so forged requests show up in the same log
instead of finishing as successful runs. Trade-off: the tunnel URL is public,
so anyone who finds it can add noise to that log (not harm: nothing is sent).
Production: rate-limit the webhook and alert on a threshold, not every line.

**Note:** error workflows don't run for executions started in the editor.
They do run for schedule, webhook and CLI (`n8n execute`) runs. Tested: wrong
secret → the GET failed after 1 attempt with 401 (no retry), then the handler
logged it; Convex unreachable → 3 attempts, then the handler; a forged
notification → 401, then the handler.

## 31. `testing:backdateLoan` for demos

**What:** an `internalMutation` that moves a loan's dates into the past, so the
overdue flow can be shown today. Internal = callable only with deploy access
(`npx convex run`), never from the browser. Would not be deployed to production.

## 32. Tests: Vitest + convex-test, under `convex/`

**What:** `npm test` runs 92 tests in two layers:
- **Pure unit tests** (`convex/lib/*.test.ts`): HMAC sign/verify (tampered,
  stale, future, missing headers, bad timestamp, uppercase hex, and a
  cross-check against Node's `crypto`, which is what n8n uses), the pure
  permission checks, and the loan rules (overlap edge cases, date validation,
  state machine, overdue, expired requests).
- **Integration tests** (`convex/permissions.test.ts`, `convex/reminders.test.ts`,
  `convex/notifications.test.ts`) with `convex-test`: real functions, an
  in-memory DB, fake signed-in users, and a stubbed `fetch` for the webhook.
  They call mutations the way a browser console could: non-lender approves,
  owner borrows own tool, overlapping approval, admin-only queries, idempotent
  write-back, and the signed HTTP endpoints (`t.fetch`). A "time passing" group
  moves the fake clock forward: an overdue tool can't be re-booked until it's
  returned, and an expired request can't be approved (including one that
  covers only yesterday). The notification tests check the signed payload, the
  retry policy (4xx once, 5xx up to 3 times) and that missing config, a missing
  email or a crash are each recorded as `failed`.

**Why this split:** the rules worth testing most are pure functions, so they're
fast and need no setup. The integration tests prove the rules are actually
*wired in* to every function.

**Details:**
- Vitest runs in `edge-runtime`, close to the Convex runtime (Web Crypto, no Node).
- Fake timers stop scheduled webhooks from firing during tests.
- `*.test.ts` files sit in `convex/` but are never deployed: the Convex CLI
  skips files with more than one dot in the name.
- convex-test doesn't enforce public vs internal (the real server does), so one
  test asserts that `setRole`, `backdateLoan` and the reminder functions are
  registered as internal. Checked against the live dev deployment too: a public
  call to `users:setRole` gets "Could not find public function".
- `@types/node` was bumped from 20 to 22 to match the Node version in use
  (Vitest 5 requires ≥22 types).

**Not tested automatically:** the React UI and the n8n workflows. The
workflows were tested by hand (signed/tampered/stale requests, re-runs,
per-loan retries, 4xx vs 5xx, dedupe, the error workflow); see README "Testing".

## 33. Security review

Went through every public Convex function, the HTTP routes, the n8n setup and
the env files. Changes made:

- **n8n port bound to `127.0.0.1`.** It was published on all interfaces, so
  anyone on the same Wi-Fi could open the editor. The tunnel reaches n8n over
  the Docker network and doesn't need the host port.
- **`loans.request` no longer uses `.filter()`** after the index (Convex
  guideline): bounded `.take(100)` + a JS check.
- **`.env.example`** now lists `NEXT_PUBLIC_CONVEX_SITE_URL` too.

Checked and fine:
- Every public mutation/query starts with `requireUser` / `requireAdmin` /
  `requireLender` / `requireBorrower` / `requireToolOwner`. Owner, lender and
  borrower ids always come from the DB or the JWT, never from arguments.
- Role can only change through the internal `users:setRole`.
- No public function returns another user's email. Only admins (`allUsers`)
  and the n8n payloads (recipient only) contain emails.
- `listPublic` has a `returns` validator: only name + category can leave.
- Unsigned HTTP requests are rejected before any parsing or DB read. With
  no secret configured, they fail closed (500).
- `automationEvents.detail` (error text) never reaches the browser.
- `.env*` is git-ignored (except `.env.example`); exported workflows contain
  no secrets (grep in README).

**Known / accepted for a demo:**
- **The quick tunnel exposes all of n8n, not only the webhook.** The editor is
  protected only by the n8n owner login, so the owner account must be created
  right after the first `docker compose up`. Production: put n8n behind a
  reverse proxy that only forwards `/webhook/*`, or keep the editor on a VPN.
- Loan objects sent to the client include `lenderId` / `borrowerId`. These are
  opaque ids, and no public function accepts a user id except the admin-gated
  `setTrustedLender`, so they can't be used for anything.
- No rate limiting (see README "What I'd change for production").
