import { E2E_ADMIN, jwtPayload, messageOf, setupE2eSuite } from './e2e-app';
import { NOT_A_MEMBER_MESSAGE } from '../../src/feed/feed.service';

/**
 * AUTH-11: route x role matrix (TEST_PLAN.md Appendix A), driven by data.
 *
 * Every route the app registers must have exactly one row here (the first
 * test enforces it), so adding a route without deciding its access fails CI.
 *
 * Access values:
 * - `PUBLIC`: no JWT needed; never 401/403.
 * - `ALLOW`: the guard lets the role through; the result is anything but
 *   401/403 (usually 400/404 because the ids are random and bodies minimal).
 * - `GUARD`: RolesGuard denies -> 403 `Forbidden resource`.
 * - `{ handler }`: the guard allows, the handler denies -> 403 with that
 *   message.
 * - `{ own }` (TRAINEE only): allowed for the trainee's own id (account id
 *   or trainee profile id, see `ownKind`), 403 with that message for any
 *   other id.
 */
type Access =
  | 'PUBLIC'
  | 'ALLOW'
  | 'GUARD'
  | { handler: string }
  | { own: string; ownKind: 'account' | 'trainee' };

type Row = {
  /** `METHOD /path` without the `/api` prefix, as declared in Nest. */
  route: string;
  ADMIN: Access;
  TRAINER: Access;
  TRAINEE: Access;
  body?: object;
};

const PUBLIC = 'PUBLIC';
const ALLOW = 'ALLOW';
const GUARD = 'GUARD';

const OWN_ACCOUNT = {
  own: 'TRAINEE can only access their own account password endpoints',
  ownKind: 'account',
} as const;
const OWN_SUBSCRIPTIONS = {
  own: 'TRAINEE can only access subscriptions for their own trainee profile',
  ownKind: 'trainee',
} as const;
const OWN_TRAININGS = {
  own: 'TRAINEE can only access trainings for their own trainee profile',
  ownKind: 'trainee',
} as const;

// The seeded e2e admin has no trainee or trainer profile, so no results of its own.
const NO_RESULTS = {
  handler:
    'Results are logged by trainees and trainers: this account has no trainee or trainer profile',
};
// Nor does it take part in the feed: it reads it and moderates.
const NOT_A_MEMBER = { handler: NOT_A_MEMBER_MESSAGE };
const RANDOM_RESULT_ID = '7d1d0b8e-3c5a-4f7e-9a8b-0c1d2e3f4a5b';

// Valid ChangePasswordDto, so a TRAINEE on someone else's id reaches the
// handler check (pipes run before the handler) instead of failing with 400.
const CHANGE_PASSWORD = {
  newPassword: 'new-password-1',
  confirmPassword: 'new-password-1',
};

const r = (
  route: string,
  ADMIN: Access,
  TRAINER: Access,
  TRAINEE: Access,
  body?: object,
): Row => ({ route, ADMIN, TRAINER, TRAINEE, body });

