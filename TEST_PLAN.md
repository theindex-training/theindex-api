# Characterization Test Plan: theindex-api

Covers every piece of business logic in `src/` as of commit `86cd3a8` (Nov 2026). The rules for writing tests are in `CLAUDE.md` § Testing rules. In short: **current behavior is the spec**, don't touch production code, test through services and HTTP, mock only DB/HTTP/time, and every test must fail if its rule breaks.

## How to use this file

- `- [ ]` on a **module heading** = module done (all its P0/P1 cases written and green). Tick individual cases as you go.
- Case IDs (`SET-05`) are stable. Reference them in test names, e.g. `it('SET-05 splits PUNCH paidCents across initialCredits', ...)`.
- Layer tags:
  - **[U]** unit, no DB. Pure functions and guards.
  - **[I]** service integration against a real Postgres test DB, via a Nest `TestingModule`.
  - **[E]** HTTP e2e with supertest against the full `AppModule` (configured like `main.ts`) + real Postgres.
- Priority inside a module: **P0** must have, **P1** should have, **P2** nice to have.
- ⚠ **Suspect** = current behavior looks unintended. Write the test to assert the *current* behavior, put `// CHARACTERIZATION: possibly unintended` above it, and add an entry to `TEST_NOTES.md` (format in `CLAUDE.md`). Don't fix it in the same PR.
- "Assert" lists what the test must check so it fails when the rule breaks. Assert on outcomes: return values, DB rows, HTTP status/body, balances. Never just "was called".

## Risk ranking

Risk = how much damage a regression does × how likely a change is to break it.

| # | Module | Risk | Why | Main layer |
|---|---|---|---|---|
| 1 | Settlements | **P0** | Computes trainer payouts and takes money out of the cash register. Complex rounding/ordering/TIME-pending rules. | I, E |
| 2 | Subscriptions (purchase, reconciliation, delete, resolver) | **P0** | Money in, credit balances, retroactive payment of unpaid attendance. | I, E |
| 3 | Attendance write path (create, batch, delete) | **P0** | Consumes/restores credits; decides PAID vs UNPAID. | I, E |
| 4 | Cash register | **P0** | Running balance, non-negative invariant, idempotency. | I, E |
| 5 | Auth + access control (login, JWT, RolesGuard, per-route roles, trainee scoping) | **P0** | One decorator edit can expose money/admin routes. JWT claims are a cross-repo contract. | U, E |
| 6 | Accounts | **P0** | Passwords, provisioning, account disable; TRAINER can currently act on ADMIN accounts. | I, E |
| 7 | Date/time utilities | **P1** | Underpin attendance timestamps, settlement periods, reports. Timezone-sensitive. | U |
| 8 | Attendance read path (dates, sessions + price info, reports) | **P1** | Shown to staff; price info mirrors settlement math. | I |
| 9 | Plans | **P1** | Plan shape feeds subscription credits/duration. | I, E |
| 10 | Trainee profiles (CRUD, linking, overview, insights) | **P1** | Search is broken today; link inconsistencies affect JWT claims. | I, E |
| 11 | Subscriptions cron | **P1** | Daily status change of TIME subscriptions. | I |
| 12 | Trainer profiles | **P2** | Simple CRUD; open read access. | I, E |
| 13 | Training times | **P2** | Simple CRUD; used by session grouping. | I, E |
| 14 | Gym locations / gym subscriptions | **P2** | Simple CRUD with soft delete. | I, E |
| 15 | Bootstrap + app/health | **P2** | Startup seeding. | I, E |

**Suggested execution order** (differs from risk on purpose): Phase 0 infra → §7 date utils (cheap, no DB, everything else depends on them) → §5 role matrix → §1–4 → §6 → the rest.

---

## Phase 0: Test infrastructure

- [x] **Phase 0 done** (INF-01–11)

- [x] **INF-01** Test database (done: `test/int/test-app.ts`, `TEST_DB_*` env vars, refuses names not ending in `_test`, `dropSchema` per suite). Use a dedicated Postgres DB (e.g. `theindex_test`), never the dev DB. Use `synchronize: true` and `TRUNCATE ... RESTART IDENTITY CASCADE` on all tables between tests. Locally: `docker run postgres:16`. In CI: a service container.
- [x] **INF-02** Jest layout (done: `test/jest-int.json`, `npm run test:int`; e2e scripts unchanged apart from `TZ=UTC`):
  - Keep `npm test` DB-free: `src/**/*.spec.ts` = [U] only.
  - Add an integration config for `*.int-spec.ts`. Note the current `testRegex` `.*\.spec\.ts$` does *not* match `.int-spec.ts`.
  - e2e stays in `test/*.e2e-spec.ts`.
  - Add npm scripts `test:int` and `test:e2e`. Use `--runInBand` for DB suites.
