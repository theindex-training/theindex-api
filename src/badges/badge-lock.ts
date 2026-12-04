import { EntityManager } from 'typeorm';

/**
 * Holds the trainee's badges lock for the rest of the transaction: evaluating, claiming, awarding
 * and taking back a special badge, and sharing one, one at a time per trainee.
 */
export async function lockTrainee(
  m: EntityManager,
  traineeId: string,
): Promise<void> {
  await m.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
    `badges:${traineeId}`,
  ]);
}