/** Mirrors Appendix A. Keep one row per registered route. */
const MATRIX: Row[] = [
  r('GET /', PUBLIC, PUBLIC, PUBLIC),
  r('GET /health', PUBLIC, PUBLIC, PUBLIC),
  r('POST /auth/login', PUBLIC, PUBLIC, PUBLIC, E2E_ADMIN),
  r('POST /auth/register', PUBLIC, PUBLIC, PUBLIC),
  r('GET /auth/register/options', PUBLIC, PUBLIC, PUBLIC),
  // Sign in with Google: an existing account by its email (`src/auth/google/`).
  r('GET /auth/google/config', PUBLIC, PUBLIC, PUBLIC),
  r('POST /auth/google', PUBLIC, PUBLIC, PUBLIC),
  r('GET /auth/me', ALLOW, ALLOW, ALLOW),

  // ⚠ ACC-15: TRAINER can manage every account, incl. ADMIN ones.
  r('PATCH /accounts/:id', ALLOW, ALLOW, GUARD),
  r('DELETE /accounts/:id', ALLOW, ALLOW, GUARD),
  r('GET /accounts/:id', ALLOW, ALLOW, GUARD),
  r('GET /accounts/:id/password-status', ALLOW, ALLOW, OWN_ACCOUNT),
  r(
    'POST /accounts/:id/change-password',
    ALLOW,
    ALLOW,
    OWN_ACCOUNT,
    CHANGE_PASSWORD,
  ),
  r('POST /accounts/:profileType/:profileId', ALLOW, ALLOW, GUARD),
  // The Accounts page (self-registered accounts): ADMIN only.
  r('GET /accounts', ALLOW, GUARD, GUARD),
  r('GET /accounts/:id/details', ALLOW, GUARD, GUARD),
  r('POST /accounts/:id/link', ALLOW, GUARD, GUARD),
  r('GET /accounts/:id/correction', ALLOW, GUARD, GUARD),
  r('POST /accounts/:id/relink', ALLOW, GUARD, GUARD),
  r('POST /accounts/:id/unlink', ALLOW, GUARD, GUARD),
  r('DELETE /accounts/:id/permanent', ALLOW, GUARD, GUARD),

  // The installed app's report (no platform here: 400): every role, always their own account.
  r('POST /app-usage', ALLOW, ALLOW, ALLOW),

  // Feedback: every role sends and reads their own, admins read everyone's and close it.
  r('POST /feedback', ALLOW, ALLOW, ALLOW),
  r('GET /feedback/mine', ALLOW, ALLOW, ALLOW),
  r('GET /feedback', ALLOW, GUARD, GUARD),
  r('GET /feedback/:id', ALLOW, GUARD, GUARD),
  r('PATCH /feedback/:id', ALLOW, GUARD, GUARD),

  // "My details": trainees and trainers, always their own.
  r('GET /my-profile', GUARD, ALLOW, ALLOW),
  r('PATCH /my-profile', GUARD, ALLOW, ALLOW),
  // Their profile photo (no file or crop here: 400; no photo yet: 404).
  r('PUT /my-profile/photo', GUARD, ALLOW, ALLOW),
  r('PATCH /my-profile/photo', GUARD, ALLOW, ALLOW),
  r('GET /my-profile/photo/original', GUARD, ALLOW, ALLOW),
  r('DELETE /my-profile/photo', GUARD, ALLOW, ALLOW),
  r('GET /notifications', ALLOW, ALLOW, ALLOW),
  r('GET /notifications/unread-count', ALLOW, ALLOW, ALLOW),
  r('POST /notifications/read-all', ALLOW, ALLOW, ALLOW),
  r('POST /notifications/:id/read', ALLOW, ALLOW, ALLOW),

  // Push notifications: every role, always the token's own devices and choices (no VAPID keys
  // here, so a device or a test push is 400; another's device 404).
  r('GET /push/settings', ALLOW, ALLOW, ALLOW),
  r('PUT /push/settings', ALLOW, ALLOW, ALLOW),
  r('POST /push/subscriptions', ALLOW, ALLOW, ALLOW),
  r('DELETE /push/subscriptions/:id', ALLOW, ALLOW, ALLOW),
  r('POST /push/test', ALLOW, ALLOW, ALLOW),
  // The members' feed: everyone reads it; only members (a profile) set what they share.
  r('GET /feed', ALLOW, ALLOW, ALLOW),
  r('GET /feed/new-count', ALLOW, ALLOW, ALLOW),
  r('GET /feed/settings', ALLOW, ALLOW, ALLOW),
  r('PUT /feed/settings', NOT_A_MEMBER, ALLOW, ALLOW, {}),
  r('GET /feed/posts/:id', ALLOW, ALLOW, ALLOW),
  r('POST /feed/posts/:id/hide', ALLOW, ALLOW, ALLOW),
  r('POST /feed/posts/:id/show', ALLOW, ALLOW, ALLOW),
  r('DELETE /feed/posts/:id', ALLOW, GUARD, GUARD),
  // Reactions, comments and reports: members only (the seeded admin has no profile); everyone
  // reads them; only admins dismiss reports.
  r('PUT /feed/posts/:id/reaction', NOT_A_MEMBER, ALLOW, ALLOW, {
    type: 'LIKE',
  }),
  r('DELETE /feed/posts/:id/reaction', NOT_A_MEMBER, ALLOW, ALLOW),
  r('GET /feed/posts/:id/reactions', ALLOW, ALLOW, ALLOW),
  r('GET /feed/posts/:id/comments', ALLOW, ALLOW, ALLOW),
  r('POST /feed/posts/:id/comments', NOT_A_MEMBER, ALLOW, ALLOW, {
    body: 'Hi',
  }),
  r('PATCH /feed/comments/:id', ALLOW, ALLOW, ALLOW, { body: 'Hi' }),
  r('DELETE /feed/comments/:id', ALLOW, ALLOW, ALLOW),
  r('POST /feed/posts/:id/report', NOT_A_MEMBER, ALLOW, ALLOW),
  r('POST /feed/comments/:id/report', NOT_A_MEMBER, ALLOW, ALLOW),
  r('POST /feed/reports/dismiss', ALLOW, GUARD, GUARD, {
    postId: RANDOM_RESULT_ID,
  }),
  r('GET /members/:accountId', ALLOW, ALLOW, ALLOW),
  // Friends: members only (the seeded admin has no profile); anyone may ask the request count.
  r('GET /friends', NOT_A_MEMBER, ALLOW, ALLOW),
  r('GET /friends/requests/count', ALLOW, ALLOW, ALLOW),
  r('GET /friends/directory', NOT_A_MEMBER, ALLOW, ALLOW),
  r('GET /friends/suggestions', NOT_A_MEMBER, ALLOW, ALLOW),
  r('POST /friends/suggestions/:accountId/dismiss', NOT_A_MEMBER, ALLOW, ALLOW),
  r('POST /friends/requests', NOT_A_MEMBER, ALLOW, ALLOW, {
    accountId: RANDOM_RESULT_ID,
  }),
  r('DELETE /friends/requests/:accountId', NOT_A_MEMBER, ALLOW, ALLOW),
  r('POST /friends/requests/:accountId/accept', NOT_A_MEMBER, ALLOW, ALLOW),
  r('POST /friends/requests/:accountId/decline', NOT_A_MEMBER, ALLOW, ALLOW),
  r('GET /friends/blocks', NOT_A_MEMBER, ALLOW, ALLOW),
  r('PUT /friends/blocks/:accountId', NOT_A_MEMBER, ALLOW, ALLOW),
  r('DELETE /friends/blocks/:accountId', NOT_A_MEMBER, ALLOW, ALLOW),
  r('DELETE /friends/:accountId', NOT_A_MEMBER, ALLOW, ALLOW),
  // Badges: a trainee's own; staff read a trainee's.
  r('GET /badges/me', GUARD, GUARD, ALLOW),
  r('POST /badges/me/claim-all', GUARD, GUARD, ALLOW),
  r('POST /badges/me/:id/claim', GUARD, GUARD, ALLOW),
  r('POST /badges/me/:id/share', GUARD, GUARD, ALLOW),
  r('GET /badges/me/:id/image', GUARD, GUARD, ALLOW),
  r('GET /badges/trainees/:traineeId', ALLOW, ALLOW, GUARD),
  // The admin's: achievements, months' rules and artwork.
  r('GET /badges', ALLOW, GUARD, GUARD),
  r('POST /badges/achievements', ALLOW, GUARD, GUARD),
  r('PATCH /badges/achievements/:id', ALLOW, GUARD, GUARD),
  r('DELETE /badges/achievements/:id', ALLOW, GUARD, GUARD),
  r('PATCH /badges/months/:id', ALLOW, GUARD, GUARD),
  r('PATCH /badges/years/:id', ALLOW, GUARD, GUARD),
  r('POST /badges/special', ALLOW, GUARD, GUARD),
  r('GET /badges/special/:id', ALLOW, GUARD, GUARD),
  r('PATCH /badges/special/:id', ALLOW, GUARD, GUARD),
  r('DELETE /badges/special/:id', ALLOW, GUARD, GUARD),
  r('POST /badges/special/:id/awards', ALLOW, GUARD, GUARD),
  r('DELETE /badges/awards/:id', ALLOW, GUARD, GUARD),
  r('PUT /badges/:id/image', ALLOW, GUARD, GUARD),
  r('DELETE /badges/:id/image', ALLOW, GUARD, GUARD),
  r('PUT /badges/:id/levels/:level/image', ALLOW, GUARD, GUARD),
  r('DELETE /badges/:id/levels/:level/image', ALLOW, GUARD, GUARD),

  // First-login setup: trainees and trainers, always their own (already set up here: 409).
  r('GET /account-setup', GUARD, ALLOW, ALLOW),
  r('POST /account-setup', GUARD, ALLOW, ALLOW),

  r('GET /plans', ALLOW, ALLOW, ALLOW),
  r('GET /plans/:id', ALLOW, ALLOW, ALLOW),
  r('POST /plans', ALLOW, ALLOW, GUARD),
  r('PATCH /plans/:id', ALLOW, ALLOW, GUARD),
  r('DELETE /plans/:id', ALLOW, ALLOW, GUARD),

  // No class-level @Roles on the trainers controller (TRP-04).
  r('GET /trainers', ALLOW, ALLOW, ALLOW),
  r('GET /trainers/:id', ALLOW, ALLOW, ALLOW),
  r('POST /trainers', ALLOW, GUARD, GUARD),
  r('PATCH /trainers/:id', ALLOW, GUARD, GUARD),
  r('DELETE /trainers/:id', ALLOW, GUARD, GUARD),
  r('POST /trainers/:id/restore', ALLOW, GUARD, GUARD),
  r('GET /trainers/:id/assignments', ALLOW, GUARD, GUARD),

  r('GET /trainees', ALLOW, ALLOW, GUARD),
  r('POST /trainees', ALLOW, ALLOW, GUARD),
  r('GET /trainees/:id', ALLOW, ALLOW, GUARD),
  r('PATCH /trainees/:id', ALLOW, ALLOW, GUARD),
  r('DELETE /trainees/:id', ALLOW, GUARD, GUARD),
  r('POST /trainees/:id/restore', ALLOW, GUARD, GUARD),
  r('GET /trainees/:id/overview', ALLOW, ALLOW, GUARD),
  // Handler roles override the class roles: TRAINEE only (TRN-09).
  r('GET /trainees/me/training-insights', GUARD, GUARD, ALLOW),
  // TRAINEE only, their own year (TRN-10).
  r('GET /trainees/me/year-in-review', GUARD, GUARD, ALLOW),

  r('POST /trainees/:traineeId/subscriptions', ALLOW, ALLOW, GUARD),
  r('POST /trainees/:traineeId/subscriptions/preview', ALLOW, ALLOW, GUARD),
  r('GET /trainees/:traineeId/subscriptions', ALLOW, ALLOW, OWN_SUBSCRIPTIONS),
  r('DELETE /subscriptions/:id', ALLOW, ALLOW, GUARD),
  r('GET /subscription-renewals', ALLOW, ALLOW, GUARD),

  r('POST /attendance', ALLOW, ALLOW, GUARD),
  r('POST /attendance/batch', ALLOW, ALLOW, GUARD),
  r('POST /attendance/batch/preview', ALLOW, ALLOW, GUARD),
  r('GET /attendance/dates', ALLOW, ALLOW, GUARD),
  r('GET /attendance/sessions', ALLOW, ALLOW, GUARD),
  r('GET /attendance/reports/inactive-trainees', ALLOW, ALLOW, GUARD),
  r('GET /attendance/reports/without-active-subscription', ALLOW, ALLOW, GUARD),
  r('GET /attendance/trainees/:traineeId', ALLOW, ALLOW, OWN_TRAININGS),
  r('GET /attendance/trainees/:traineeId/paid', ALLOW, ALLOW, OWN_TRAININGS),
  r('GET /attendance/trainees/:traineeId/unpaid', ALLOW, ALLOW, OWN_TRAININGS),
  r('DELETE /attendance/:id', ALLOW, ALLOW, GUARD),

  r('GET /cash-register', ALLOW, GUARD, GUARD),
  r('POST /cash-register/transactions/manual', ALLOW, GUARD, GUARD),

  r('GET /settlements', ALLOW, ALLOW, GUARD),
  r('POST /settlements/create-due', ALLOW, GUARD, GUARD),
  r('GET /settlements/:id', ALLOW, ALLOW, GUARD),
  r(
    'POST /settlements/:id/finalize',
    ALLOW,
    { handler: 'TRAINER cannot finalize settlement reports' },
    GUARD,
  ),
  r('GET /settlements/:id/allocations', ALLOW, ALLOW, GUARD),

  ...['gym-locations', 'gym-subscriptions', 'training-times'].flatMap((res) => [
    r(`GET /${res}`, ALLOW, ALLOW, GUARD),
    r(`POST /${res}`, ALLOW, ALLOW, GUARD),
    r(`GET /${res}/:id`, ALLOW, ALLOW, GUARD),
    r(`PATCH /${res}/:id`, ALLOW, ALLOW, GUARD),
    r(`DELETE /${res}/:id`, ALLOW, ALLOW, GUARD),
  ]),

  // Media library (article images): ADMIN only in the MVP.
  r('POST /media', ALLOW, GUARD, GUARD),
  r('GET /media', ALLOW, GUARD, GUARD),
  r('GET /media/:id', ALLOW, GUARD, GUARD),
  r('PATCH /media/:id', ALLOW, GUARD, GUARD),

  // Article categories (back office): ADMIN only in the MVP.
  r('GET /article-categories', ALLOW, GUARD, GUARD),
  r('POST /article-categories', ALLOW, GUARD, GUARD),
  r('GET /article-categories/:id', ALLOW, GUARD, GUARD),
  r('PATCH /article-categories/:id', ALLOW, GUARD, GUARD),
  r('DELETE /article-categories/:id', ALLOW, GUARD, GUARD),

  // Articles (back office): ADMIN only in the MVP.
  r('GET /articles', ALLOW, GUARD, GUARD),
  r('POST /articles', ALLOW, GUARD, GUARD),
  r('GET /articles/:id', ALLOW, GUARD, GUARD),
  r('PATCH /articles/:id/draft', ALLOW, GUARD, GUARD),
  r('POST /articles/:id/publish', ALLOW, GUARD, GUARD),
  r('POST /articles/:id/unpublish', ALLOW, GUARD, GUARD),
  r('POST /articles/:id/discard-draft', ALLOW, GUARD, GUARD),
  r('POST /articles/:id/preview-token', ALLOW, GUARD, GUARD),
  r('DELETE /articles/:id', ALLOW, GUARD, GUARD),

  // Exercises and workouts: staff only; trainees don't see workouts yet.
  r('GET /exercises', ALLOW, ALLOW, ALLOW),
  r('POST /exercises', ALLOW, ALLOW, GUARD),
  r('GET /exercises/:id', ALLOW, ALLOW, ALLOW),
  r('PATCH /exercises/:id', ALLOW, ALLOW, GUARD),
  r('DELETE /exercises/:id', ALLOW, ALLOW, GUARD),
  r('POST /exercises/:id/aliases', ALLOW, ALLOW, GUARD),
  r('GET /workouts', ALLOW, ALLOW, GUARD),
  r('POST /workouts', ALLOW, ALLOW, GUARD),
  r('POST /workouts/import-pdf', ALLOW, ALLOW, GUARD),
  r('GET /workouts/source-pdfs/:id', ALLOW, ALLOW, GUARD),
  r('GET /workouts/:id', ALLOW, ALLOW, GUARD),
  r('PATCH /workouts/:id', ALLOW, ALLOW, GUARD),
  r('DELETE /workouts/:id', ALLOW, ALLOW, GUARD),

  // Benchmarks and heavy lifts: everyone reads them and their leaderboards; staff change them.
  r('GET /benchmarks', ALLOW, ALLOW, ALLOW),
  r('POST /benchmarks', ALLOW, ALLOW, GUARD),
  r('GET /benchmarks/:id', ALLOW, ALLOW, ALLOW),
  r('GET /benchmarks/:id/leaderboard', ALLOW, ALLOW, ALLOW),
  r('PATCH /benchmarks/:id', ALLOW, ALLOW, GUARD),
  r('DELETE /benchmarks/:id', ALLOW, ALLOW, GUARD),
  r('GET /leaderboards', ALLOW, ALLOW, ALLOW),
  // Results: everyone's own (from the token); an admin without a profile has none, but deletes any.
  r('GET /benchmark-results/mine', NO_RESULTS, ALLOW, ALLOW),
  r('POST /benchmark-results', NO_RESULTS, ALLOW, ALLOW, {
    benchmarkId: RANDOM_RESULT_ID,
    performedOn: '2026-01-01',
    timeSeconds: 100,
  }),
  r('GET /benchmark-results/:id', NO_RESULTS, ALLOW, ALLOW),
  r('PATCH /benchmark-results/:id', NO_RESULTS, ALLOW, ALLOW),
  r('DELETE /benchmark-results/:id', ALLOW, ALLOW, ALLOW),

  // Weekly schedules: trainers read a gym template, only admins change it; weeks are staff's.
  r('GET /schedule-templates/:gymId', ALLOW, ALLOW, GUARD),
  r('POST /schedule-templates/:gymId/slots', ALLOW, GUARD, GUARD),
  r('PATCH /schedule-templates/slots/:id', ALLOW, GUARD, GUARD),
  r('DELETE /schedule-templates/slots/:id', ALLOW, GUARD, GUARD),
  r('GET /schedules', ALLOW, ALLOW, GUARD),
  r('POST /schedules', ALLOW, ALLOW, GUARD),
  r('POST /schedules/:weekId/publish', ALLOW, ALLOW, GUARD),
  r('DELETE /schedules/:weekId', ALLOW, ALLOW, GUARD),
  r('POST /schedules/:weekId/slots', ALLOW, ALLOW, GUARD),
  r('GET /schedules/slots', ALLOW, ALLOW, GUARD),
  r('GET /schedules/slots/:id', ALLOW, ALLOW, GUARD),
  r('PATCH /schedules/slots/:id', ALLOW, ALLOW, GUARD),
  r('DELETE /schedules/slots/:id', ALLOW, ALLOW, GUARD),
  // Bookings: trainees only, always their own (the id comes from their token).
  r('GET /bookings/gyms', GUARD, GUARD, ALLOW),
  r('GET /bookings/schedule', GUARD, GUARD, ALLOW),
  r('GET /bookings/trainings', GUARD, GUARD, ALLOW),
  r('GET /bookings/trainings/:slotId', GUARD, GUARD, ALLOW),
  r('POST /bookings', GUARD, GUARD, ALLOW),
  r('DELETE /bookings/:slotId', GUARD, GUARD, ALLOW),
  // A booked training's calendar file: no login, its signed token is the key.
  r('GET /bookings/calendar.ics', PUBLIC, PUBLIC, PUBLIC),

  // The public site (theindex-web): published content, and the draft preview behind its token.
  r('GET /public/articles', PUBLIC, PUBLIC, PUBLIC),
  r('GET /public/articles/:slug', PUBLIC, PUBLIC, PUBLIC),
  r('GET /public/article-categories', PUBLIC, PUBLIC, PUBLIC),
  r('GET /public/article-categories/:slug', PUBLIC, PUBLIC, PUBLIC),
  r('GET /public/sitemap', PUBLIC, PUBLIC, PUBLIC),
  r('GET /public/preview', PUBLIC, PUBLIC, PUBLIC),
];

