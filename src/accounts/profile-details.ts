import { BadRequestException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import {
  normalizePhone,
  optionalText,
  socialLinksPatch,
} from '../common/utils/contact.util';
import { GymLocationEntity } from '../gym-locations/gym-location.entity';
import { homeGymId } from '../gym-locations/home-gym.util';
import { GymSubscriptionEntity } from '../gym-subscriptions/gym-subscription.entity';
import { activeGymSubscriptionId } from '../gym-subscriptions/gym-subscription.util';
import { TraineeProfileEntity } from '../trainee-profiles/trainee-profile.entity';
import { TrainerProfileEntity } from '../trainer-profiles/trainer-profile.entity';
import type { ProfileType } from './account-view';

/** What connecting an account writes on a profile. */
export type ProfileDetails = {
  name: string;
  nickname: string | null;
  phone: string | null;
  /** Trainees only; always null for trainers. */
  gymSubscriptionId: string | null;
  /** A trainee's preferred gym or a trainer's primary gym. */
  homeGymId: string | null;
  instagram: string | null;
  facebook: string | null;
  tiktok: string | null;
};

/** The details as sent: the name always, a field left out keeps its value. */
export type ProfileDetailsChange = Pick<ProfileDetails, 'name'> &
  Partial<ProfileDetails>;

/**
 * The profile as it was right before the account was connected to it, kept on the account so a
 * wrong connection can be undone: connecting overwrites the profile's details. `details` is null
 * when the connection created the profile (there is nothing to go back to).
 */
export type ProfileBeforeLink = {
  profileType: ProfileType;
  profileId: string;
  details: ProfileDetails | null;
  /**
   * After a correction: the ids of what the person did on the wrong profile, moved here with them.
   * It is older than this connection, and theirs all the same if it has to be corrected again.
   */
  moved?: string[];
};

type Profile = TraineeProfileEntity | TrainerProfileEntity;

const isTrainee = (profile: Profile): profile is TraineeProfileEntity =>
  profile instanceof TraineeProfileEntity;

export function profileDetails(profile: Profile): ProfileDetails {
  return {
    name: profile.name,
    nickname: profile.nickname,
    phone: profile.phone,
    gymSubscriptionId: isTrainee(profile) ? profile.gymSubscriptionId : null,
    homeGymId: isTrainee(profile)
      ? profile.preferredGymId
      : profile.primaryGymId,
    instagram: profile.instagram,
    facebook: profile.facebook,
    tiktok: profile.tiktok,
  };
}

/**
 * Puts the sent details on the profile (not saved yet). A gym or gym subscription must be active,
 * unless it is one of `kept` (what the profile has or had): going back to it is no new choice.
 */
export async function applyProfileDetails(
  m: EntityManager,
  profile: Profile,
  change: ProfileDetailsChange,
  kept: ProfileDetails[] = [],
): Promise<void> {
  if (!isTrainee(profile) && change.gymSubscriptionId) {
    throw new BadRequestException('Trainers have no gym subscription');
  }
  profile.name = change.name.trim();
  const nickname = optionalText(change.nickname);
  if (nickname !== undefined) profile.nickname = nickname;
  if (change.phone !== undefined) {
    profile.phone = change.phone === null ? null : normalizePhone(change.phone);
  }

  if (isTrainee(profile)) {
    const card = change.gymSubscriptionId;
    const isKept =
      !!card &&
      kept.some((k) => k.gymSubscriptionId === card) &&
      (await m.existsBy(GymSubscriptionEntity, { id: card }));
    const cardId = isKept ? card : await activeGymSubscriptionId(m, card);
    if (cardId !== undefined) profile.gymSubscriptionId = cardId;
  }

  const gym = change.homeGymId;
  const isKeptGym =
    !!gym &&
    kept.some((k) => k.homeGymId === gym) &&
    (await m.existsBy(GymLocationEntity, { id: gym }));
  const gymId = isKeptGym ? gym : await homeGymId(m, gym);
  if (gymId !== undefined) {
    if (isTrainee(profile)) profile.preferredGymId = gymId;
    else profile.primaryGymId = gymId;
  }

  Object.assign(profile, socialLinksPatch(change));
}
