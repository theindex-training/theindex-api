import { NotificationType } from '../notifications/notification-type.enum';
import { PUSH_LANGS, pushText, testPushText } from './push-texts';

describe('pushText', () => {
  it('writes every type in both languages with a title', () => {
    for (const type of Object.values(NotificationType)) {
      for (const lang of PUSH_LANGS) {
        expect(pushText(type, {}, lang).title).not.toBe('');
      }
    }
  });

  it('writes attendance with the training and what is left on a card', () => {
    const params = {
      trainedAt: '2026-12-08T16:30:00Z',
      gymName: 'Lozenets',
      trainerName: 'Ivan',
      paymentStatus: 'PAID',
      level: 'LOW',
      subscriptionType: 'PUNCH',
      creditsLeft: 2,
    };
    expect(
      pushText(NotificationType.ATTENDANCE_REGISTERED, params, 'en'),
    ).toEqual({
      title: 'Attendance registered',
      body: '8 December, 18:30 · Lozenets · Ivan\n2 trainings left on your card. Time to renew soon.',
    });
    expect(
      pushText(NotificationType.ATTENDANCE_REGISTERED, params, 'bg'),
    ).toEqual({
      title: 'Отбелязано присъствие',
      body: '8 декември, 18:30 · Lozenets · Ivan\nОстават 2 тренировки по картата ви. Време е скоро да подновите.',
    });
  });

  it('shows a pass by its last day, not its exclusive end', () => {
    const params = {
      planTitle: 'Monthly',
      endsAt: '2026-12-22T22:00:00Z', // Dec 23 00:00 in Sofia
    };
    expect(
      pushText(NotificationType.SUBSCRIPTION_ENDING, params, 'en').body,
    ).toBe(
      'Monthly: the last day is 22 December. Renew at the gym to keep training.',
    );
  });

  it('names a month challenge by its month', () => {
    expect(
      pushText(
        NotificationType.MONTHLY_CHALLENGE_STARTED,
        { year: 2027, month: 1, goal: 'TRAININGS', target: 12 },
        'en',
      ),
    ).toEqual({
      title: 'The January 2027 challenge is on',
      body: 'Your target: 12 trainings this month.',
    });
    expect(
      pushText(
        NotificationType.MONTHLY_CHALLENGE_STARTED,
        { year: 2027, month: 1, goal: 'TRAININGS', target: 1 },
        'bg',
      ),
    ).toEqual({
      title: 'Предизвикателството за януари 2027 започна',
      body: 'Твоята цел: 1 тренировка този месец.',
    });
  });

  it('writes an achievement level with its material and threshold', () => {
    expect(
      pushText(
        NotificationType.BADGE_EARNED,
        {
          kind: 'ACHIEVEMENT',
          name: 'The Grind',
          material: 'BRONZE',
          measure: 'TRAININGS',
          threshold: 50,
        },
        'en',
      ),
    ).toEqual({
      title: 'New badge: The Grind',
      body: 'Bronze · 50 trainings\nOpen Badges to claim it.',
    });
  });

  it('counts the others who reacted, with the Bulgarian plural verb', () => {
    const params = {
      postType: 'RECORD',
      benchmark: 'Fran',
      latestName: 'Maria',
      count: 5,
    };
    expect(pushText(NotificationType.FEED_REACTIONS, params, 'en')).toEqual({
      title: 'Maria and 4 others reacted to your post',
      body: 'Your personal best in Fran',
    });
    expect(pushText(NotificationType.FEED_REACTIONS, params, 'bg').title).toBe(
      'Maria и още 4 реагираха на публикацията ви',
    );
    expect(
      pushText(NotificationType.FEED_REACTIONS, { ...params, count: 1 }, 'bg')
        .title,
    ).toBe('Maria реагира на публикацията ви');
  });

  it('quotes a comment in the language’s quotation marks', () => {
    const params = {
      relation: 'REPLY',
      latestName: 'Ana',
      count: 1,
      excerpt: 'Well done',
    };
    expect(pushText(NotificationType.FEED_COMMENTS, params, 'en')).toEqual({
      title: 'Ana replied to your comment',
      body: '“Well done”',
    });
    expect(pushText(NotificationType.FEED_COMMENTS, params, 'bg').body).toBe(
      '„Well done“',
    );
  });

  it('says what feedback an admin got, and what became of it to its sender', () => {
    const sent = {
      category: 'FEATURE_REQUEST',
      name: 'Ana Ivanova',
      excerpt: 'A dark logo',
    };
    expect(pushText(NotificationType.FEEDBACK_SUBMITTED, sent, 'en')).toEqual({
      title: 'New feedback: Feature request',
      body: 'From Ana Ivanova\n“A dark logo”',
    });
    expect(pushText(NotificationType.FEEDBACK_SUBMITTED, sent, 'bg')).toEqual({
      title: 'Нова обратна връзка: Предложение',
      body: 'От Ana Ivanova\n„A dark logo“',
    });
    expect(
      pushText(
        NotificationType.FEEDBACK_CLOSED,
        { status: 'ADDRESSED', excerpt: 'A dark logo', reply: 'It is in' },
        'en',
      ),
    ).toEqual({
      title: 'Your feedback was addressed',
      body: '“A dark logo”\nReply: It is in',
    });
    expect(
      pushText(
        NotificationType.FEEDBACK_CLOSED,
        { status: 'DECLINED', excerpt: 'A dark logo', reply: null },
        'bg',
      ),
    ).toEqual({
      title: 'Обратната ви връзка е отказана',
      body: '„A dark logo“',
    });
  });

  it('falls back to a plain title for an unknown type', () => {
    expect(pushText('SOMETHING_NEW', null, 'en')).toEqual({
      title: 'Notification',
      body: '',
    });
  });

  it('has a test push in both languages', () => {
    expect(testPushText('en').title).toBe('Notifications work');
    expect(testPushText('bg').title).toBe('Известията работят');
  });
});
