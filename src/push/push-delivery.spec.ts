import { NotificationType } from '../notifications/notification-type.enum';
import { pushDecision, PUSH_REPEAT_MS } from './push-delivery';

const noon = new Date('2026-12-08T10:00:00Z'); // 12:00 in Sofia
const settings = {
  groups: {},
  quiet: { enabled: true, start: '22:00', end: '07:00' },
};
const fresh = { type: NotificationType.BADGE_EARNED, pushedAt: null };

describe('pushDecision', () => {
  it('sends a notification of a group that is on, outside quiet hours', () => {
    expect(pushDecision(fresh, settings, noon)).toBe('SEND');
  });

  it('skips a group that is off, by default or by choice', () => {
    expect(
      pushDecision(
        { type: NotificationType.FEED_REACTIONS, pushedAt: null },
        settings,
        noon,
      ),
    ).toBe('SKIP');
    expect(
      pushDecision(fresh, { ...settings, groups: { BADGES: false } }, noon),
    ).toBe('SKIP');
  });

  it('skips a type that is not pushed', () => {
    expect(
      pushDecision({ type: 'SOMETHING_NEW', pushedAt: null }, settings, noon),
    ).toBe('SKIP');
  });

  it('waits during quiet hours', () => {
    expect(
      pushDecision(fresh, settings, new Date('2026-12-08T21:00:00Z')),
    ).toBe('WAIT');
  });

  it('waits when the notification buzzed less than 15 minutes ago', () => {
    const recently = new Date(noon.getTime() - PUSH_REPEAT_MS + 1000);
    const earlier = new Date(noon.getTime() - PUSH_REPEAT_MS);
    expect(pushDecision({ ...fresh, pushedAt: recently }, settings, noon)).toBe(
      'WAIT',
    );
    expect(pushDecision({ ...fresh, pushedAt: earlier }, settings, noon)).toBe(
      'SEND',
    );
  });
});
