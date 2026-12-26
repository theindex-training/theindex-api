import type { EntityManager } from 'typeorm';

/**
 * A deleted profile's account can't sign in. Trainee and trainer profiles are only ever deleted
 * softly (`isActive` false: hidden, with everything recorded for them kept), and their account
 * stays connected but blocked (`status` DISABLED), so restoring the profile undoes both.
 * `accounts.blockedWithProfile` remembers that the deletion blocked it: an account staff had
 * blocked before stays blocked when the profile is restored. Admins are never blocked this way.
 */

/**
 * Blocks the accounts connected to a deleted profile (only `profileId`'s when given). Safe to
 * repeat. Returns how many were blocked.
 */
export async function blockAccountsOfDeletedProfiles(
  m: EntityManager,
  profileId: string | null = null,
): Promise<number> {
  const [, blocked] = await m.query<[unknown, number]>(
    `UPDATE accounts a
        SET status = 'DISABLED', "blockedWithProfile" = true, "updatedAt" = now()
      WHERE a.status = 'ACTIVE' AND a.role <> 'ADMIN'
        AND ($1::uuid IS NULL OR $1::uuid IN (a."traineeProfileId", a."trainerProfileId"))
        AND (EXISTS (SELECT 1 FROM trainee_profiles p
                      WHERE p.id = a."traineeProfileId" AND NOT p."isActive")
          OR EXISTS (SELECT 1 FROM trainer_profiles p
                      WHERE p.id = a."trainerProfileId" AND NOT p."isActive"))`,
    [profileId],
  );
  return blocked;
}

/** The profile is back: its account can sign in again, unless staff had blocked it themselves. */
export async function unblockAccountOfProfile(
  m: EntityManager,
  profileId: string,
): Promise<void> {
  await m.query(
    `UPDATE accounts
        SET status = 'ACTIVE', "blockedWithProfile" = false, "updatedAt" = now()
      WHERE "blockedWithProfile"
        AND $1::uuid IN ("traineeProfileId", "trainerProfileId")`,
    [profileId],
  );
}
