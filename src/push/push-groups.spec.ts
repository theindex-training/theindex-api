import { AccountRole } from '../common/enums/account-role.enum';
import { AccountStatus } from '../common/enums/account-status.enum';
import { NotificationType } from '../notifications/notification-type.enum';
import {
  applicableGroups,
  DEFAULT_GROUPS,
  GROUP_OF_TYPE,
  groupEnabled,
  PushGroup,
} from './push-groups';

const account = (
  role: AccountRole,
  profiles: { trainee?: boolean; trainer?: boolean } = {},
) => ({
  role,
  status: AccountStatus.ACTIVE,
  traineeProfileId: profiles.trainee ? 'trainee-1' : null,
  trainerProfileId: profiles.trainer ? 'trainer-1' : null,
});

describe('push groups', () => {
  it('puts every notification type in a group', () => {
    for (const type of Object.values(NotificationType)) {
      expect(GROUP_OF_TYPE[type]).toBeDefined();
    }
  });

  it('starts with every group on except reactions', () => {
    const off = Object.entries(DEFAULT_GROUPS)
      .filter(([, on]) => !on)
      .map(([group]) => group);
    expect(off).toEqual([PushGroup.REACTIONS]);
  });

  describe('applicableGroups', () => {
    it('gives a trainee their own groups and the feed member groups', () => {
      expect(
        applicableGroups(account(AccountRole.TRAINEE, { trainee: true })),
      ).toEqual([
        PushGroup.TRAININGS,
        PushGroup.SUBSCRIPTION,
        PushGroup.BADGES,
        PushGroup.CHALLENGE,
        PushGroup.FRIENDS,
        PushGroup.COMMENTS,
        PushGroup.REACTIONS,
        PushGroup.FEEDBACK,
      ]);
    });

    it('gives a trainer the feed member groups and feedback', () => {
      expect(
        applicableGroups(account(AccountRole.TRAINER, { trainer: true })),
      ).toEqual([
        PushGroup.FRIENDS,
        PushGroup.COMMENTS,
        PushGroup.REACTIONS,
        PushGroup.FEEDBACK,
      ]);
    });

    it('gives an admin without a profile the admin groups and feedback', () => {
      expect(applicableGroups(account(AccountRole.ADMIN))).toEqual([
        PushGroup.ACCOUNTS,
        PushGroup.SETTLEMENTS,
        PushGroup.REPORTS,
        PushGroup.FEEDBACK,
      ]);
    });

    it('gives an admin with a trainer profile the member and admin groups', () => {
      expect(
        applicableGroups(account(AccountRole.ADMIN, { trainer: true })),
      ).toEqual([
        PushGroup.FRIENDS,
        PushGroup.COMMENTS,
        PushGroup.REACTIONS,
        PushGroup.ACCOUNTS,
        PushGroup.SETTLEMENTS,
        PushGroup.REPORTS,
        PushGroup.FEEDBACK,
      ]);
    });
  });

  describe('groupEnabled', () => {
    it('uses the default for a group the person never set', () => {
      expect(groupEnabled({}, PushGroup.BADGES)).toBe(true);
      expect(groupEnabled(null, PushGroup.REACTIONS)).toBe(false);
    });

    it('uses the stored choice when there is one', () => {
      expect(groupEnabled({ BADGES: false }, PushGroup.BADGES)).toBe(false);
      expect(groupEnabled({ REACTIONS: true }, PushGroup.REACTIONS)).toBe(true);
    });
  });
});