- [x] **INF-03** Pin timezone: run every Jest command with `TZ=UTC` (script prefix). UTC is what the `node:24-alpine` image uses unless compose overrides it; see Q1. Add a guard test that fails if `new Date(2025, 0, 1).getTimezoneOffset() !== 0`, so a misconfigured run fails loudly instead of producing wrong expectations. **Also run Jest on the `.nvmrc` Node version** (24 since Nov 2026; same as CI and the production image). `Intl` output can differ between Node/ICU versions, which is how the DT-01 midnight bug passed locally on Node 22 and only failed in CI.
- [x] **INF-04** Clock helper. `freezeTime(iso)` = `jest.useFakeTimers({ now, doNotFake: [everything except 'Date'] })`. Fake only `Date`: faking `setTimeout`/`nextTick` breaks the `pg` driver and Nest. "now" in this codebase always comes from JS `new Date()`, never SQL `now()`, so this controls all business time. Exception: `@CreateDateColumn` values come from the DB clock, and Postgres `now()` is the *transaction start*, so rows inserted in one transaction share `createdAt`.
- [x] **INF-05** Data builders. Create trainers, trainees, locations, plans, subscriptions and attendance. Prefer the real services, e.g. `SubscriptionsService.createForTrainee`, so setup follows real rules. Insert directly via repositories only for states the API can't produce (e.g. `EXPIRED` status). Give every attendance a **distinct `trainedAt`** unless the test is about ties: ordering ties fall back to `createdAt`, which is identical inside one transaction. Suites that need more modules pass `setupIntegrationSuite({ extraImports })`; `test/int/auth-setup.ts` has `authImports()` (AuthModule + AccountsModule with a fixed test `JWT_SECRET`) and `decodeVerifiedJwt()`. Reach other services with `fx.moduleRef.get(...)`.
- [x] **INF-06** e2e app factory (done: `test/e2e/e2e-app.ts` `createE2eApp()` / `setupE2eSuite()`: `main.ts` setup, refuses a `DB_NAME` not ending in `_test`, truncates all tables and re-runs the real admin seed before each test, closes the app in `afterAll`; `test:e2e` now runs `--runInBand` and the e2e config loads the TZ guard. `test/app.e2e-spec.ts` still builds its own app; it doesn't touch the DB). Build `AppModule` and then apply the same setup as `main.ts`: `setGlobalPrefix('api')` and `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })`. `main.ts` isn't exported, so the setup is duplicated in the test (see Q4). Always `await app.close()` in `afterAll`. That runs `SubscriptionsCronService.onModuleDestroy`, clears the cron timer, and removes the need for `--forceExit`. Set `JWT_SECRET` *before* compiling: `JwtStrategy` reads `process.env.JWT_SECRET` in its constructor.
- [x] **INF-07** Auth helpers (done in `E2eContext`: `loginAs`, `loginAsAdmin`, `provisionAndLogin(profileType, profileId)` through the real admin provisioning route, and `signTokenWithoutProfile(role)` via the app's `JwtService`):
  - `loginAs(email, password)` through `POST /api/auth/login`. Seed the admin through `SEED_ADMIN_EMAIL/PASSWORD`, so the real `BootstrapService` runs.
  - `signTokenWithoutProfile(role)` with the same secret, for a stored account connected to no profile (a TRAINEE without `traineeProfileId`, a TRAINER without `trainerProfileId`).
- [x] **INF-08** Fix stale baseline tests. `src/app.controller.spec.ts` and `test/app.e2e-spec.ts` expect `'Hello World!'`, but production returns `'Hello TheIndex!'`. Update the expectations, since current behavior is the spec. The e2e must also use `/api`. This is a test-only change.
- [x] **INF-09** Replace `src/cash-register/cash-register.service.spec.ts`. It spies on the private `applyTransaction` and only checks it wasn't called, which breaks two rules. Replace it with CR-07 [I], which asserts on rows and balance.
- [x] **INF-10** CI gate (approved by the owner; done in `docker-ghcr.yml`: `lint` + `test` jobs on every PR and push to `main`; `build-api` and `deploy` need both. Lint gate added Nov 2026 after the 36 baseline errors were fixed: `npm run lint:check`, `--max-warnings 0`). Proposal:
  - Add a `test` job: Postgres service, `npm ci`, build, lint (non-fix, `npm run lint:check`, now a separate `lint` job), `test`, `test:int`, `test:e2e`, all with `TZ=UTC`.
  - Make `build-api` `needs: test`.
  - Also run it on `pull_request`.
- [x] **INF-11** New test files must pass `npm run lint:check` (0 errors, 0 warnings since Nov 2026; enforced in CI).

---

## 1. Settlements: P0
- [x] **Module done** (pure: `settlement-periods.spec.ts`, `settlement-calculation.spec.ts`; service layer: `settlements.service.int-spec.ts`; HTTP: `test/e2e/settlements.e2e-spec.ts`, SET-03, SET-35, SET-36, SET-40–44, SET-53)
- [x] **Service layer done** (`settlements.service.int-spec.ts`).

Code: `settlements/settlements.service.ts`, `settlements-cron.service.ts`, `settlement-periods.ts`, `settlement-calculation.ts`, `settlement-lock.ts`, `settlements.controller.ts`, `settlement-allocation.util.ts`.

**Since Nov 2026 reports are automatic** (the owner's decision; this replaced manual "generate" and delete, and fixed SET-02, SET-03, SET-09, SET-10, SET-25, SET-31 and ATT-24 below):
- One report per half month (1st–15th, 16th–end, Europe/Sofia dates), created as a DRAFT at 04:00 Sofia the day after the period (`SettlementsCronService`: on start, catching up, then daily). The first one follows the latest existing report.
- A draft is worked out whenever it is read; finalizing works it out once more, stores its allocations and lines, takes the total out of the cash register and makes it FINAL. Only after its period, and oldest first.
- Each training is paid once, to its trainer, by the first report whose period end has passed once its value is known: PUNCH from the later of the training and the purchase (`createdAt`), TIME when the pass ends, unpaid never (it waits). A report also pays earlier periods' trainings that became payable since (`fromEarlierPeriod`), except those an earlier draft pays. Its own period's trainings that wait are listed (`waiting`: `UNPAID`, `TIME_PASS_NOT_ENDED`, `NEXT_REPORT`).
- Attendance dated on or before the end of the latest FINAL report can't be recorded or deleted (409).

### Periods and creating reports
- [x] **SET-60** [U] P0. `settlement-periods.spec.ts`: half months (Feb, leap years), the period after one (incl. after a mid-half manual period), Sofia bounds across DST, creation at 04:00 Sofia, `periodsDue` (catch-up, first report with none yet), `nextSettlementRun`.
- [x] **AUTO-05..06** [I] P0. `create-due` (the job on demand): after the manual Jan 1 – Nov 15, 2026 report it creates every due half month in order and nothing before it, then 409 naming the latest report and when the next one comes; nothing before 04:00 Sofia. HTTP: e2e SET-45 (ADMIN 201 then 409, TRAINER 403) and the role matrix.
- [x] **AUTO-01..04** [I] P0. Creates the last ended half month when there is none; Nov 16–30 only from 04:00 Sofia on Dec 1 after the manual report to Nov 15; catches up in order and twice at once without duplicates; the job runs on start.

### What a report pays
- [x] **SET-02** [I] P0. Periods are `[periodStart 00:00 Sofia, periodEnd+1 00:00 Sofia)`, whatever the server TZ (DT-06 repeats it under Sofia).
- [x] **SET-04** [I] P0. Unpaid trainings pay nothing and wait in their own report only.
- [x] **SET-05** [I] P0. PUNCH value = `splitCents(paidCents, initialCredits)` by `(trainedAt, id)`; the unused credits are never paid.
- [x] **SET-06** [I] P0. A PUNCH training keeps its place in the pass across periods.
- [x] **SET-07/SET-09** [I] P0. A TIME pass waits until it ends (`TIME_PASS_NOT_ENDED`), then the report of the period it ends in pays all its trainings, the earlier ones carried over.
- [x] **SET-19** [I] P0. The owner's example: a $100, 30-day TIME pass bought Jan 12 (ends Feb 11) with 10 trainings (Jan 13, six Jan 15–31, three Feb 1–11). The Jan 1–15 and Jan 16–31 reports pay none (they list them as waiting for Feb 11); the Feb 1–15 report pays all ten at $10, January's carried over, to whoever led each; finalizing in order pays $0, $0, $100. The pure spec adds the 20-training variant ($5 each).
- [x] **SET-20** [I] P0. A one-month pass from Apr 16 ends May 16 00:00 Sofia, so the May 1–15 report pays all its trainings (April's carried over) and a training at 00:30 on May 16 is UNPAID, waiting in May 16–31.
- [x] **SET-10** [I] P0. A training is paid once: a second (old, duplicate) report for the same period pays nothing for it.
- [x] **SET-15** [I] P0. Unpaid trainings covered by a pass bought later are paid by the report of the purchase.
- [x] **SET-16** [I] P1. A pass bought after the period end waits for the next report (`NEXT_REPORT`).
- [x] **SET-17** [I] P1. A draft is live: trainings recorded or deleted after it was created count.
- [x] **SET-18** [I] P1. While an older report is a draft, the next one leaves its trainings to it.
- [x] **calculation** [U] P0. `settlement-calculation.spec.ts`: the same rules as pure functions (boundaries to the ms, finalized reports, `trainerTotals`).

### Finalize
- [x] **SET-20** [I] P0. Stores allocations and lines (with `details` and the waiting count), one `SETTLEMENT_OUT` of −Σ, status FINAL with `finalizedAt`.
- [x] **SET-21** [I] P0. Balance too low: 400, stays DRAFT, nothing stored, balance unchanged.
- [x] **SET-22** [I] P0. A report paying nothing becomes FINAL with no cash movement.
- [x] **SET-23** [I] P0. Finalizing a FINAL report is a no-op.
- [x] **SET-24** [I] P1. Unknown id → 404 `Settlement not found`.
- [x] **SET-25** [I] P1. Pays what the draft pays at finalize time.
- [x] **SET-26** [I] P1. A FINAL report shows what it paid; its period's trainings still waiting are worked out live.
- [x] **SET-27** [I] P1. Replaces the rows an old manual draft stored when it was generated.
- [x] **SET-28** [I] P0. 409 while an older report is a draft. (HTTP: SET-44.)
- [x] **SET-29** [I] P1. 409 before the period is over (Sofia midnight).

### Attendance in a finalized period
- [x] **SET-50** [I] P0. Recording a training dated in it is refused (409), single, batch and preview. (HTTP: SET-53.)
- [x] **SET-51** [I] P0. Deleting one is refused (409); after the period both work. (ATT-24.)
- [x] **SET-52** [I] P1. A pass bought later still pays the unpaid trainings of a finalized period (in a later report).

### Read
- [x] **SET-03** [E] P1. No route creates or deletes a report: `POST /settlements` and `DELETE /settlements/:id` → 404.
- [x] **SET-32** [I] P2. `list()` is ordered by period, latest first.
- [x] **SET-33** [I] P1. `getById` → `{ settlement, lines, waiting }`; `trainerId` limits lines and waiting; unknown → 404.
- [x] **SET-34** [I] P1. `allocations`: defaults `limit 50`, `offset 0`, order `trainedAt, id`, `total` before paging, the `trainerId` filter; unknown → 404.
- [x] **SET-35** [E] P2. Allocation query validation: `limit` 0 or 501 → 400, `offset` −1 → 400, non-UUID `trainerId` → 400, and numeric strings are coerced.
- [x] **SET-36** [E] P1. `GET /:id` body shape: lines with `punchCents`, `timeCents`, `earlierPeriodsCents`, `earlierPeriodsCount`, `waitingCount`.

### Access (see also Appendix A)
- [x] **SET-40** [E] P0. TRAINER `POST /:id/finalize` → 403 `TRAINER cannot finalize settlement reports`.
- [x] **SET-41** [E] P0. TRAINER `GET /:id`: only their own lines. TRAINER token without `trainerProfileId` → 403 `Trainer profile is required for this action`.
- [x] **SET-42** [E] P0. TRAINER `GET /:id/allocations?trainerId=<other>`: overridden with their own id.
- [x] **SET-43** [E] P1. TRAINER `GET /settlements` lists **all** report headers, drafts included (the owner's decision).

---

## 2. Subscriptions: P0
- [x] **Module done** (service layer: `subscriptions.service.int-spec.ts`, incl. resolver; HTTP: `test/e2e/subscriptions.e2e-spec.ts`, SUB-06, SUB-40, SUB-41, SUB-42, SUB-43)
- [x] **Service layer done** (`subscriptions.service.int-spec.ts`, incl. resolver).

Code: `subscriptions/subscriptions.service.ts`, `subscription-resolver.service.ts`, `subscriptions.controller.ts`.

### Purchase
- [x] **SUB-01** [I] P0. PUNCH plan: assert `type PUNCH`, `initialCredits = remainingCredits = plan.credits`, `endsAt null`, `status ACTIVE`, and `paidCents` defaulting to `plan.priceCents`.
- [x] **SUB-02** [I] P0. TIME plan: assert `endsAt = startsAt + durationDays × 86 400 000 ms` (fixed 24h days, so across a DST change the *local* end time shifts by 1h) and credits null.
- [x] **SUB-02 (months)** [I+U] P0. TIME plan with `durationMonths`: `endsAt` is Europe/Sofia midnight of the same day N months after the Sofia day of `startsAt` (Apr 14 → May 14 00:00, exclusive; Jan 31 + 1 month → Feb 28; DST-safe), unit-tested in `time-pass-end.spec.ts`. A training on May 13 23:30 is paid by it, one on May 14 08:00 is not.
- [x] **SUB-03** [I] P1. `startsAt`:
  - Assert omitted → frozen "now".
  - Assert an ISO datetime with offset is respected.
  - ⚠ Suspect (minor): date-only `2025-12-10` → `2025-12-10T00:00:00.000Z` (UTC midnight, not Sofia midnight).
- [x] **SUB-04** [I] P0. Payment:
  - Assert a `paidCents` override is stored.
  - Assert `> 0` creates one `SUBSCRIPTION_IN` tx (`sourceId = subscription.id`) and raises the balance.
  - Assert `0` creates no tx and leaves the balance unchanged.
- [x] **SUB-05** [I] P0. Inactive/missing trainee → 400 `Trainee not found or inactive`. Inactive/missing plan → 400 `Plan not found or inactive`. Assert no subscription row, no cash tx, and no attendance changes.
- [x] **SUB-06** [E] P1. DTO: non-UUID `planId`, negative or non-integer `paidCents`, non-ISO `startsAt`, and unknown fields → 400.
- [x] **SUB-07** [I] P2. Plan with a broken shape (PUNCH with no credits, TIME with no duration; only via direct DB edit) → 400 `Punch plan must have credits` / `Time plan must have durationDays`.

### Reconciliation of unpaid attendance on purchase
- [x] **SUB-10** [I] P0. PUNCH, N credits, M < N unpaid: assert all M become PAID and linked, `remainingCredits = N−M`, status ACTIVE, and the **returned** entity shows the updated credits.
- [x] **SUB-11** [I] P0. PUNCH, M > N:
  - Assert the **oldest** N (`trainedAt ASC`, then `createdAt ASC`) become PAID and the newer ones stay UNPAID.
  - Assert `remainingCredits 0` and status `EXHAUSTED`.
- [x] **SUB-12** [I] P1. PUNCH, M == N → EXHAUSTED.
- [x] **SUB-13** [I] P0. TIME pays only the unpaid attendance inside `[startsAt, endsAt)`; the rest stays UNPAID, as the resolver would leave it (RES-02). Fixed Nov 2026 (it used to pay all of it).
- [x] **SUB-16** [I] P0. Preview of a card for 8 with 10 unpaid: the 8 oldest covered (with trainer and gym), 2 `NO_CREDITS_LEFT`, `creditsLeftAfter` 0; nothing saved (no subscription, no cash, attendance unchanged).
- [x] **SUB-17** [I] P0. Preview of a time pass from Nov 6: Nov 1 and Nov 4 `BEFORE_START`, Nov 7 covered; the sale with the same body pays exactly that.
- [x] **SUB-18** [I] P1. Preview fails like the sale (inactive plan or trainee → 400) and uses `paidCents` as sent.
- [x] **SC-01…06** [U] P0. `sale-coverage.spec.ts`: the pure rule (PUNCH oldest first up to credits, ties by `createdAt`; TIME `[startsAt, endsAt)`; nothing unpaid).
- [x] **SUB-14** [I] P0. Scope:
  - Assert other trainees' unpaid attendance is untouched.
  - Assert the trainee's already-PAID attendance (linked to another sub) is untouched.
- [x] **SUB-15** [I] P1. Reconciliation ignores `trainedAt` vs `startsAt` for PUNCH too. Unpaid attendance from before the purchase consumes credits.

### Delete
- [x] **SUB-20** [I] P0. Delete:
  - Assert its PAID attendance becomes UNPAID with `subscriptionId null`.
  - Assert UNPAID rows and other subs' rows are untouched.
  - Assert `{ deleted: true }`. Unknown id → 404 `Subscription not found`.
- [x] **SUB-21** [I] P0. Deleting takes the sale back out of the cash register (`SUBSCRIPTION_REVERSAL`, fixed Nov 2026; it used to stay). Both rows keep the sale's `sourceDetails` with `deletedAt`; a free subscription moves no cash; 409 and no change when the register holds less; two deletes at once reverse once.
- [x] **SUB-22** [I] P1. Attendance freed by the delete is paid by the trainee's other active subscriptions, oldest first, by the resolver's rule (fixed; was ⚠ not re-reconciled, see `TEST_NOTES.md` § Fixed).
- [x] **SUB-23** [I] P1. Deleting a sub referenced by settlement allocations: assert the allocations remain with `subscriptionId null` (FK SET NULL) and unchanged `valueCents`.

### List
- [x] **SUB-30** [I] P2. `listForTrainee` returns all statuses ordered by `startsAt DESC, createdAt DESC`.

### Resolver: which subscription pays for an attendance
Test through `AttendanceService.create` (the real consumer) plus `resolveForAttendance` directly where that's clearer. Both are public.
- [x] **RES-01** [I] P0. PUNCH: eligible when ACTIVE with `remainingCredits > 0`, **regardless of `startsAt` vs `trainedAt`**. A PUNCH sub starting next month pays for today's attendance.
- [x] **RES-02** [I] P0. TIME: eligible when ACTIVE and `startsAt <= trainedAt < endsAt`. Assert start inclusive, end exclusive (attendance exactly at `endsAt` → not covered).
- [x] **RES-03** [I] P0. Status ≠ ACTIVE (EXHAUSTED, EXPIRED, CANCELLED via direct insert) is never eligible, even with credits or a matching window.
- [x] **RES-04** [I] P0. Several eligible: earliest `startsAt` wins, then earliest `createdAt`. PUNCH and TIME compete on the same ordering, e.g. an older PUNCH is used before a newer TIME that covers the date.
- [x] **RES-05** [I] P0. Another trainee's subscription is never used.

### Access
- [x] **SUB-40** [E] P0. ADMIN and TRAINER can create and delete subscriptions (incl. `paidCents: 0`). TRAINEE → 403.
- [x] **SUB-43** [E] P0. `POST /trainees/:id/subscriptions/preview`: 200 with ISO dates and the exact shape, saves nothing, DTO rules as the sale (400), TRAINEE → 403. AUTH-11 lists the route.
- [x] **SUB-42** [E] P0. DELETE takes the sale back out: `GET /cash-register` shows the reversal and the sale with `deletedAt`; 409 with the amounts when the register holds less.
- [x] **SUB-41** [E] P0. TRAINEE `GET /trainees/:ownId/subscriptions` → 200. Another trainee's id → 403 `TRAINEE can only access subscriptions for their own trainee profile`. TRAINEE token with `traineeProfileId: null` → 403.

### Renewals overview (`GET /subscription-renewals`)
New feature, tested as built (not characterization). Rules in `subscription-renewals.ts`, unit-tested in `subscription-renewals.spec.ts`; queries in `subscription-renewals.service.int-spec.ts`.
- [x] **SUB-50** [U][I][E] P1. Active trainees with at least one non-cancelled subscription, except those with nothing active who haven't trained for 90 Sofia days (or ever), each in one tab: the type of their latest active subscription, else of their latest one. PUNCH exhausted by most unpaid trainings; PUNCH active by fewest remaining credits (summed over active subscriptions); TIME exhausted by most Sofia days since the latest end (not by status, since the cron runs at 02:00 UTC); TIME active by soonest latest end. Ties by name (Bulgarian collation). ADMIN and TRAINER only.

---

## 3. Attendance write path: P0
- [x] **Module done** (service layer: `attendance.service.int-spec.ts`; HTTP: `test/e2e/attendance.e2e-spec.ts`, ATT-13, ATT-31, ATT-32)
- [x] **Service layer done** (`attendance.service.int-spec.ts`).

Code: `attendance/attendance.service.ts` (`create`, `createBatch`, `remove`), `attendance.controller.ts`.

### Create
- [x] **ATT-01** [I] P0. Eligible PUNCH:
  - Assert the attendance is PAID with `subscriptionId` set and the sub's `remainingCredits` dropped by 1.
  - Assert the response `info` is `{ paymentStatus: 'PAID', subscriptionId, subscriptionType: 'PUNCH', remainingCredits }`.
- [x] **ATT-02** [I] P0. Last credit: assert `remainingCredits 0` and status EXHAUSTED. Assert the next attendance is UNPAID, or uses the next eligible sub if there is one.
- [x] **ATT-03** [I] P0. Eligible TIME: assert PAID, no credit change, and that `info` has no `remainingCredits` key.
- [x] **ATT-04** [I] P0. No eligible sub: assert UNPAID, `subscriptionId null`, and `info.subscriptionId/subscriptionType` null.
- [x] **ATT-05** [I] P1. `gymSubscriptionId` is a **snapshot** of the trainee's value at creation. Assert changing the trainee later doesn't change old rows.
- [x] **ATT-06** [I] P0. Inactive/missing trainee / trainer / location → 400 `Trainee|Trainer|Location not found or inactive`, checked in that order. Assert nothing is persisted and credits are unchanged.
- [x] **ATT-07** [I] P1. The persisted `trainedAt` follows `resolveTrainedAt` (DT-02). One case per branch is enough here.
- [x] **ATT-08** [I] P1. ⚠ Suspect: future-dated attendance and exact duplicates (same trainee, same `trainedAt`) are accepted. Assert each duplicate consumes a credit.
- [x] **ATT-09** [I] P1. Concurrency invariant: two parallel `create` calls against a 1-credit PUNCH sub → exactly one PAID and one UNPAID, and `remainingCredits` never < 0. This exercises the lock + revert branch. Use real parallel transactions and repeat a few times. Mark flaky-prone. ⚠ **Found while writing it:** about half the time the loser fails with a Postgres deadlock (500) instead of being stored UNPAID. The invariants hold either way; see TEST_NOTES.

### Batch
- [x] **ATT-10** [I] P0. Duplicate `traineeIds` are de-duplicated. Assert `count` = unique trainees, `results` has one entry per trainee with its own payment resolution, and the response is `{ trainerId, trainedAt: ISO, count, results }`.
- [x] **ATT-11** [I] P0. Any missing/inactive trainee → 400 with body `message: 'Some trainees are missing or inactive'` and `invalidTraineeIds: [...]`. Assert **nothing** is created for any trainee.
- [x] **ATT-12** [I] P1. Validation order: trainer, then trainees, then location. Assert all three happen before any insert.
- [x] **ATT-13** [E] P1. DTO differences:
  - Assert `traineeIds` `[]` → 400, more than 200 → 400, and non-v4 UUIDs → 400 (`IsUUID('4')`).
  - Batch `trainedAt` is only `IsString`: garbage → 400 `Invalid trainedAt` (service message).
  - Single create uses `IsDateString`: garbage → 400 from the DTO, with a different message.

### Batch preview
`previewBatch` (`POST /attendance/batch/preview`): what the batch would do, without saving. The rules live in the pure `attendance-preview.ts` (`attendance-preview.spec.ts`: levels and their limits, sums over several subscriptions, the resolver's order and TIME bounds, Sofia days, row order).
- [x] **ATT-40** [I] P0. Response `{ trainerId, locationId, trainedAt, count, trainees }` with de-duplicated ids. Assert each row: UNPAID with `subscription null`; PUNCH with `remainingCreditsAfter`; TIME with `endsAt` and `daysLeft`; rows ordered UNPAID, LAST, LOW, OK.
- [x] **ATT-41** [I] P0. Saves nothing: no attendance rows, credits and statuses unchanged, also when called twice.
- [x] **ATT-42** [I] P0. Agrees with `createBatch` for the same body: same payment status and subscription per trainee (two cards, exhausted card, ended period, card + period, period not started yet), and the credits really left equal `remainingCreditsAfter`.
- [x] **ATT-43** [I] P1. Fails like the batch: trainer, then trainees (`invalidTraineeIds`), then location.
- [x] **ATT-44** [I] P1. `trainedDate` + `trainedTime` are gym-local and decide TIME cover (23:30 before the start is UNPAID, 00:30 after it is PAID).
- [x] [E] TRAINEE → 403 (role matrix).

### Delete
- [x] **ATT-20** [I] P0. PAID + PUNCH: assert `remainingCredits + 1`, capped at `initialCredits`, and EXHAUSTED → ACTIVE.
- [x] **ATT-21** [I] P1. Status is set to ACTIVE whenever restored credits > 0, even from EXPIRED/CANCELLED (direct insert). Low impact today because nothing sets those statuses.
- [x] **ATT-22** [I] P0. Deleting TIME-linked or UNPAID attendance leaves subscriptions untouched.
- [x] **ATT-23** [I] P1. The restored credit pays the trainee's oldest UNPAID attendance (fixed; was ⚠ not applied, see `TEST_NOTES.md` § Fixed).
- [x] **ATT-24** [I] P0. ⚠ Suspect: deleting attendance that's in a settlement cascades its allocation row, but the settlement **lines are not updated**, even for FINAL settlements. Lines and allocations then disagree.
- [x] **ATT-25** [I] P1. Unknown id → 404 `Attendance not found`.

### Lists + access
- [x] **ATT-30** [I] P1. `listForTraineeByPaymentStatus`:
  - Assert ordering `trainedAt DESC, createdAt DESC`.
  - Assert relations `trainer`, `location`, `subscription`, `gymSubscription` are loaded.
  - Assert `/paid` and `/unpaid` filter and the base route returns both.
- [x] **ATT-31** [E] P0. TRAINEE on `/attendance/trainees/:ownId` (and `/paid`, `/unpaid`) → 200. Another trainee's id → 403 `TRAINEE can only access trainings for their own trainee profile`.
- [x] **ATT-32** [E] P0. TRAINEE → 403 on create, batch, delete, dates, sessions and both reports.

---

## 4. Cash register: P0
- [x] **Module done** (service layer: `cash-register.service.int-spec.ts`; HTTP: `test/e2e/cash-register.e2e-spec.ts`, CR-10, CR-11, CR-13)
- [x] **Service layer done** (`cash-register.service.int-spec.ts`).

Code: `cash-register/cash-register.service.ts`, controller. Balance lives in `cash_register_kv` (`cash_register_balance_cents`). Each change appends a transaction with `balanceAfterCents`.

- [x] **CR-01** [I] P0. Manual IN: assert `amountCents +X`, `MANUAL_IN`, `sourceType MANUAL`, `sourceId null`, `notes` stored (or null), and `balanceAfterCents`.
- [x] **CR-02** [I] P0. Manual OUT:
  - Assert the stored amount is **negative** and the type is `MANUAL_OUT`.
  - Overdraw → 400 `Cash register balance cannot be negative`. Assert no tx row and an unchanged balance.
- [x] **CR-03** [I] P0. OUT that brings the balance to exactly 0 is allowed.
- [x] **CR-04** [I] P1. Empty state: `getCurrentState()` → `{ balanceCents: 0, total: 0, limit: 50, offset: 0, transactions: [] }`. Assert the first tx creates the kv row starting from 0.
- [x] **CR-05** [I] P0. Running balance: after a mixed sequence, assert each `balanceAfterCents` equals the cumulative sum, and `balanceCents` equals the last `balanceAfterCents` and Σ amounts.
- [x] **CR-06** [I] P0. Idempotency per `(sourceType, sourceId)`: assert calling `registerSubscriptionPayment` twice with the same id returns the existing tx, with no new row and no balance change.
- [x] **CR-07** [I] P0. Zero-amount automatic tx (`registerSubscriptionPayment` / `registerSettlementFinalization` with 0): assert it returns `null`, adds no row and leaves the balance unchanged. Replaces the current spy-based spec (INF-09).
- [x] **CR-08** [I] P1. `getCurrentState` ordering and enrichment:
  - Assert ordering by `createdAt DESC`.
  - Assert `SUBSCRIPTION_IN` → `sourceDetails { boughtBy { traineeId, name, nickname }, purchasedAt, subscriptionType, planTitle }`.
  - Assert `SETTLEMENT_OUT` → `{ periodStart, periodEnd }`.
  - Assert MANUAL or a deleted source → `null`.
- [x] **CR-09** [I] P2. Concurrency: parallel manual OUTs that together exceed the balance. Assert the final balance ≥ 0 and equals Σ committed tx amounts. Flaky-prone, optional.
- [x] **CR-10** [E] P0. ADMIN only: TRAINER/TRAINEE → 403 on both routes.
- [x] **CR-11** [E] P1. DTO: `direction` not `IN|OUT` → 400; `amountCents` 0, negative or non-integer → 400; `notes: ''` → 400.
- [x] **CR-12** [I] P1. Paged transactions (Nov 2026):
  - No query: the newest 50, with `total` counting every transaction, `limit` 50 and `offset` 0; `offset`/`limit` give the next page, and a page past the end is empty. `balanceCents` is the register's on every page.
  - Rows of one database transaction (same `createdAt`) come by `id` descending, so walking the pages gives every row once, in the unpaged order.
  - A later page's rows get their `sourceDetails`.
- [x] **CR-13** [E] P1. Paging query over HTTP: `?offset=1&limit=1` pages; `limit` 0 or over 500, a negative `offset`, a non-integer or non-numeric value and an unknown parameter → 400; `limit=500` is accepted.

---

## 5. Auth + access control: P0
- [x] **Module done** (service layer + AUTH-10 as below; HTTP: `test/e2e/auth.e2e-spec.ts` AUTH-01–09, `test/e2e/role-matrix.e2e-spec.ts` AUTH-11)
- [x] **Service layer done** (`auth/auth.service.int-spec.ts`: `validateUser`/`login` parts of AUTH-01–05 and AUTH-07; `auth/guards/roles.guard.spec.ts`: AUTH-10).

Code: `auth/*`, `accounts/dto/login.dto.ts`, every controller's `@Roles`.

- [x] **AUTH-01** [E] P0. Login success → `{ accessToken, account }`. Assert `account` has exactly these keys: `id, email, role, status, hasUpdatedInitialPassword, trainerProfileId, traineeProfileId, createdAt, updatedAt` (no `passwordHash`).
- [x] **AUTH-02** [E] P0. JWT claims (cross-repo contract with the frontend):
  - Assert exactly `sub, email, role, trainerProfileId, traineeProfileId, setupRequired, iat, exp` (`setupRequired` since the first-login setup, ACC-26).
  - Assert profile ids are `null` when absent.
  - Assert `exp − iat` = `JWT_EXPIRES_IN` (7d default).
- [x] **AUTH-03** [E] P0. Wrong password and unknown email both → 401 `Invalid credentials` (same message).
- [x] **AUTH-04** [E] P0. DISABLED account → 401 `{ error: 'ACCOUNT_DISABLED' }`. ⚠ Suspect: status is checked **before** the password, so a wrong password on a disabled account reveals that it exists and is disabled.
- [x] **AUTH-05** [E] P2. Account with `passwordHash null` (direct insert) → 401 `Account has no password set`.
- [x] **AUTH-06** [E] P1. Guards run before pipes:
  - Missing `email` or `password` → 401 (passport-local), not 400.
  - Valid credentials + an unknown body field → 400.
  - ⚠ Suspect: valid credentials with a password shorter than 3 characters → 400 (LoginDto `MinLength(3)` runs after auth succeeds).
- [x] **AUTH-07** [E] P2. Email lookup ignores case and surrounding spaces (self-registered emails are stored lowercased); an exact match wins when two emails differ only in case, and with no exact match and several case-insensitive ones nobody logs in. (Was exact and case-sensitive until self-registration.)
- [x] **AUTH-08** [E] P0. `GET /auth/me` returns the JWT payload as-is (incl. `iat`, `exp`). No token, a bad signature, or an expired token (sign with a past `exp`) → 401.
- [x] **AUTH-09** [E] P0. A token stops working at once when its account is deactivated (401 `ACCOUNT_DISABLED`, on every route incl. `@AllowDuringSetup()` ones and for every role, admins too), works again once the account is activated, and not when the account is deleted (401 `ACCOUNT_CHANGED`, ACC-31).
- [x] **AUTH-10** [U] P0. `RolesGuard.canActivate` with a real `Reflector` and a fake `ExecutionContext`:
  - No metadata → true.
  - Handler roles override class roles (`getAllAndOverride`).
  - Role not listed → false.
  - No `req.user` → falsy.
- [x] **AUTH-11** [E] P0. **Role matrix.** One table-driven test over every route in Appendix A × {anonymous, ADMIN, TRAINER, TRAINEE}:
  - Anonymous → 401.
  - Disallowed role → 403 (`Forbidden resource` for guard denials, the handler message for in-handler denials).
  - Allowed role → anything but 401/403.
  - This is the single highest-value test against permission regressions. Keep it data-driven so adding a route forces adding a row.
  - Done: one row per route in `MATRIX`; a first test compares the rows with the routes Express actually registered, so a new route without a row fails. Allowed calls use a random UUID and minimal bodies, so they don't mutate data; rows whose handler check runs after the pipes (`change-password`) send a valid body.
- [x] **AUTH-12** [U+I+E] P0. **Sign in with Google** (a feature, tested as it was built): a shortcut into the existing account with the Google account's email, never a new one.
  - `auth/google/google-sign-in.spec.ts` (pure): only a verified email of a Gmail address (`gmail.com`, `googlemail.com`, any case) or a Google Workspace account (non-blank `hd`) is accepted.
  - `auth/google/google-id-token.verifier.spec.ts`: a token signed by Google's keys for `GOOGLE_CLIENT_ID` passes (either issuer spelling); another audience or issuer, an expired one, another key's signature, a payload changed after signing and a non-JWT → 401 `GOOGLE_TOKEN_INVALID`; no (or blank) `GOOGLE_CLIENT_ID` → 503 and a null client id; the keys unreachable → 503. Google is faked at its boundary (`test/int/google-id-token.ts`: a local key pair as `GOOGLE_SIGNING_KEYS`); the checks are google-auth-library's.
  - `auth/google-sign-in.int-spec.ts`: the same account and token claims as a password login; the email matched whatever its case; nothing stored (the account row unchanged, the password still works); a Workspace trainer and an admin sign in; `setupRequired` kept for an admin-created account; an address no account has (Gmail's dots not ignored) → 401 `GOOGLE_NO_ACCOUNT` and no account created; a non-Gmail personal account (even one an account has) and an unverified email → 401 `GOOGLE_EMAIL_NOT_ACCEPTED`; not connected → 403 `NOT_LINKED_MESSAGE`; disabled → 401; a token not signed by Google → 401 before any lookup.
  - `test/e2e/google-sign-in.e2e-spec.ts`: `GET /auth/google/config` gives the client id or null (then sign-in → 503); `POST /auth/google` → 201 like a login with a token `/auth/me` accepts; the 401s' `{ statusCode, message, error }`; 400 without a credential, with one over 4096 characters or with unknown fields. Both routes are PUBLIC rows of AUTH-11.
  - Deliberate breaks, each caught: the audience and issuer not checked; the Gmail/Workspace rule skipped; the "connected to a profile" check dropped.

---

## 6. Accounts: P0
- [x] **Module done** (service layer: `accounts.service.int-spec.ts`; HTTP: `test/e2e/accounts.e2e-spec.ts`, ACC-05, ACC-13–17)
- [x] **Service layer done** (`accounts/accounts.service.int-spec.ts`).

Code: `accounts/accounts.service.ts`, `accounts.controller.ts`.

### Provision (`POST /accounts/:profileType/:profileId`)
- [x] **ACC-01** [I] P0. Trainer:
  - Assert an account with role TRAINER, `status` from the DTO, a password that verifies with `bcrypt.compare`, `hasUpdatedInitialPassword false`, and `trainerProfileId` set.
  - Assert **and** `trainer.accountId` = the new account id (both sides linked).
- [x] **ACC-02** [I] P0. Trainee: same as ACC-01 with `traineeProfileId`.
- [x] **ACC-03** [I] P0. Validation order:
  1. `password ≠ confirmPassword` → 400 `Passwords do not match`.
  2. `trainer` + role ≠ TRAINER → 400 `Trainer profile must be provisioned with TRAINER role`. Same for trainee.
  3. Unknown profileType + role ADMIN → 403 `This endpoint cannot create ADMIN accounts`. (So with `trainer` + ADMIN you get the 400 from step 2, never the 403.)
  4. Unknown profileType + TRAINER/TRAINEE → (email check, then) 400 `Invalid profile type`.
- [x] **ACC-04** [I] P0. Failures, each leaving no account row and the profile's `accountId` unchanged:
  - Email already used (by any account, incl. a DISABLED one) → 400 `Email is already used by another account`.
  - Profile missing or inactive → 404 `Trainer|Trainee profile not found or inactive`.
  - Profile already linked → 400 `Trainer|Trainee already has an account`.
  - ⚠ Suspect (found while writing it): a profile unlinked on the profile side only (`PATCH /trainers/:id { accountId: null }`, TRP-01) still has an account pointing at it, so provisioning hits the unique index and returns 400 `Cannot create account (email may already exist)`, which blames the email.
- [x] **ACC-05** [E] P1. Provisioned with `status: DISABLED` → login 401.

### Update / delete
- [x] **ACC-06** [I] P0. `update`:
  - Email change checks uniqueness; keeping your own email is OK.
  - `password` requires a matching `confirmPassword` (missing or different → 400 `Passwords do not match`) and sets `hasUpdatedInitialPassword = true`.
  - `status` change works.
  - Empty body → unchanged.
  - Unknown id → 404.
- [x] **ACC-07** [I] P0. `deactivate` (`DELETE /accounts/:id`) only blocks sign-in:
  - Status DISABLED; the account, its email and both sides of the connection stay; the right password → 401.
  - Activating it (`PATCH { status: 'ACTIVE' }`) undoes it. Unknown id → 404.

### Passwords
- [x] **ACC-08** [I] P0. Self change (`requester.id === target`):
  - `newPassword ≠ confirmPassword` → 400, checked **first**.
  - Then `currentPassword` missing → 400 `Current password is required`; wrong → 400 `Current password is invalid`; null hash → 400 `Account has no password set`.
- [x] **ACC-09** [I] P0. First change (`hasUpdatedInitialPassword false`) requires a non-blank `phone`: missing, `''` or `'   '` → 400 `Phone is required when changing password for the first time`. Afterwards `phone` is optional.
- [x] **ACC-10** [I] P0. Effects:
  - Assert the response is `{ accountId, hasUpdatedInitialPassword: true }`.
  - Assert the new password logs in and the old one doesn't.
  - Assert the trainee profile `phone` is updated (trimmed) only when the account has a `traineeProfileId` and `phone` was sent; `phone: null` (after the first change) clears it; a trainer account's phone is ignored.
  - ⚠ Suspect (found while writing it): trainer and ADMIN accounts (incl. the seeded admin) must still send a phone on their first change, and it is thrown away.
  - ⚠ Suspect (minor, found while writing it): after the first change, `phone: '   '` is stored as `''`, not null.
- [x] **ACC-11** [I] P0. Change by someone else (admin/trainer reset):
  - Assert no `currentPassword` is needed.
  - ⚠ Suspect: `phone` is still required when the target hasn't changed their initial password.
  - ⚠ Suspect: it sets `hasUpdatedInitialPassword = true`, so the user is never prompted to replace an admin-chosen password.
- [x] **ACC-12** [I] P1. `hasUpdatedInitialPassword(id)` → `{ accountId, hasUpdatedInitialPassword }`. Unknown id → 404.

### HTTP
- [x] **ACC-13** [E] P1. `GET /accounts/:id` returns the sanitized account. ⚠ Suspect: an unknown id → **200 with an empty body** (`null`), where other modules return 404.
- [x] **ACC-14** [E] P0. TRAINEE may call `password-status` and `change-password` **only** for their own account id, and only once the first-login setup is done (ACC-26; before it, 403 `ACCOUNT_SETUP_REQUIRED`); others → 403 `TRAINEE can only access their own account password endpoints`. TRAINEE → 403 on PATCH, DELETE, GET and provision.
- [x] **ACC-15** [E] P0. ⚠ Suspect (security): TRAINER can PATCH (email/password/status) and DELETE **any** account, incl. ADMIN accounts. TRAINER can reset an ADMIN's password via `change-password` without the current password, then log in as ADMIN. TRAINER can provision accounts. Write the escalation as one scenario test and flag it prominently in TEST_NOTES.
- [x] **ACC-16** [E] P1. Route resolution: `POST /accounts/:id/change-password` is declared first, so it wins over `POST /accounts/:profileType/:profileId` for two-segment paths ending in `change-password`. The routes used in `tests.md` (`/accounts/provision/trainer/:id`, `PATCH /accounts/:id/status`) **don't exist** (404). `tests.md` is stale; don't use it as a spec.
- [x] **ACC-17** [E] P2. DTO rules that encode business rules: password `MinLength(8)` on provision/update/change, `IsEmail` on provision/update, enum checks on role/status.

### Self-registration and connecting accounts (new feature, tests written with it)
- [x] **ACC-20** [I+E] P0. `POST /auth/register` (public): stores the account (TRAINEE role, no profile, email trimmed and lowercased, `hasUpdatedInitialPassword: true`), the `registration` as entered and `consentAt`; answers the sanitized account, no token. 400 without `acceptTerms: true`, for passwords that differ, a bad phone, an inactive/unknown gym or gym subscription; 409 for an email taken in any case.
- [x] **ACC-21** [I+E] P0. Login: a non-admin account without an account-side profile link → 403 `NOT_LINKED_MESSAGE`, only after the right password (a wrong one stays 401).
- [x] **ACC-22** [I+E] P0. `GET /accounts?link&search` (ADMIN): `unlinked` (default; no admins), `linked`, `all`; newest first; search over email, registered name and phone, profile name; registration gyms resolved by name. `GET /accounts/:id/details`.
- [x] **ACC-23** [I+E] P0. `POST /accounts/:id/link` (ADMIN): to a new or an existing active trainee/trainer without an account; the profile stores the sent fields (left out = kept), the account takes the role and the link, and can log in with the profile claim. 400 admin account, inactive profile, gym subscription for a trainer; 404 unknown account/profile; 409 already connected account or profile.
- [x] **ACC-24** [I+E] P1. `DELETE /accounts/:id/permanent` (ADMIN): removes an unconnected account; 409 for a connected one (either side) or an admin.
- [x] **ACC-25** [I+E] P0. `GET/PATCH /my-profile` (TRAINEE, TRAINER): own details from the database (never the nickname, never the name or email to change); phone can't be cleared; trainers have no gym subscription.
- [x] **ACC-26** [U+E] P0. First-login setup (`/account-setup`, `test/e2e/account-setup.e2e-spec.ts`; the rule in `accounts/account-setup.spec.ts`). A TRAINEE/TRAINER account that still has the admin's password, or never consented, gets `setupRequired: true` in its login token and 403 `{ error: 'ACCOUNT_SETUP_REQUIRED' }` on every guarded route except `GET /auth/me` and `/account-setup` (read from the DB, so a token issued earlier gets through only once the setup is done). `GET` prefills the admin's data (never the nickname); `POST` (the register fields) requires a new password different from the admin's while it is in place and refuses one afterwards, 400 without consent or phone, 409 for a taken email (any case) or when already set up; it answers `{ accessToken, account }` with `setupRequired: false`. Self-registered accounts never need it. The e2e helper `provisionAndLogin` marks accounts as set up unless `{ setUp: false }`.

### Correcting a wrong connection (new feature, tests written with it; `src/accounts/account-correction.int-spec.ts`, `test/e2e/account-correction.e2e-spec.ts`)
- [x] **ACC-27** [I+E] P0. Connecting (`link`, and `provisionForProfile`) keeps `linkedAt` and the profile's details as they were (`profileBeforeLink`; null details when the connection created the profile; deactivating clears both). `GET /accounts/:id/correction` (ADMIN): the current details, those before (null when not known, as for older connections) and what the person did since (results, upcoming bookings, photo, claimed badges). 404 unknown, 409 not connected.
- [x] **ACC-28** [I+E] P0. `POST /accounts/:id/relink` (ADMIN): the wrong profile gets `previous` (a gym or card it had may be inactive now; left out, it stays), the account goes to another existing or new profile with its role; the results (with their posts), bookings and photo since the connection move, older ones don't; claimed badges wait again and leave the feed; the account's notifications about the profile go. To a trainer: upcoming bookings are removed. Corrected again, what moved moves on. 400/409 refusals change nothing.
- [x] **ACC-29** [I+E] P0. `POST /accounts/:id/unlink` (ADMIN): the account waits again (TRAINEE, no profile, listed as not connected, login 403); the photo and upcoming bookings since the connection are removed, results stay without their posts; an older photo stays.
- [x] **ACC-30** [I] P1. Two accounts on each other's profiles are swapped with a disconnect, a relink and a link.
- [x] **ACC-31** [E] P0. `JwtAuthGuard`: a trainee's or trainer's token whose role or profile is no longer the account's, or whose account is deleted (disconnected, then deleted for good) → 401 `{ error: 'ACCOUNT_CHANGED' }` on every guarded route (except `@AllowDuringSetup()` ones), so the previous profile's data closes at once.
- [x] **ACC-32** [I] P0. Deleting a trainee or trainer blocks their account and keeps it connected; restoring them lets it sign in again, but not an account staff had deactivated themselves. Admins' accounts are never blocked. Repeating either changes nothing. While the profile is deleted the account can't be activated (409); connecting it to another profile makes it work again.
- [x] **ACC-33** [I] P0. Deleting a trainee cancels their bookings of trainings that haven't started (today's later ones included), keeps past ones and everyone else's; restoring doesn't bring them back.
- [x] **ACC-34** [I] P0. A trainer who leads an upcoming training (drafts and today's included) or is in a weekly template can't be deleted (409), each alone being enough; `GET /trainers/:id/assignments` lists both, today's trainings as not `editable`. Past trainings don't matter.

---

## 7. Date/time utilities: P1 (do these first: no DB)
- [x] **Module done** (DT-01–06; DT-06 runs in its own `npm run test:tz-sofia` job, see DT-06). Specs next to each util: `attendance-timezone.util.spec.ts`, `attendance-time.util.spec.ts`, `attendance-range.util.spec.ts`, `attendance-datetime-range.util.spec.ts`, `settlements/settlement-allocation.util.spec.ts`.

Code: `attendance/attendance-timezone.util.ts`, `attendance-time.util.ts` (+ existing spec), `attendance-range.util.ts`, `attendance-datetime-range.util.ts`, `settlements/settlement-allocation.util.ts`. All [U]; run under `TZ=UTC`.

- [x] **DT-01** P0. `fromGymLocalToUtc`:
  - Winter (+02:00) and summer (+03:00); ms preserved; explicit `timeZone` argument.
  - DST spring-forward gap (2025-03-30 03:30 Sofia doesn't exist) and fall-back overlap (2025-10-26 03:30 happens twice): pin whatever instant it returns today.
  - ✅ Fixed (found by CI, fixed in #38): on Node 20 (production), `hour12: false` resolved to hour cycle `h24`, so every 00:xx gym-local time converted exactly one day early (also through `resolveTrainedAt`). The formatter now uses `hourCycle: 'h23'`. Regression tests cover 00:xx times in winter, in summer, on DST days and in other zones, and pass on Node 20, 22 and 24. Rows stored before the fix are not corrected (see TEST_NOTES § Fixed).
- [x] **DT-02** P0. `resolveTrainedAt` (extend the existing spec):
  - Explicit `Z`/`±hh:mm` kept as-is; `T08:10` without seconds → Sofia.
  - `trainedDate` only → 12:00 Sofia; `trainedDate + trainedTime` → Sofia.
  - `trainedTime` `24:00` or `12:60` → 400 `Invalid trainedTime`.
  - `trainedDate` with a zero part → 400 `Invalid trainedDate`; garbage `trainedAt` → 400 `Invalid trainedAt`.
  - Nothing given → frozen now. `trainedAt` wins over `trainedDate`. `trainedTime` without `trainedDate` is ignored (→ now).
  - ⚠ Suspect: date-only `trainedAt: '2025-01-15'` (passes `IsDateString`) → UTC midnight, not Sofia.
  - ⚠ Suspect: `trainedDate: '2025-02-30'` rolls over to 2025-03-02.
  - ⚠ Suspect (found while writing it): `trainedAt: '2025-01-15 08:10'` (space, no `T`) skips the Sofia branch and is parsed in **server-local** time; `trainedAt: '2025-01-15T25:00'` rolls over to the next day. Both pass the batch DTO (`IsString`).
  - Not a rule: `hasExplicitTimeZone` never changes the result (the zoneless regex is anchored, so strings with a zone never match it). Sabotaging it is an equivalent mutant.
- [x] **DT-03** P0. `getLocalDateInterval(from, to)`:
  - Returns `[from 00:00, to+1 00:00)` in process TZ; `from == to` OK; `from > to` → 400 `from must be <= to`; non-numeric → 400 `Invalid date`.
  - ⚠ Suspect: month 13 or day 32 roll over silently.
- [x] **DT-04** P0. `getLocalDateTimeInterval`:
  - Default times `00:00`/`23:59` → `to` = end day 23:59:59.999 + 1 ms = next day 00:00.
  - Custom times work; `24:00` → 400 `Invalid time`.
  - Start after end → 400 `start date/time must be before end date/time`; same minute → OK.
- [x] **DT-05** P0. `splitCents`: Σ parts == total; the extra cents go to the first parts (`10000/3 → [3334, 3333, 3333]`); `2/3 → [1, 1, 0]`; total 0 → zeros; `parts <= 0` → `[]`.
- [x] **DT-06** P2. Optional: run DT-03/DT-04 and the session grouping cases under `TZ=Europe/Sofia` in a second Jest project to document how behavior changes with server TZ (see Q1).
  - Done as a separate run, not a Jest project: a setup file can't switch the zone (Jest gives the sandbox a copy of `process.env`). `npm run test:tz-sofia` = `TZ=Europe/Sofia jest --config test/jest-tz-sofia.json`, files `*.sofia-spec.ts` / `*.sofia-int-spec.ts` (neither suffix matches the unit or int configs), guard `test/tz-sofia-guard.ts`. Needs the `TEST_DB_*` Postgres.
  - Covers DT-03 and DT-04 (winter, summer, DST gap/overlap, 23 h / 25 h days), ATR-01 dates, ATR-10 sessions (winter and summer), SET-02 periods and the cron run time (CRON-02). Under Sofia, SET-02, ATR-01 and ATR-10 line up with gym-local time. The cron still runs at 02:00 UTC (04:00/05:00 Sofia).
  - ⚠ **Not in CI yet.** Adding a `npm run test:tz-sofia` step to the `test` job in `docker-ghcr.yml` needs the owner's approval. Until then, run it by hand.

---

## 8. Attendance read path: P1
- [x] **Module done** (service layer: `attendance-read.service.int-spec.ts`; HTTP: `test/e2e/attendance-read.e2e-spec.ts`, ATR-03, ATR-22)
- [x] **Service layer done** (`attendance/attendance-read.service.int-spec.ts`).

### `GET /attendance/dates`
- [x] **ATR-01** [I] P1. ⚠ Suspect: rows are **grouped by Sofia date** (SQL `AT TIME ZONE`) but **filtered by a server-TZ range**. Under UTC:
  - 2026-01-01 01:30 Sofia (= 2025-12-31 23:30Z) appears in a `to=2025-12-31` query under date `2026-01-01`, a date outside the requested range.
  - 2025-12-01 01:00 Sofia is missing from a `from=2025-12-01` query.
- [x] **ATR-02** [I] P1.
  - Assert per day: `count`, `unpaidCount`, `paidCount = count − unpaidCount`, `hasUnpaid`.
  - Assert days are ordered ASC and empty days omitted.
  - Assert the `trainerId` and `traineeId` filters, and that `from/to` are echoed.
- [x] **ATR-03** [E] P2. Missing `from`/`to` or a bad UUID → 400.

### `GET /attendance/sessions`
- [x] **ATR-10** [I] P1. Grouping key:
  - Inside a training-time slot: `${day}|slot:${trainingTimeId}|${trainerId}|${locationId}`, using the slot's start/end.
  - Outside any slot: `${day}|custom:HH:mm|...` with `end = start + 60 min`.
  - Slot match is `[start, end)`.
  - ⚠ Suspect: `day`, hours and slot matching use **server-local** time (`getHours()`), while training times are entered as gym-local. Under UTC a 18:30 Sofia attendance does not fall into an 18:00–19:00 slot.
- [x] **ATR-11** [I] P1.
  - Assert a different trainer or location at the same time → separate sessions.
  - Assert overlapping training times → the first by `startTime ASC` wins.
  - Assert `totals { count, paid, unpaid }`.
  - Assert de-duplicated `entities { trainees, trainers, locations, gymSubscriptions }`.
  - Assert the echoed `filters` default to `'00:00'`, `'23:59'`, `trainerId: null`.
  - ⚠ Suspect (found while writing ATR-11): `startTime`/`endTime` bound **one continuous range** from `startDate startTime` to `endDate endTime`, not a time-of-day window applied to every day. `08:00`–`09:00` over two days includes 23:00 on the first day.
- [x] **ATR-12** [I] P1. Price info per attendance:
  - UNPAID → `{ priceCents: 0, calculation: 'UNPAID', subscriptionType: null, isFinal: true }`.
  - PUNCH → `splitCents(paidCents, initialCredits)[global index]`, `PUNCH_CREDIT`, `isFinal: true`.
  - TIME → `splitCents(paidCents, current number of PAID attendances)`, `TIME_PRORATA`, `isFinal = endsAt <= now`. The value changes as attendance is added until the sub ends.
  - PUNCH beyond credits (direct insert) → `{ 0, 'UNALLOCATED', 'PUNCH', false }`.
- [x] **ATR-13** [I] P1. Cross-check: for an ended TIME sub and a PUNCH sub, assert the session `priceCents` equals the settlement allocation `valueCents` for the same attendance. This guards the two copies of the allocation math against drift.

### Reports
- [x] **ATR-20** [I] P1. `reports/inactive-trainees?skipDays=N`:
  - Includes trainees with no attendance (`lastTrainingDate null`) or with last attendance **strictly before** `now − N×24h` (exactly at the threshold → excluded).
  - Sorted by last training DESC, never-trained last.
  - `activeSubscription` = the most recent (`startsAt DESC`) currently active sub, else null. Active = PUNCH ACTIVE with credits > 0, or TIME ACTIVE with `endsAt > now`.
  - Shape: `{ planName, type, startDate, endDate, remainingTrainings (PUNCH else null), remainingDays = max(0, ceil((endsAt − now)/day)) (TIME else null) }`.
  - Items have no trainee `id`; characterize the exact keys.
  - Deleted trainees are left out.
  - ⚠ Suspect: a TIME sub that **hasn't started** counts as active.
- [x] **ATR-21** [I] P1. `reports/without-active-subscription`:
  - Lists trainees with no currently active sub (same definition), same sort.
  - ⚠ Suspect: `lastActiveSubscription` is actually the latest sub by `startsAt` **regardless of status**.
  - Deleted trainees are left out.
- [x] **ATR-22** [E] P2. `skipDays` missing, negative or non-integer → 400; `'3'` is coerced.

---

## 9. Plans: P1
- [x] **Module done** (service layer: `plans.service.int-spec.ts`; HTTP: `test/e2e/plans.e2e-spec.ts`, PLN-03, PLN-07, PLN-08. Also pinned: `?active=1`, `TRUE` and an empty value are treated as `false` too)
- [x] **Service layer done** (`plans/plans.service.int-spec.ts`).

- [x] **PLN-01** [I] P0. Create PUNCH: assert `credits` stored, `durationDays` forced to null even if sent, `title` trimmed, `isActive` default true.
- [x] **PLN-02** [I] P0. Create TIME: assert `durationDays` stored and `credits` forced to null.
- [x] **PLN-03** [E] P1. Create validation (service messages and the whitespace title are covered at [I]; DTO cases still open):
  - PUNCH with no credits → 400 `Punch plan requires credits` (service). `credits: 0` → 400 from the DTO (`Min(1)`, different message).
  - TIME with no duration → 400 `Time plan requires durationDays`.
  - Negative or float `priceCents` → 400.
  - ⚠ Suspect: `title: '   '` passes `IsNotEmpty` and is stored as `''`.
- [x] **PLN-04** [I] P0. Update:
  - Partial fields work.
  - Switching PUNCH→TIME needs `durationDays` (in the DTO or already stored), else 400; the switch clears `credits`. Same for TIME→PUNCH.
  - `credits: null` on a PUNCH plan → 400.
  - `credits` sent for a TIME plan is silently nulled.
- [x] **PLN-05** [I] P0. Assert changing price/credits/duration doesn't affect existing subscriptions (`paidCents`, credits and `endsAt` are fixed at purchase).
- [x] **PLN-06** [I] P0. DELETE = deactivate (`isActive false`, row kept). Assert an inactive plan can't be bought (SUB-05) and existing subs keep working.
- [x] **PLN-07** [I] P1. (Service filter + ordering done; the `?active=yes` suspect is controller parsing, left for [E].) List: `?active=true` → only active; `?active=false` → only inactive; no param → all; ordered `createdAt DESC`. ⚠ Suspect: any other value (`?active=yes`) is treated as `false`.
- [x] **PLN-08** [E] P1. (404 covered at [I]; roles still open.) Unknown id → 404 `Plan not found`. TRAINEE can list and get (incl. inactive plans) but gets 403 on create/update/delete.
- [x] **PLN-09** [I+E] P0. TIME plans by calendar months: `durationMonths` (int ≥ 1) is stored with `durationDays` null; exactly one of the two (neither or both → 400); sending one alone on update switches the plan to it; PUNCH and TIME → PUNCH clear both; switching a plan leaves sold passes' `endsAt` as it was.

---

## 10. Trainee profiles: P1
- [x] **Module done** (service layer: `trainee-profiles.service.int-spec.ts`; HTTP: `test/e2e/trainee-profiles.e2e-spec.ts`, TRN-01, 04, 06, 09, 10)
- [x] **Service layer done** (`trainee-profiles/trainee-profiles.service.int-spec.ts`).

- [x] **TRN-01** [E] P0. (Service side covered at [I]: any non-blank search rejects with a non-HTTP error; HTTP status still open.) ⚠ Suspect (bug): `GET /trainees?search=<non-blank>` → **500**. The `where` uses `firstName`/`lastName`, which don't exist on the entity (TypeORM 0.3 throws `EntityPropertyNotFoundError`), so search by name, nickname or phone doesn't work at all. Assert only the status code. Whitespace-only search is ignored and returns the normal list.
- [x] **TRN-02** [I] P1. List: `active` filter (same `'true'` parsing as plans); ordered `name ASC, nickname ASC`.
- [x] **TRN-03** [I] P0. Create:
  - `name`, `nickname` and `phone` are trimmed.
  - `accountId` already used by another trainee → 400 `This account is already linked to another trainee`.
  - Inactive/missing `gymSubscriptionId` → 400 `Gym subscription not found or inactive`.
  - ⚠ Suspect: `accountId` isn't checked to exist or to be a TRAINEE account (a TRAINER account id is accepted), and it isn't linked back on the account, so that account's JWT has `traineeProfileId: null`. Assert the account row stays unlinked. An unknown `accountId` is caught only by the DB foreign key (non-HTTP error → 500).
- [x] **TRN-04** [E] P0. ⚠ Suspect: PATCH **requires `name`** (`UpdateTraineeDto.name` has no `@IsOptional`). Assert `PATCH { isActive: false }` → 400; with `name` it is 200 and the trainee isn't deleted.
- [x] **TRN-05** [I] P1. Update:
  - `nickname`/`phone: null` clear the field.
  - `gymSubscriptionId: null` clears it; otherwise it must be active.
  - `accountId: null` unlinks (profile side only).
  - An `accountId` conflict → 400; re-sending your own `accountId` is OK.
- [x] **TRN-06** [I+E] P0. DELETE is a soft delete (ADMIN only): no new attendance or subscriptions (400), the open session and new logins end (401 `ACCOUNT_DISABLED`), and `POST /:id/restore` undoes it. Only these two change `isActive`: on create and update it is accepted and ignored (TRN-04, TRP-01). See ACC-32, ACC-33.
- [x] **TRN-07** [I] P1. `overview`:
  - Returns `trainee`.
  - `subscriptions.active`: ACTIVE PUNCH with credits, or ACTIVE TIME with `endsAt > now`, ordered `startsAt ASC`.
  - `subscriptions.recent`: at most 10, `startsAt DESC`.
  - `attendance.recent`: at most 20, with `trainer { id, name, nickname }` and `subscription { id, type } | null`.
  - Unknown id → 404.
- [x] **TRN-08** [I] P2. `trainingInsights`:
  - `totalAttendances`.
  - Partners = other trainees with the same trainer + location + **exact** `trainedAt`, ordered count DESC then name ASC, each with `photoUrl` (their profile photo's thumbnail, null without one; TRN-08b).
  - `topTrainers` and `topGyms` with the same ordering.
  - `topWeekdays` (ISO weekday number, English day name, Sofia TZ) and `topTimeSlots` (`HH:00-HH:59`, Sofia).
  - Unknown id → 404.
  - Day names depend on the DB's `lc_time`; assert `weekdayNumber` strictly and the name loosely.
- [x] **TRN-09** [E] P0. `/trainees/me/training-insights` is TRAINEE **only**: ADMIN/TRAINER → 403 because handler roles override class roles. TRAINEE without `traineeProfileId` → 403 `Trainee profile is not linked to account`.
- [x] **TRN-10** [U][E] P1. `/trainees/me/year-in-review?year=` (TRAINEE only, own): the gym-local year's trainings, first training, favourite start time, longest run of weeks with a training, top trainer (with `photoUrl`) and busiest month (`year-in-review.spec.ts`); an empty year; a missing or bad year → 400; ADMIN/TRAINER → 403.
- [x] **TRN-10** [E] P0. TRAINEE → 403 on every other `/trainees` route. TRAINER has full CRUD.

---

## 11. Subscriptions cron: P1
- [x] **Module done** (CRON-01 in `subscriptions.service.int-spec.ts`; CRON-02 and CRON-03 in `subscriptions-cron.service.int-spec.ts`, plus a Sofia-TZ variant under DT-06)

- [x] **CRON-01** [I] P0. `exhaustPastEndTimeSubscriptions()`:
  - TIME + ACTIVE + `endsAt < now` → **EXHAUSTED**.
  - `endsAt == now` → untouched. PUNCH and non-ACTIVE → untouched.
  - Returns the affected count.
  - ⚠ Suspect: the status is EXHAUSTED, not EXPIRED. `EXPIRED` and `CANCELLED` are never set anywhere in the codebase.
- [x] **CRON-02** [I] P2. Scheduling, with all timers faked (exception to INF-04; DB calls happen after advancing time):
  - Next run at 02:00 **UTC** today if now is before it, else tomorrow; exactly 02:00:00.000 → tomorrow.
  - After advancing to the run time, assert an expired TIME sub becomes EXHAUSTED and the next run is scheduled.
  - After `onModuleDestroy`, assert nothing fires.
  - Done: `freezeTimeAndTimeouts` (`test/int/clock.ts`) fakes only `Date` + `setTimeout`/`clearTimeout`, so `pg` keeps working. `test/int/cron-harness.ts` drives the lifecycle hooks and waits for each run. Also pinned: the month/year rollover (Dec 31 → Jan 1), a third consecutive run, and destroy after a run. Every assertion checks whether an expired TIME sub is EXHAUSTED yet.
  - ✅ Fixed (found while writing it): a run whose DB update threw was an unhandled rejection. On Node 20 and 24 (default `--unhandled-rejections=throw`) that crashed the process, and the next run was never scheduled. See CRON-03 and TEST_NOTES § Fixed.
- [x] **CRON-03** [I] P1. A failed run (the job's UPDATE throws) is logged, doesn't reject, and the next run is still scheduled for 02:00 UTC the following day; also when the failure follows a successful run. In `subscriptions-cron.service.int-spec.ts`; the failure is a real DB error (`withSubscriptionsTableOffline` in `test/int/cron-harness.ts` renames the `subscriptions` table during the run), and `runOutcomes()` checks that the failed run really happened.

---

## 12. Trainer profiles: P2
- [x] **Module done** (service layer: `trainer-profiles.service.int-spec.ts`; HTTP: `test/e2e/trainer-profiles.e2e-spec.ts`, TRP-02, TRP-04)
- [x] **Service layer done** (`trainer-profiles/trainer-profiles.service.int-spec.ts`).

- [x] **TRP-01** [I] P1. Create/update:
  - `name`/`nickname` trimmed; `nickname: null` clears it.
  - `accountId` uniqueness → 400 `This account is already linked to another trainer`; `accountId: null` unlinks.
  - ⚠ Suspect: there's no reverse link on the account (same as TRN-03). Also pinned: any account id is accepted (even a TRAINEE account), an unknown id fails on the FK (500), and unlinking leaves the account (and its JWT claim) pointing at the trainer (see ACC-04).
- [x] **TRP-02** [E] P1. ⚠ Suspect: PATCH requires `name` (same as TRN-04).
- [x] **TRP-03** [I] P1. DELETE is a soft delete. Assert attendance with a deleted trainer → 400 and provisioning for one → 404. See ACC-32, ACC-34.
- [x] **TRP-04** [E] P0. There is no class-level `@Roles`, so **any authenticated user, incl. TRAINEE**, can list and get trainers. POST/PATCH/DELETE, `/restore` and `/assignments` are ADMIN only (TRAINER → 403).
- [x] **TRP-05** [I] P2. List `active` filter; ordered `name ASC`; unknown id → 404 `Trainer not found`.

---

## 13. Training times: P2
- [x] **Module done** (service layer: `training-times.service.int-spec.ts`; HTTP: `test/e2e/training-times.e2e-spec.ts`, TT-01)
- [x] **Service layer done** (`training-times/training-times.service.int-spec.ts`).

- [x] **TT-01** [E] P1. Create: `HH:mm` 24h regex; `end <= start` (incl. equal) → 400 `endTime must be after startTime`.
- [x] **TT-02** [I] P1. Partial update is validated against the stored value. Postgres `time` returns `'HH:mm:ss'`; assert updating only `endTime` to before the stored start → 400.
- [x] **TT-03** [I] P2. List ordered `startTime ASC`. Unknown id → 404 `Training time not found`. DELETE is a **hard** delete → `{ deleted: true }`. Overlapping slots are allowed.
- [x] **TT-04** [I] P2. Response format: POST/PATCH return the input string (`'09:00'`), GET returns `'09:00:00'`. Frontend contract; verify first, then pin. Verified: ⚠ PATCH returns the **sent** field as `HH:mm` and the untouched one as `HH:mm:ss` in the same body.

---

## 14. Gym locations and gym subscriptions: P2
- [x] **Module done** (service layer: both `*.service.int-spec.ts`; HTTP: `test/e2e/gym-locations.e2e-spec.ts`, GL-02, GL-03, each case run against both resources)
- [x] **Service layer done** (`gym-locations/gym-locations.service.int-spec.ts`, `gym-subscriptions/gym-subscriptions.service.int-spec.ts`).

- [x] **GL-01** [I] P2. Create: `isActive true`; `address`/`notes` default null. Location `name` is **not** trimmed; gym-subscription `name` is.
- [x] **GL-02** [E] P1. List hides inactive unless `includeInactive=true`; `false` → active only; a non-boolean string or unknown query param → 400 (these use query DTOs, unlike plans/trainees/trainers). ⚠ Found at the service layer: `includeInactive=1` passes `IsBooleanString` but is treated as false.
- [x] **GL-03** [E] P1. ⚠ Suspect: there's no way to reactivate. `isActive` isn't in the update DTOs, so `PATCH { isActive: true }` → 400.
- [x] **GL-04** [I] P1. DELETE = deactivate. Assert attendance at an inactive location → 400 (ATT-06) and historical attendance is unchanged.
- [x] **GS-01** [I] P1. Deactivated gym subscription: it can't be newly assigned to a trainee (400, TRN-03/05). Trainees who already have it keep it, and new attendance still snapshots it (ATT-05). ⚠ Re-sending the trainee's own, now inactive, gym subscription in a PATCH → 400 and the whole edit is rejected.
- [x] **GS-02** [I] P2. CRUD + 404 messages (`Location not found`, `Gym subscription not found`).

---

## 15. Bootstrap and app: P2
- [x] **Module done** (BOOT-01/02 in `bootstrap/bootstrap.service.int-spec.ts`, APP-01 in `test/app.e2e-spec.ts`)

- [x] **BOOT-01** [I] P1. With `SEED_ADMIN_EMAIL/PASSWORD` set and no such email: assert one ADMIN, ACTIVE account whose password verifies.
- [x] **BOOT-02** [I] P1. Email already exists (any role/status): assert no change (password **not** reset, role not changed). Missing either env var → nothing created. Also pinned: empty env values skip the seed, and the email match is exact (a different-case account doesn't stop it).
- [x] **BOOT-03** [I] P0. On start, the accounts of deleted profiles are blocked (profiles inactive before deletion existed); others aren't.
- [x] **APP-01** [E] P2. `GET /api` → `'Hello TheIndex!'`; `GET /api/health` → `{ ok: true }`; both work without auth.

---

## 16. Cross-cutting: P1
- [x] **Module done** (`test/e2e/cross-cutting.e2e-spec.ts`). Caveat: X-01 and X-02 exercise the `main.ts` setup that `test/e2e/e2e-app.ts` duplicates (Q4), so they would not notice a change to `main.ts` itself.

- [x] **X-01** [E] P1. Routes exist only under `/api`, e.g. `GET /plans` → 404.
- [x] **X-02** [E] P1. Unknown body fields → 400 with `message` as an array. Nest exception body is `{ statusCode, message, error }`; the frontend reads `message`.
- [x] **X-03** [E] P1. ⚠ Suspect: path ids aren't validated (no `ParseUUIDPipe`), so a non-UUID id, e.g. `GET /api/plans/abc`, reaches Postgres and returns **500**. Assert the status only, on 2–3 representative routes.
- [x] **X-04** [E] P0. **Money scenario.** One end-to-end story:
  - Manual IN; buy PUNCH and TIME subs (one with unpaid attendance to reconcile); record attendance by two trainers; let the TIME sub end; generate + finalize the settlement.
  - Assert the cash balance = manual + Σ `paidCents` − Σ finalized line amounts, and each trainer's line equals the hand-computed value.
  - This catches integration breaks the unit-level cases miss.
- [x] **X-05** [E] P2. Plans/trainees/trainers parse `?active` by hand (no DTO), so unknown query params there are **ignored** (not 400), unlike gym-locations/gym-subscriptions.

---

## 17. Benchmarks and records (new feature, tests written with it)
- [x] **Module done** (pure: `benchmarks/benchmark-score.spec.ts`, `benchmark-ranking.spec.ts`, `benchmark-owner.spec.ts`, `benchmark-library.spec.ts`; services: `benchmarks.service.int-spec.ts`, `benchmark-results.service.int-spec.ts`; HTTP: `test/e2e/benchmarks.e2e-spec.ts` and the role matrix)

- [x] **BM-01** [U] P0. Scores (`scoreFor`): each score type takes its own fields only. TIME: a time within the cap, or `capped` + reps only with a cap; ROUNDS_REPS: rounds (+ reps, 0 by default); REPS; LOAD.
- [x] **BM-02** [U] P0. Ranking: lower time wins, finished beats capped, capped by more reps; more rounds then reps; more reps; more kg. Each person once with their best; equal scores share a rank (1, 2, 2, 4), whoever did it first listed first.
- [x] **BM-03** [I+E] P1. Catalogue: a lift is LOAD with one exercise; a benchmark is never LOAD and needs a description; a time cap only for TIME; names unique in any case (409); score type fixed once there are results (409); delete refused with results (409); an exercise a benchmark uses can't be deleted (409). Trainees list active ones only.
- [x] **BM-04** [I] P1. Starter library: seeded once into an empty catalogue, on top of the starter exercises; an entry whose movements are missing is left out.
- [x] **BM-05** [I+E] P0. Results: logged for the token's own profile (trainee or trainer; 403 without one); not in the future (gym-local today accepted); never scaled for a lift; note trimmed, empty = none. Only the owner reads/changes/deletes (403), an admin deletes any. A profile's deletion deletes its results. An edit without score fields keeps the stored score (a time cap removed since doesn't block a note-only edit).
- [x] **BM-07** [I] P1. Concurrency (Codex review): a first result and a score-type change run in parallel never both succeed, and what is stored fits the benchmark's final score type (8 rounds; fails every time with the row locks removed); a delete racing a first result never leaves an orphan.
- [x] **BM-06** [I+E] P0. Leaderboards: Rx and scaled apart, names (never nicknames), notes, `isMe`, deleted people left out until they are restored. The overview gives the active ones of a kind by name, the top 5 of each list, the counts and the requester's own places. `mine` flags each personal best (Rx and scaled apart).

## 18. Profile photos (new feature, tests written with it)
- [x] **Module done** (pure: `media/profile-photo-processing.spec.ts`, `media/media-kind.spec.ts`; services: `profile-photos/profile-photos.service.int-spec.ts`; HTTP: `test/e2e/profile-photos.e2e-spec.ts` and the role matrix)

- [x] **PP-01** [U] P0. Crop (`cropArea`): fractions of the turned picture (a quarter turn swaps width and height) to a square in pixels; the browser's rounding is accepted and the square kept inside; not square, outside or under 64 px is refused.
- [x] **PP-02** [U+I] P0. Privacy: the kept picture is upright and has no metadata, in the private area only; only the 128/512 px WebP crops are public.
- [x] **PP-03** [I] P0. Replace / re-crop / remove: a new crop gets new URLs and the previous files and rows go; a refused picture or crop keeps nothing and leaves the photo as it was; two pictures sent at once leave one photo and no stray files; deleting a profile for good removes its photo's files.
- [x] **PP-04** [I+E] P1. Shown: `photo` in `GET`/`PATCH /my-profile`, `photoUrl` (thumbnail or null) on leaderboard rows and the records overview, for trainees and trainers, and on `GET /trainees`, `GET /trainees/:id`, `GET /trainers`, `GET /trainers/:id`, the trainees of `GET /attendance/sessions` and `GET /schedules/slots/:id`, the rows of `GET /subscription-renewals`, and the connected profile of accounts (`account-view.spec.ts` for the lookup). Over HTTP the crop comes as form fields (converted, checked: 400) or JSON; the kept picture is `private, no-store`.

## 19. Notifications (new feature, tests written with it)
- [x] **Module done** (pure: `notifications/notification-content.spec.ts`; services: `notifications/notifications.service.int-spec.ts`; HTTP: `test/e2e/notifications.e2e-spec.ts` and the role matrix)

- [x] **NT-01** [U] P0. What an attendance notification says is left (`attendanceOutcome`): UNPAID without a paying subscription; PUNCH sums the active cards (0 LAST, up to 2 LOW); TIME counts the Sofia days to the latest active pass's last day (0 LAST, up to 7 LOW), ENDED for a pass that ended since.
- [x] **NT-02** [U] P0. Time-pass notifications (`timePassAlerts`): ENDING from 7 days left, LAST_DAY on the last day, ENDED within 3 days of the end (EXHAUSTED or not yet); a day-based pass ending at 02:00 gets LAST_DAY the day before (Codex review); none when a later pass or a card with trainings left follows, for passes under 14 days or not started; two passes ending together give one.
- [x] **NT-03** [U] P2. The job runs at the next 08:00 Europe/Sofia (winter and summer time).
- [x] **NT-04** [I+E] P0. Saving attendance (single, batch) notifies each trainee's ACTIVE account once with the training and what is left; trainees without an account, or a disabled one, get nothing.
- [x] **NT-05** [I] P1. Deleting an attendance deletes its notification and no other.
- [x] **NT-06** [I] P1. A sale notifies the trainee with its terms and the unpaid trainings it paid; deleting the subscription deletes it.
- [x] **NT-07** [I] P1. The daily job sends ENDING, LAST_DAY and ENDED once each per pass, nothing for a trainee whose next pass follows.
- [x] **NT-08** [I] P0. A created report notifies every ACTIVE admin (not disabled admins, not trainers); finalizing it marks it read for all.
- [x] **NT-09** [I+E] P0. A registration notifies the admins; connecting the account marks it read for all; deleting it deletes the notification.
- [x] **NT-10** [I] P1. The daily job backfills pending items (drafts whose period is over, waiting accounts) once, also for admins added later, without repeating read ones; it deletes notifications older than 6 months.
- [x] **NT-11** [I+E] P0. The reader's own only: newest first in pages with `total` and `unread`; mark one read (404 for someone else's, 400 for a bad id), mark all read.

## 20. Badges (new feature, tests written with it)
- [x] **Module done** (pure: `badges/monthly-target.spec.ts`, `badges/badge-calendar.spec.ts`, `badges/badge-rules.spec.ts`; services: `badges/badges.service.int-spec.ts`; HTTP: `test/e2e/badges.e2e-spec.ts` and the role matrix)
- [x] **BDG-01..06** [U] P0. A month's target: the usual trainings a month (the middle of the last 3 months with any, the lower middle of two, 0 with none) plus the step, between the floor and the ceiling (4, 2, 10 by default); floor = ceiling gives one target for all.
- [x] **BDG-07..09, 21** [U] P1. The launch day (2027-01-01 Sofia unless `BADGES_LAUNCH_DAY`), gym-local months, the daily job at 00:10 Sofia; the challenges kept ready: the launch year before the launch, the rest of the year, and from December the whole next year.
- [x] **BDG-10..13** [U] P0. Bookings kept (attendance at a booked training's gym and start, each once), weeks in a row (Monday to Sunday Sofia; milestones when each length was first reached; the run still going counts last week), a month's trainings.
- [x] **BDG-14..20** [U] P0. `evaluateBadges`: each level at the training that reached it (history included), a month at the training that reached its target, monthly wins counting a month won in the same run; unclaimed badges go or move with the data, claimed ones and inactive badges' stay.
- [x] **BDG-30..38** [I] P0. Nothing before the launch day (December creates January's challenge); the launch run earns the history's badges with their dates in one `BADGES_EARNED` plus `MONTHLY_CHALLENGE_STARTED` with the target, and repeats nothing; saving attendance earns (one `BADGE_EARNED`, several `BADGES_EARNED`); deleting attendance takes back an unclaimed badge and its notification, never a claimed one; claim one / all (404 for someone else's), notifications read once nothing is left; bookings kept against real schedule rows; the share of active trainees; the starter set added once; the months are created a year at a time (all twelve of the launch year in December, the next year from December), each with the latest month's rule.
- [x] **BDG-50..51** [E] P0. `GET /badges/me` (with this month's target set on the way), claim and claim-all over HTTP (404 someone else's, 400 a bad id); staff read a trainee's (404 unknown), trainees can't, staff have no `/me`.
- [x] **BDG-39..40** [I] P1. A badge taken back leaves the "N badges" notification with the count and ids of what is left (Codex review); a claim waits while the trainee's badges are being worked out (the shared lock; removing it fails the test).
- [x] **BDG-22..27** [U] P0. The months' goals (`monthly-goals.ts`): a month's weeks (Monday–Sunday, Thursday in the month, summer time included); each goal's target (personal from trainings or kept bookings; the fewest trainings; the weeks less those off); trainings and kept bookings earned at the one that reached the target; a booked share judged after the month, at its last training (a walk-in can lose it); steady weeks earned at the week that made the target; days left and whether a month can still be won.
- [x] **BDG-28** [U] P2. The starter achievements (`badge-library.ts`): each has all eight levels, one per material from chalk to diamond, with thresholds going up.
- [x] **BDG-41..46** [I] P0. Booked and came counts only kept bookings; Book ahead is won once the month is over; Steady weeks at the qualifying week; the Grand Slam is won with every active month at the last of them (any month alone breaks it), and a missed month puts it out of reach with its months' states; the last-week reminder comes once from 7 days left while the month can be won, with the Grand Slam's name while it is in reach (naming it always breaks it), never when it can't be won or is won.
- [x] **BDG-64..65** [I] P1. A month's goal: switching fills its defaults, numbers can be set, floor above ceiling only refused for a personal goal, fixed once the month started (409); the Grand Slam listed with its months, renamed, switched off, given its artwork.
- [x] **BDG-66..67** [I] P1. A trainee's badge artwork for sharing: a level's own, else its achievement's, a month's (the stored 512 px WebP); 404 for another trainee's, an unknown id and a badge without artwork; a special badge's only from the launch day.
- [x] **BDG-60..63** [I] P1. The admin's: an achievement created last with levels in order (thresholds must go up); levels changed in place, an earned level can't be dropped nor an earned achievement deleted, an unused one can; a month's rule changes only before it starts, floor above ceiling refused, a started month can be switched off; artwork as transparent WebPs 256/512 for a month and a level, replaced pictures removed with their files, shown on the trainee's overview (a level's own, else none), wrong targets 400/404.
- [x] **BDG-52** [E] P1. The admin sets a month's goal (an unknown goal or a share over 100: 400) and renames the Grand Slam (trainers 403); creates (DTO: trimmed name; unknown field, unknown material or measure, no levels 400), lists, changes a month's rule, deactivates and deletes; trainers get 403.
- [x] **BDG-70..77** [I] P0. Special badges: created, listed newest first, changed, deleted only while never awarded (another kind is 404); an award before the launch is shown to admins, to the trainee from the launch day (never in a trainer's view, nor its count to claim) and told once on the launch day; the daily job never tells an award taken back while it runs (it takes the trainee's lock and checks again); after it, told at once; once per trainee, active trainees and badges only, the awarding admin named by their profile; the evaluation never takes one back; an unclaimed award taken back with its notification, a claimed one not; claiming never posts it, sharing needs a claim and a badges audience (`BADGES_NOT_SHARED`), posts once, shows its description to others and counts on the member page only once shared.
- [x] **BDG-54** [E] P1. A trainee's own badge artwork over HTTP (`GET /badges/me/:id/image`): 404 without artwork, the 512 px WebP once uploaded (`private, no-cache`, `nosniff`), 404 for another trainee's, 403 for staff, 400 a bad id.
- [x] **BDG-53** [E] P0. Special badges over HTTP: trimmed name and description (line breaks kept), 400 for an empty description, an unknown field, a long name or note, a bad trainee id; award, 409 twice; trainers 403 and their view of the trainee without it; the trainee reads, claims and shares it (409 before the claim and while sharing with nobody); a claimed award can't be taken back, an unclaimed one can; an awarded badge can't be deleted.

## 21. Feed (new feature, tests written with it)
- [x] **Module done** (pure: `feed/feed-rules.spec.ts`, `feed/friends-rules.spec.ts`; services: `feed/feed.service.int-spec.ts`, `feed/feed-interactions.service.int-spec.ts`, `feed/friends.service.int-spec.ts`; HTTP: `test/e2e/feed.e2e-spec.ts` and the role matrix)
- [x] **FD-U01..U09** [U] P0. Who is a member (an active account with the profile its role takes part as; an admin without one never is), the switches per profile kind, a class's end (its training time, the next day past midnight, else an hour) and when its card enters the feed, badges grouped within 30 minutes, a result's standing against the ones logged before it, the cursor, twelve months' retention, what a viewer sees of a class's attendees, and who sees a personal post.
- [x] **FD-01..06** [I] P0. A class with attendance gets one card per coach, shown once its training time is over (the week slot's, with its workout's title) or at once when saved later; everyone sees it, naming only the attendees who share and the viewer, counting the rest (accounts or not); deleting its last attendance deletes it; an attendee takes themselves off it and back.
- [x] **FD-07..10** [I] P0. Connecting an account posts its welcome (others see it once shared); claimed badges make one post, joined within 30 minutes; each personal best is a post that stays when beaten, a lesser result posts nothing, an edit keeps the post without the PR claim, deleting the result deletes it.
- [x] **FD-11..15** [I] P0. Sharing is opt-in (making it default to on fails FD-02/FD-12); trainers get only their switches; an admin without a profile reads and can't save settings; turning sharing off hides past posts; Mine lists one's own (hidden ones too) and the classes trained in or coached; cursor paging, the new-posts count and a bad cursor (400); an admin's removal; the daily job deletes old posts and cards left without attendance.
- [x] **FD-U10..U13** [U] P0. Reaction summaries (counts, total, the top three with ties in the picker's order, mine), comment text (trimmed, line breaks kept, 1–500) and excerpts, the thread (one level of replies, gone comments only while they have replies), and who a comment tells (reply, owner or coach, earlier commenters; never the commenter).
- [x] **FD-20..22** [I] P0. Reacting and changing it, who reacted, the summary on the post; the post's member hears once per post, unread again for a new reaction (their own leaves it read: removing that check fails FD-21), a reaction taken back updates it and the last one deletes it; members only (403), on posts they can see (404).
- [x] **FD-23..26** [I] P0. Comments and replies oldest first (a reply to a reply under its top-level comment), the count and newest on the card, 1–500 characters; edit and delete by the author only, a deleted comment with replies as a placeholder, an admin's removal; the notifications to the owner, the author replied to, earlier commenters and a class's coach, and a record's benchmark named.
- [x] **FD-27** [I] P0. Reports on a post and a comment, once each (409 for one's own), every admin told, admins' report counts; removal and dismissal resolve them, reported again after a dismissal it waits again.
- [x] **FD-28..29** [I] P1. A member's page (what they share; everything on their own; 404 for an admin without a profile) and their posts in the feed (their classes only while they share their trainings).
- [x] **FD-30..32** [I] P0 (Codex review on PR #89). A comment tells nobody who can no longer see the post (it quotes the comment); deleting a reported comment, or a reported post with its class, resolves the admins' notification (the rows cascade away otherwise). Each test failed before its fix.
- [x] **FD-E2** [E] P0. Over HTTP: a reaction (an unknown type 400), a comment and a reply, an empty comment 400, a report seen by the admin and dismissed, a member's page and posts.
- [x] **FD-E1** [E] P0. Over HTTP: a class reaches the feed, sharing names the trainee, unknown setting fields 400, a trainee can't remove a post, an admin can.
- [x] **FR-U01..U08** [U] P0 (phase 3: friends). Audiences (everyone; friends only for friends; nobody never; friendship never shows what isn't shared), a block hiding a personal post either way but not from admins, a card counting a blocked sharer; the pair order, a decline's 30-day cooldown, what asking does (accept a waiting request, nothing, silent within the cooldown, new), what withdrawing keeps, how two members stand (`relationOf`), the suggestions' 90 days. (`feed/feed-rules.spec.ts`, `feed/friends-rules.spec.ts`)
- [x] **FR-01..04** [I] P0. A request tells the other (once), accepting makes friends, reads their notification and tells the asker; asking someone who asked first makes friends; a decline is silent (still looks sent; a withdrawn-and-asked-again request tells nobody for 30 days, then it is new); unfriending; only members (403), not oneself (400), not an admin without a profile (404). (`feed/friends.service.int-spec.ts`)
- [x] **FR-05..07** [I] P0. Friends-only posts reach friends only and go on unfriending (making `FRIENDS` count as everyone fails FR-05); a card names a friends-only sharer to friends and counts them for others, and their page's figures follow; the Friends tab has friends' posts and the class cards a friend is on (not one they took themselves off), and its own new-posts count.
- [x] **FR-08** [I] P0. A block hides the two from each other (posts, card names, pages, requests), ends their friendship and its notifications, makes each other's comments placeholders and leaves out reactions, refuses a reply to them; admins see past it; unblocking shows them again.
- [x] **FR-11..12** [I] P0 (Codex review on PR #90). A request waiting on the pair lock is refused once a block commits meanwhile (no row, no notification); a class card keeps a blocked coach's name without their page or photo. Each failed before its fix.
- [x] **FR-09..10** [I] P1. The directory lists every member with an active profile, whatever they share (never one whose profile is inactive), by name, with search, paging and how the viewer stands, never across a block; suggestions are trainees from 3+ classes together in 90 days who share trainings with everyone, never dismissed or already asked, and none for coaches.
- [x] **FR-E1** [E] P0. Over HTTP: an admin without a profile gets 403, a bad id or audience 400, the directory, a request and its count, accepting, a member's page with the relation, the Friends tab, a block (their page 404) and unblock. The role matrix has every `/friends` route.

## 22. App usage (new feature, tests written with it)
- [x] **Module done** (service: `app-usage/app-usage.service.int-spec.ts`; HTTP: `test/e2e/app-usage.e2e-spec.ts` and the role matrix)
- [x] **APP-01** [I+E] P1. `POST /app-usage` `{ platform }` (every role, 204): a row per account and platform in `app_installs`; its first report sets `firstSeenAt` and `lastSeenAt`, a later one only `lastSeenAt`; another platform gets its own row and leaves the first as it was; only the token's account changes; the rows go with the account; an unknown platform 400, no token 401.

## 23. Push notifications (new feature, tests written with it)
- [x] **Module done** (pure: `push/push-groups.spec.ts`, `push/quiet-hours.spec.ts`, `push/push-delivery.spec.ts`, `push/push-endpoint.spec.ts`, `push/push-texts.spec.ts`; service: `push/push.service.int-spec.ts`; HTTP: `test/e2e/push.e2e-spec.ts` and the role matrix). The push services are the boundary: `test/int/push-device.ts` (`FakePushServices` records the requests and answers a chosen status; `FakeDevice` decrypts a body as a browser does, RFC 8291 with Node's crypto, so the encryption is checked independently of `web-push`).
- [x] **PUSH-01..02** [I+E] P1. Settings start from the defaults (every group on but reactions, quiet hours 22:00–07:00) and list only the groups that reach the account (trainee, member, admin); saving keeps the groups sent and the quiet hours; a group that can't reach the account, the same start and end, or a clock that isn't HH:mm is 400 and nothing is saved.
- [x] **PUSH-03..05** [I+E] P0. One row per device (endpoint): subscribing again updates its keys and language; another account subscribing it takes it over; only push services' https hosts and real keys are accepted (400 otherwise, e.g. a metadata address); removing and testing only the account's own devices (404).
- [x] **PUSH-06..12** [I] P0. The sender pushes an unread notification of the last day once to each device that subscribed before it, in the device's language, with the link `/notifications/:id/open`, its tag, the unread count, a day's TTL and a topic; never twice; a group that is off skips it for good; quiet hours (Sofia clock) hold it until they end, none when off; never what was read first; a 410 forgets the device, a 500 keeps it; a notification updated again (`upsertFor`) buzzes again, at most every 15 minutes. Quiet hours, the subscribed-before rule and the 410 rule each failed when broken.
- [x] **PUSH-13..15** [I] P1. The test push goes at once whatever the quiet hours, to one device or all; devices go with the account; without VAPID keys the settings say unavailable, devices are refused and nothing is sent.

## 24. Feedback (new feature, tests written with it)
- [x] **Module done** (service: `feedback/feedback.service.int-spec.ts`; HTTP: `test/e2e/feedback.e2e-spec.ts` and the role matrix; push: `push/push-groups.spec.ts`, `push/push-texts.spec.ts`)
- [x] **FB-01..02** [I] P0. Sent feedback is stored as new with its sender, category and text, and every active admin is told once; an admin's own tells only the other admins, and closing it tells nobody.
- [x] **FB-03..06** [I] P0. Addressing or declining it (with or without a reply) tells the sender the outcome and reads the notification for every admin; opening it again takes the sender's notification back and keeps the reply for the admins only; closing a closed one or opening an open one is 409 and changes nothing.
- [x] **FB-07..08** [I] P1. Admins page through everyone's, newest first, by status, and a sender gets only their own; the sender shows with their profile's present name and photo, and once the account is deleted the item stays with the name it was sent with.
- [x] **FB-E1..E2** [E] P1. The whole way over HTTP, trainee to admin and back; an empty or too long text, an unknown category and a status from the sender are 400.

---

## Out of scope

- `hardDelete()` in plans, trainees, trainers and gym-locations: no route calls them.
- `getLocalDayRange()` in `attendance-date.util.ts`: unused.
- `main.ts` `parseOrigins` (CORS) and Swagger setup: not exported, so testing them would need a production refactor. Revisit with Q4.
- Entity/schema shape and `synchronize`: covered indirectly; no migrations exist to test.
- Exhaustive DTO validation (every `IsString`/`Length`). Test only DTO rules that encode business rules (listed above). Framework behavior doesn't need re-testing.
- Snapshot tests of whole responses: they fail on any change, not when a rule breaks. Assert explicit keys/values instead.
- Log output.

## Open questions for the owner

- **Q1. Production timezone.** The Docker image (`node:24-alpine`) runs in UTC unless the compose file (not in either repo) sets `TZ`. Settlement periods, `/attendance/dates` and `/attendance/sessions` grouping depend on it. The cron does **not**: it uses UTC setters and runs at 02:00 UTC in any zone (DT-06). This plan pins `TZ=UTC`. If production sets `TZ=Europe/Sofia`, switch INF-03 before writing date-sensitive tests, and several ⚠ items (SET-02, ATR-01, ATR-10) stop being suspects. DT-06 (`npm run test:tz-sofia`) already pins what they do under Sofia.
- **Q2. Test DB.** The plan uses real Postgres. The code relies on `AT TIME ZONE`, `to_char`, `EXTRACT(ISODOW)`, `FOR UPDATE` locks and enum columns, which mocked repositories or `pg-mem` can't faithfully run. Mocked repos would also mean asserting on query-builder chains, which breaks the "fail if the rule breaks" rule. OK to require Docker locally and a Postgres service in CI?
- **Q3. CI gate (INF-10).** ✅ Approved and done (Nov 2026), including the lint gate (baseline errors fixed with type/format-only changes; no behavior change).
- **Q4. e2e setup duplication.** INF-06 copies the `main.ts` app setup into the tests. The alternative is a tiny refactor that exports a `configureApp(app)` from `main.ts` and uses it in both places. That's a production change, so it isn't done without approval.
- **Q5. Business rules flagged ⚠ that affect money or security:** ACC-15 (TRAINER can take over ADMIN), SET-09/SET-10/SET-31 (lost, double or unreversed payouts; fixed by automatic reports, Nov 2026), SUB-13 (TIME paid for out-of-window attendance; fixed Nov 2026), SUB-21 (deleting a sub kept the cash; fixed Nov 2026: the sale is taken back out). These get characterized as-is, but they deserve an owner decision soon.

## Self-review log

Review of the first draft of this plan. Changes are already applied above.

**Missed in the first draft, now added**
- Role matrix as data (AUTH-11 + Appendix A): per-module access cases alone would let a newly added route slip through unguarded.
- Guard-before-pipe ordering on login (AUTH-06) and disabled-account enumeration (AUTH-04).
- TRAINER → ADMIN takeover path (ACC-15). The first draft only had "TRAINER can manage accounts".
- Cross-check between session price info and settlement allocations (ATR-13): the same math exists twice, so drift is likely.
- Attendance delete leaving settlement lines stale (ATT-24, SET-25), and FINAL settlements being deletable (SET-31).
- End-to-end money invariant (X-04).
- Determinism traps: `createdAt` comes from the DB clock and is shared within a transaction (INF-04/05). Faking all timers breaks `pg`, so fake only `Date` (INF-04). `JwtStrategy` reads the secret at construction (INF-06).
- `tests.md` uses routes that don't exist (ACC-16), so it must not be treated as a spec.
- Existing `cash-register.service.spec.ts` breaks the new rules (INF-09). Stale `Hello World!` tests would block any CI gate (INF-08).
- Query-param handling differs between modules (X-05, GL-02).

**Judged low-value, demoted or cut**
- "Reconciliation reads unpaid rows outside the transaction": not observable in a deterministic test. Cut; mentioned here only.
- Mid-batch rollback for attendance batch: unreachable because everything is pre-validated. Cut.
- PUNCH attendance beyond initial credits (SET/ATR): only reachable by corrupting data. Folded into ATR-12 as one P2 line.
- Invalid plan shapes at purchase (SUB-07), `passwordHash null` login (AUTH-05), concurrency tests (ATT-09 P1, CR-09 P2): kept but demoted.
- Cron scheduling details (CRON-02): demoted to P2. The status change (CRON-01) is what matters.
- `JWT_SECRET` missing at boot, Swagger docs endpoint, CORS parsing, `hardDelete`, `getLocalDayRange`: cut (see Out of scope).
- Exhaustive per-field DTO tests and response snapshots: cut in favor of business-rule DTO checks and explicit key assertions.

**Ambiguous, so asserted narrowly or turned into owner questions**
- Server TZ (Q1): it decides whether SET-02/ATR-01/ATR-10 are bugs. Tests pin UTC and DT-06 documents the Sofia variant.
- Behaviors that return 500 (TRN-01, X-03): assert the status code only, not the generic message, so the test doesn't depend on framework wording.
- Postgres day names (TRN-08) depend on DB locale: assert the weekday number strictly and the name loosely.
- Training-time string format (TT-04): TypeORM's save-vs-read difference is inferred, not observed. Verify before pinning.
- DST gap/overlap results (DT-01): there's no "right" answer in the code. Pin today's output.
- Whether money/security ⚠ items are intended (Q5): characterize now, decide later. Every ⚠ test needs a TEST_NOTES entry.

**Second pass, on the written plan**
- Fixed: the time-freezing advice in `CLAUDE.md` contradicted INF-04 (it faked `setTimeout`). Both now say "fake only `Date`".
- Added: trainee `accountId` can point at a TRAINER account (TRN-03).
- Checked every Appendix A row against the controllers' `@Roles` (class vs handler override, `getAllAndOverride`) and the in-handler checks.
- Re-derived every worked example: SET-05/06/08, DT-05, the ATR-01 timestamps, the ACC-03 ordering.
- Still open: no case covers re-enabling a soft-deleted account via `PATCH { status: 'ACTIVE' }` (it comes back with no profile links). Left out as low-value; add it if account lifecycle work starts.

---

## Appendix A: Route × role matrix (for AUTH-11)

Legend: ✅ allowed by guard · 🔒 guard denies (403 `Forbidden resource`) · ✋ guard allows but the handler denies (403, handler message) · 👤 TRAINEE allowed only for their own id (else ✋) · `—` public. Anonymous gets 401 on every non-public route.

| Method | Route (under `/api`) | ADMIN | TRAINER | TRAINEE |
|---|---|---|---|---|
| GET | `/` , `/health` | — | — | — |
| POST | `/auth/login` | — | — | — |
| POST | `/auth/register` | — | — | — |
| GET | `/auth/register/options` | — | — | — |
| GET | `/auth/google/config` | — | — | — |
| POST | `/auth/google` | — | — | — |
| GET | `/auth/me` | ✅ | ✅ | ✅ |
| PATCH | `/accounts/:id` | ✅ | ✅ ⚠ | 🔒 |
| DELETE | `/accounts/:id` | ✅ | ✅ ⚠ | 🔒 |
| GET | `/accounts/:id` | ✅ | ✅ | 🔒 |
| GET | `/accounts/:id/password-status` | ✅ | ✅ | 👤 (account id = `sub`) |
| POST | `/accounts/:id/change-password` | ✅ | ✅ ⚠ | 👤 (account id = `sub`) |
| POST | `/accounts/:profileType/:profileId` | ✅ | ✅ ⚠ | 🔒 |
| GET | `/accounts`, `/accounts/:id/details` | ✅ | 🔒 | 🔒 |
| POST | `/accounts/:id/link` | ✅ | 🔒 | 🔒 |
| DELETE | `/accounts/:id/permanent` | ✅ | 🔒 | 🔒 |
| GET / PATCH | `/my-profile` | 🔒 | ✅ (own) | ✅ (own) |
| POST | `/app-usage` | ✅ (own) | ✅ (own) | ✅ (own) |
| GET / POST | `/notifications`, `/notifications/unread-count`, `/notifications/read-all`, `/notifications/:id/read` | ✅ (own) | ✅ (own) | ✅ (own) |
| POST / GET | `/feedback` (POST), `/feedback/mine` | ✅ (own) | ✅ (own) | ✅ (own) |
| GET / PATCH | `/feedback` (GET), `/feedback/:id` | ✅ | 🔒 | 🔒 |
| GET / PUT / POST / DELETE | `/push/settings`, `/push/subscriptions`, `/push/subscriptions/:id`, `/push/test` | ✅ (own) | ✅ (own) | ✅ (own) |
| GET / PUT / POST | `/feed`, `/feed/new-count`, `/feed/settings`, `/feed/posts/:id`, `/feed/posts/:id/hide`, `/feed/posts/:id/show` | ✅ (own view; `PUT /feed/settings` 403 without a profile) | ✅ (own view) | ✅ (own view) |
| DELETE | `/feed/posts/:id` | ✅ | 🔒 | 🔒 |
| PUT / DELETE / POST | `/feed/posts/:id/reaction`, `/feed/posts/:id/comments` (POST), `/feed/posts/:id/report`, `/feed/comments/:id/report` | 🔒 (403 without a profile) | ✅ (own) | ✅ (own) |
| GET / PATCH / DELETE | `/feed/posts/:id/reactions`, `/feed/posts/:id/comments`, `/feed/comments/:id` (the author's own; admins remove anyone's), `/members/:accountId` | ✅ | ✅ | ✅ |
| GET / POST / PUT / DELETE | `/friends`, `/friends/directory`, `/friends/suggestions`, `/friends/suggestions/:accountId/dismiss`, `/friends/requests`, `/friends/requests/:accountId` (and `/accept`, `/decline`), `/friends/blocks`, `/friends/blocks/:accountId`, `/friends/:accountId` | 🔒 (403 without a profile) | ✅ (own) | ✅ (own) |
| GET | `/friends/requests/count` | ✅ (0 without a profile) | ✅ (own) | ✅ (own) |
| POST | `/feed/reports/dismiss` | ✅ | 🔒 | 🔒 |
| GET / POST | `/badges/me`, `/badges/me/claim-all`, `/badges/me/:id/claim` | 🔒 | 🔒 | ✅ (own) |
| GET | `/badges/trainees/:traineeId` | ✅ | ✅ | 🔒 |
| GET / POST / PATCH / DELETE / PUT | `/badges`, `/badges/achievements`, `/badges/achievements/:id`, `/badges/months/:id`, `/badges/years/:id`, `/badges/:id/image`, `/badges/:id/levels/:level/image` | ✅ | 🔒 | 🔒 |
| GET | `/plans`, `/plans/:id` | ✅ | ✅ | ✅ |
| POST / PATCH / DELETE | `/plans`, `/plans/:id` | ✅ | ✅ | 🔒 |
| GET | `/trainers`, `/trainers/:id` | ✅ | ✅ | ✅ (no class roles) |
| POST / PATCH / DELETE | `/trainers`, `/trainers/:id` | ✅ | 🔒 | 🔒 |
| POST / GET | `/trainers/:id/restore`, `/trainers/:id/assignments` | ✅ | 🔒 | 🔒 |
| GET / POST | `/trainees` | ✅ | ✅ | 🔒 |
| GET / PATCH | `/trainees/:id` | ✅ | ✅ | 🔒 |
| DELETE / POST | `/trainees/:id`, `/trainees/:id/restore` | ✅ | 🔒 | 🔒 |
| GET | `/trainees/:id/overview` | ✅ | ✅ | 🔒 |
| GET | `/trainees/me/training-insights` | 🔒 | 🔒 | ✅ (needs `traineeProfileId`, else ✋) |
| POST | `/trainees/:traineeId/subscriptions` | ✅ | ✅ | 🔒 |
| GET | `/trainees/:traineeId/subscriptions` | ✅ | ✅ | 👤 |
| DELETE | `/subscriptions/:id` | ✅ | ✅ | 🔒 |
| GET | `/subscription-renewals` | ✅ | ✅ | 🔒 |
| POST | `/attendance`, `/attendance/batch` | ✅ | ✅ | 🔒 |
| GET | `/attendance/dates`, `/attendance/sessions` | ✅ | ✅ | 🔒 |
| GET | `/attendance/reports/inactive-trainees`, `/attendance/reports/without-active-subscription` | ✅ | ✅ | 🔒 |
| GET | `/attendance/trainees/:traineeId` (+ `/paid`, `/unpaid`) | ✅ | ✅ | 👤 |
| DELETE | `/attendance/:id` | ✅ | ✅ | 🔒 |
| GET | `/cash-register` | ✅ | 🔒 | 🔒 |
| POST | `/cash-register/transactions/manual` | ✅ | 🔒 | 🔒 |
| GET | `/settlements` | ✅ | ✅ (all headers) | 🔒 |
| GET | `/settlements/:id` | ✅ | ✅ own lines (needs `trainerProfileId`, else ✋) | 🔒 |
| POST | `/settlements/:id/finalize` | ✅ | ✋ | 🔒 |
| GET | `/settlements/:id/allocations` | ✅ | ✅ own rows (needs `trainerProfileId`, else ✋) | 🔒 |
| GET / POST | `/gym-locations` | ✅ | ✅ | 🔒 |
| GET / PATCH / DELETE | `/gym-locations/:id` | ✅ | ✅ | 🔒 |
| GET / POST | `/gym-subscriptions` | ✅ | ✅ | 🔒 |
| GET / PATCH / DELETE | `/gym-subscriptions/:id` | ✅ | ✅ | 🔒 |
| GET / POST | `/training-times` | ✅ | ✅ | 🔒 |
| GET / PATCH / DELETE | `/training-times/:id` | ✅ | ✅ | 🔒 |
| GET / POST | `/media` | ✅ | 🔒 | 🔒 |
| GET / PATCH | `/media/:id` | ✅ | 🔒 | 🔒 |
| GET / POST | `/article-categories` | ✅ | 🔒 | 🔒 |
| GET / PATCH / DELETE | `/article-categories/:id` | ✅ | 🔒 | 🔒 |
| GET / POST | `/articles` | ✅ | 🔒 | 🔒 |
| GET | `/articles/:id` | ✅ | 🔒 | 🔒 |
| PATCH | `/articles/:id/draft` | ✅ | 🔒 | 🔒 |
| POST | `/articles/:id/publish`, `/articles/:id/unpublish`, `/articles/:id/discard-draft`, `/articles/:id/preview-token` | ✅ | 🔒 | 🔒 |
| DELETE | `/articles/:id` | ✅ | 🔒 | 🔒 |
| GET | `/public/articles`, `/public/articles/:slug`, `/public/article-categories`, `/public/article-categories/:slug`, `/public/sitemap`, `/public/preview` | — | — | — |
| GET | `/exercises` | ✅ | ✅ | ✅ (active only) |
| POST | `/exercises` | ✅ | ✅ | 🔒 |
| GET | `/exercises/:id` | ✅ | ✅ | ✅ (active only, else 404) |
| PATCH / DELETE | `/exercises/:id` | ✅ | ✅ | 🔒 |
| POST | `/exercises/:id/aliases` | ✅ | ✅ | 🔒 |
| GET / POST | `/workouts` | ✅ | ✅ | 🔒 |
| POST | `/workouts/import-pdf` | ✅ | ✅ | 🔒 |
| GET | `/workouts/source-pdfs/:id` | ✅ | ✅ | 🔒 |
| GET / PATCH / DELETE | `/workouts/:id` | ✅ | ✅ | 🔒 |
| GET | `/benchmarks`, `/benchmarks/:id`, `/benchmarks/:id/leaderboard`, `/leaderboards` | ✅ | ✅ | ✅ |
| POST / PATCH / DELETE | `/benchmarks`, `/benchmarks/:id` | ✅ | ✅ | 🔒 |
| GET / POST / PATCH | `/benchmark-results/mine`, `/benchmark-results`, `/benchmark-results/:id` | ✋ without a profile | ✅ own | ✅ own |
| DELETE | `/benchmark-results/:id` | ✅ any | ✅ own | ✅ own |
| GET | `/schedule-templates/:gymId` | ✅ | ✅ | 🔒 |
| POST | `/schedule-templates/:gymId/slots` | ✅ | 🔒 | 🔒 |
| PATCH / DELETE | `/schedule-templates/slots/:id` | ✅ | 🔒 | 🔒 |
| GET / POST | `/schedules` | ✅ | ✅ | 🔒 |
| POST | `/schedules/:weekId/publish` | ✅ | ✅ | 🔒 |
| DELETE | `/schedules/:weekId` | ✅ | ✅ | 🔒 |
| POST | `/schedules/:weekId/slots` | ✅ | ✅ | 🔒 |
| GET / PATCH / DELETE | `/schedules/slots/:id` | ✅ | ✅ | 🔒 |
| GET | `/bookings/gyms`, `/bookings/schedule`, `/bookings/trainings/:slotId` | 🔒 | 🔒 | ✅ |
| POST | `/bookings` | 🔒 | 🔒 | ✅ |
| DELETE | `/bookings/:slotId` | 🔒 | 🔒 | ✅ |