/** A well-formed UUID that matches no row, so allowed calls can't mutate. */
const RANDOM_ID = '7d1d0b8e-3c5a-4f7e-9a8b-0c1d2e3f4a5b';

function apiPath(route: string): string {
  const path = route.split(' ')[1];
  return path === '/' ? '/api' : `/api${path}`;
}

/** Fills route params: `:profileType` -> 'trainer', every id -> `id`. */
function concretePath(route: string, id: string): string {
  return apiPath(route)
    .replace(':profileType', 'trainer')
    .replace(/:[A-Za-z]+/g, id);
}

describe('AUTH-11 role matrix (e2e)', () => {
  const ctx = setupE2eSuite();

  async function call(row: Row, path: string, token?: string) {
    const c = ctx();
    const method = row.route.split(' ')[0].toLowerCase() as
      'get' | 'post' | 'put' | 'patch' | 'delete';
    let req = c.http()[method](path);
    if (token) req = req.set('Authorization', `Bearer ${token}`);
    if (row.body) req = req.send(row.body);
    return req;
  }

  it('AUTH-11 the matrix has exactly one row per registered route', () => {
    const registered = ctx().registeredRoutes().sort();
    const rows = MATRIX.map(
      (row) => `${row.route.split(' ')[0]} ${apiPath(row.route)}`,
    ).sort();

    expect(rows).toEqual(registered);
    expect(new Set(rows).size).toBe(rows.length);
  });

  it('AUTH-11 anonymous -> 401 on every non-public route, never 401/403 on public ones', async () => {
    const mismatches: string[] = [];
    for (const row of MATRIX) {
      const res = await call(row, concretePath(row.route, RANDOM_ID));
      if (row.ADMIN === PUBLIC) {
        if ([401, 403].includes(res.status)) {
          mismatches.push(`${row.route}: public but got ${res.status}`);
        }
      } else if (res.status !== 401) {
        mismatches.push(`${row.route}: expected 401, got ${res.status}`);
      }
    }
    expect(mismatches).toEqual([]);
  });

  it.each(['ADMIN', 'TRAINER', 'TRAINEE'] as const)(
    'AUTH-11 %s gets exactly the access in Appendix A',
    async (role) => {
      const c = ctx();
      const trainee = await c.trainee('Matrix Trainee');
      const token =
        role === 'ADMIN'
          ? await c.loginAsAdmin()
          : role === 'TRAINER'
            ? await c.provisionAndLogin('trainer', (await c.trainer()).id)
            : await c.provisionAndLogin('trainee', trainee.id);
      const ownIds = {
        account: String(jwtPayload(token).sub),
        trainee: trainee.id,
      };

      const mismatches: string[] = [];
      const check = async (
        row: Row,
        id: string,
        expected: 'NOT_DENIED' | 'GUARD' | { message: string },
        label = '',
      ) => {
        const res = await call(row, concretePath(row.route, id), token);
        const where = `${row.route}${label}`;
        if (expected === 'NOT_DENIED') {
          if ([401, 403].includes(res.status)) {
            mismatches.push(
              `${where}: expected access, got ${res.status} ${JSON.stringify(messageOf(res.body))}`,
            );
          }
          return;
        }
        const message =
          expected === 'GUARD' ? 'Forbidden resource' : expected.message;
        if (res.status !== 403 || messageOf(res.body) !== message) {
          mismatches.push(
            `${where}: expected 403 "${message}", got ${res.status} ${JSON.stringify(messageOf(res.body))}`,
          );
        }
      };

      for (const row of MATRIX) {
        const access = row[role];
        if (access === PUBLIC || access === ALLOW) {
          await check(row, RANDOM_ID, 'NOT_DENIED');
        } else if (access === GUARD) {
          await check(row, RANDOM_ID, 'GUARD');
        } else if ('handler' in access) {
          await check(row, RANDOM_ID, { message: access.handler });
        } else {
          await check(row, ownIds[access.ownKind], 'NOT_DENIED', ' (own id)');
          await check(row, RANDOM_ID, { message: access.own }, ' (other id)');
        }
      }

      expect(mismatches).toEqual([]);
    },
    30_000,
  );
});
