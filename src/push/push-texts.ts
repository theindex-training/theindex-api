import { NotificationType } from '../notifications/notification-type.enum';

/**
 * A push notification's text (pure), in the language its device subscribed with. In the app the
 * front writes each notification's text from its `params` (theindex-front `notification-view.ts`,
 * `notifications.types.*`); a push must arrive ready to show, so the API writes the same words
 * here. Keep the two in step when a type's text changes.
 */
export type PushLang = 'bg' | 'en';
export const PUSH_LANGS: PushLang[] = ['bg', 'en'];

export interface PushText {
  title: string;
  body: string;
}

type Params = Record<string, unknown>;

const str = (value: unknown): string =>
  typeof value === 'string' ? value : '';
const num = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

/** Both languages count with one / other: "1 тренировка", "2 тренировки". */
const plural = (n: number, one: string, other: string): string =>
  (n === 1 ? one : other).replace('#', String(n));

const LOCALE: Record<PushLang, string> = { bg: 'bg-BG', en: 'en-GB' };

const formatter = (lang: PushLang, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat(LOCALE[lang], {
    timeZone: 'Europe/Sofia',
    ...options,
  });

const validDate = (value: unknown): Date | null => {
  const date = new Date(str(value));
  return str(value) && !Number.isNaN(date.getTime()) ? date : null;
};

/** "8 December" / "8 декември", the gym's day. */
function day(value: unknown, lang: PushLang): string {
  const date = validDate(value);
  return date
    ? formatter(lang, { day: 'numeric', month: 'long' }).format(date)
    : '';
}

/** "18:30", the gym's clock. */
function clock(value: unknown, lang: PushLang): string {
  const date = validDate(value);
  return date
    ? formatter(lang, {
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).format(date)
    : '';
}

/** A pass's last day: `endsAt` is exclusive (theindex-front `timePassLastDay`). */
function lastDay(endsAt: unknown, lang: PushLang): string {
  const date = validDate(endsAt);
  return date ? day(new Date(date.getTime() - 1).toISOString(), lang) : '';
}

/** "January 2027" / "януари 2027" from a notification's `year` and `month`. */
function monthName(p: Params, lang: PushLang): string {
  const year = num(p['year']);
  const month = num(p['month']);
  if (!year || !month) return '';
  return formatter(lang, { month: 'long', year: 'numeric' })
    .format(new Date(Date.UTC(year, month - 1, 15, 12)))
    .replace(/\s*г\.$/, '');
}

const quoted = (text: string, lang: PushLang): string =>
  lang === 'bg' ? `„${text}“` : `“${text}”`;

const lines = (...parts: string[]): string =>
  parts.filter((part) => part).join('\n');

const MATERIALS: Record<PushLang, Record<string, string>> = {
  en: {
    CHALK: 'Chalk',
    ROPE: 'Rope',
    RUBBER: 'Rubber',
    IRON: 'Iron',
    BRONZE: 'Bronze',
    SILVER: 'Silver',
    GOLD: 'Gold',
    DIAMOND: 'Diamond',
  },
  bg: {
    CHALK: 'Магнезий',
    ROPE: 'Въже',
    RUBBER: 'Гума',
    IRON: 'Желязо',
    BRONZE: 'Бронз',
    SILVER: 'Сребро',
    GOLD: 'Злато',
    DIAMOND: 'Диамант',
  },
};

const MEASURES: Record<PushLang, Record<string, [string, string]>> = {
  en: {
    TRAININGS: ['# training', '# trainings'],
    WEEK_STREAK: ['# week in a row', '# weeks in a row'],
    BOOKINGS_KEPT: ['# booking kept', '# bookings kept'],
    MONTHLY_WINS: ['# month won', '# months won'],
  },
  bg: {
    TRAININGS: ['# тренировка', '# тренировки'],
    WEEK_STREAK: ['# седмица поред', '# седмици поред'],
    BOOKINGS_KEPT: ['# спазена резервация', '# спазени резервации'],
    MONTHLY_WINS: ['# спечелен месец', '# спечелени месеца'],
  },
};

/** What feedback is about, [bg, en] (theindex-front `enums.feedbackCategory`). */
const FEEDBACK_CATEGORIES: Record<string, [string, string]> = {
  DEFECT: ['Проблем', 'Problem'],
  QUESTION: ['Въпрос', 'Question'],
  FEATURE_REQUEST: ['Предложение', 'Feature request'],
  OTHER: ['Друго', 'Other'],
};

/** A month's goal; older notifications (before goals) counted trainings. */
const goalOf = (p: Params): string => {
  const goal = str(p['goal']);
  return ['BOOKINGS_KEPT', 'BOOKED_SHARE', 'STEADY_WEEKS'].includes(goal)
    ? goal
    : 'TRAININGS';
};

function attendance(p: Params, lang: PushLang): PushText {
  const bg = lang === 'bg';
  const trainedAt = p['trainedAt'];
  const training = [
    [day(trainedAt, lang), clock(trainedAt, lang)].filter(Boolean).join(', '),
    str(p['gymName']),
    str(p['trainerName']),
  ]
    .filter(Boolean)
    .join(' · ');
  const level = str(p['level']);
  let left = '';
  if (level === 'UNPAID' || p['paymentStatus'] === 'UNPAID') {
    left = bg
      ? 'Неплатена: нямате абонамент, който да я покрива. Подновете в залата.'
      : 'Not paid: no subscription of yours covers it. Renew at the gym.';
  } else if (p['subscriptionType'] === 'PUNCH') {
    const credits = num(p['creditsLeft']) ?? 0;
    if (level === 'LAST' || credits === 0) {
      left = bg
        ? 'Това беше последната тренировка по картата ви. Подновете в залата преди следващата.'
        : 'That was the last training on your card. Renew at the gym before your next one.';
    } else {
      left = bg
        ? `${plural(credits, 'Остава # тренировка', 'Остават # тренировки')} по картата ви.`
        : `${plural(credits, '# training left', '# trainings left')} on your card.`;
      if (level === 'LOW') {
        left += bg ? ' Време е скоро да подновите.' : ' Time to renew soon.';
      }
    }
  } else if (p['subscriptionType'] === 'TIME') {
    const date = lastDay(p['endsAt'], lang);
    if (level === 'ENDED') {
      left = bg
        ? `На ${date} абонаментът ви изтече. Подновете в залата.`
        : `Your pass ended on ${date}. Renew at the gym.`;
    } else {
      left = bg
        ? `Абонаментът ви е валиден до ${date} включително.`
        : `Your pass runs until ${date}.`;
      if (level === 'LOW' || level === 'LAST') {
        left += bg ? ' Време е скоро да подновите.' : ' Time to renew soon.';
      }
    }
  }
  return {
    title: bg ? 'Отбелязано присъствие' : 'Attendance registered',
    body: lines(training, left),
  };
}

function sold(p: Params, lang: PushLang): PushText {
  const bg = lang === 'bg';
  const plan = str(p['planTitle']);
  let terms: string;
  if (p['subscriptionType'] === 'PUNCH') {
    const credits = num(p['credits']) ?? 0;
    const left = num(p['creditsLeft']) ?? 0;
    terms = bg
      ? `${plural(credits, '# тренировка', '# тренировки')}, ${plural(left, 'остава #', 'остават #')}.`
      : `${plural(credits, '# training', '# trainings')}, ${left} left.`;
  } else {
    const start = day(p['startsAt'], lang);
    const end = lastDay(p['endsAt'], lang);
    terms = bg
      ? `Валиден от ${start} до ${end} включително.`
      : `Valid from ${start} to ${end}.`;
  }
  const paid = num(p['paidTrainings']) ?? 0;
  const paidLine =
    paid > 0
      ? bg
        ? plural(
            paid,
            'С него е платена # неплатена тренировка.',
            'С него са платени # неплатени тренировки.',
          )
        : plural(
            paid,
            'It paid # unpaid training.',
            'It paid # unpaid trainings.',
          )
      : '';
  return {
    title: bg ? `Нов абонамент: ${plan}` : `New subscription: ${plan}`,
    body: lines(terms, paidLine),
  };
}

function badge(p: Params, lang: PushLang): PushText {
  const bg = lang === 'bg';
  const claim = bg
    ? 'Отвори „Значки“, за да я вземеш.'
    : 'Open Badges to claim it.';
  const name = str(p['name']);
  if (p['kind'] === 'MONTHLY') {
    const month = monthName(p, lang);
    return {
      title: bg
        ? `${month}: предизвикателството е спечелено`
        : `${month}: challenge won`,
      body: claim,
    };
  }
  const title = bg ? `Нова значка: ${name}` : `New badge: ${name}`;
  if (p['kind'] === 'YEARLY') {
    const year = num(p['year']) ?? '';
    return {
      title,
      body: lines(
        bg
          ? `Всяко месечно предизвикателство през ${year} е спечелено.`
          : `Every monthly challenge of ${year} won.`,
        claim,
      ),
    };
  }
  const material = MATERIALS[lang][str(p['material'])];
  const measure = MEASURES[lang][str(p['measure'])];
  const threshold = num(p['threshold']);
  const level =
    material && measure && threshold !== null
      ? `${material} · ${plural(threshold, measure[0], measure[1])}`
      : '';
  return { title, body: lines(level, claim) };
}

function challengeStarted(p: Params, lang: PushLang): PushText {
  const bg = lang === 'bg';
  const month = monthName(p, lang);
  const target = num(p['target']) ?? 0;
  const percent = num(p['percent']) ?? 0;
  const weekly = num(p['weeklyTrainings']) ?? 0;
  const goals: Record<string, string> = bg
    ? {
        TRAININGS: plural(
          target,
          'Твоята цел: # тренировка този месец.',
          'Твоята цел: # тренировки този месец.',
        ),
        BOOKINGS_KEPT: plural(
          target,
          'Твоята цел: запази и дойди на # тренировка този месец.',
          'Твоята цел: запази и дойди на # тренировки този месец.',
        ),
        BOOKED_SHARE: `Запази поне ${percent}% от тренировките си този месец, с поне ${plural(target, '# тренировка', '# тренировки')}.`,
        STEADY_WEEKS: `${plural(target, 'Твоята цел: # седмица', 'Твоята цел: # седмици')} с поне ${weekly} тренировки този месец.`,
      }
    : {
        TRAININGS: plural(
          target,
          'Your target: # training this month.',
          'Your target: # trainings this month.',
        ),
        BOOKINGS_KEPT: plural(
          target,
          'Your target: book and come to # training this month.',
          'Your target: book and come to # trainings this month.',
        ),
        BOOKED_SHARE: `Book at least ${percent}% of your trainings this month, with at least ${plural(target, '# training', '# trainings')}.`,
        STEADY_WEEKS: `${plural(target, 'Your target: # week', 'Your target: # weeks')} with at least ${weekly} trainings this month.`,
      };
  return {
    title: bg
      ? `Предизвикателството за ${month} започна`
      : `The ${month} challenge is on`,
    body: goals[goalOf(p)],
  };
}

function challengeLastWeek(p: Params, lang: PushLang): PushText {
  const bg = lang === 'bg';
  const month = monthName(p, lang);
  const days = num(p['daysLeft']) ?? 0;
  const left = Math.max(0, (num(p['target']) ?? 0) - (num(p['count']) ?? 0));
  const percent = num(p['percent']) ?? 0;
  const weekly = num(p['weeklyTrainings']) ?? 0;
  const goals: Record<string, string> = bg
    ? {
        TRAININGS: plural(
          left,
          'Още # тренировка и е твоя.',
          'Още # тренировки и е твоя.',
        ),
        BOOKINGS_KEPT: plural(
          left,
          'Още # запазена тренировка и е твоя.',
          'Още # запазени тренировки и е твоя.',
        ),
        BOOKED_SHARE: `Запазвай следващите си тренировки: ${percent}% трябва да са запазени.`,
        STEADY_WEEKS: `${plural(left, 'Още # седмица', 'Още # седмици')} с поне ${weekly} тренировки и е твоя.`,
      }
    : {
        TRAININGS: plural(
          left,
          '# more training wins it.',
          '# more trainings win it.',
        ),
        BOOKINGS_KEPT: plural(
          left,
          '# more booked training wins it.',
          '# more booked trainings win it.',
        ),
        BOOKED_SHARE: `Book your next trainings: ${percent}% need to be booked.`,
        STEADY_WEEKS: `${plural(left, '# more week', '# more weeks')} with at least ${weekly} trainings win it.`,
      };
  const grandSlam = str(p['grandSlam']);
  return {
    title: bg
      ? `${month}: ${plural(days, '# ден до края', '# дни до края')}`
      : `${month}: ${plural(days, '# day left', '# days left')}`,
    body: lines(
      goals[goalOf(p)],
      grandSlam
        ? bg
          ? `Така ${grandSlam} остава в играта.`
          : `It keeps ${grandSlam} in reach.`
        : '',
    ),
  };
}

/** What a feed notification is about: "Your personal best in Snatch", "Your class"... */
function feedPost(p: Params, lang: PushLang): string {
  const bg = lang === 'bg';
  const type = str(p['postType']);
  const benchmark = str(p['benchmark']);
  if (type === 'RECORD' && benchmark) {
    return bg
      ? `Личният ви рекорд на ${benchmark}`
      : `Your personal best in ${benchmark}`;
  }
  const texts: Record<string, [string, string]> = {
    TRAINING: ['Тренировката ви', 'Your class'],
    JOINED: ['Поздравът ви за добре дошли', 'Your welcome to The Index'],
    BADGES: ['Значките ви', 'Your badges'],
    OTHER: ['Публикацията ви', 'Your post'],
  };
  const [bgText, enText] = texts[type] ?? texts['OTHER'];
  return bg ? bgText : enText;
}

/** "Maria", "Maria and 1 other", "Maria and 4 others" (bg: "и още 4"). */
function andOthers(p: Params, lang: PushLang): string {
  const name = str(p['latestName']);
  const others = Math.max(0, (num(p['count']) ?? 1) - 1);
  if (!others) return name;
  return lang === 'bg'
    ? `${name} и още ${others}`
    : `${name} and ${plural(others, '# other', '# others')}`;
}

function feedComments(p: Params, lang: PushLang): PushText {
  const bg = lang === 'bg';
  const relation = str(p['relation']);
  const name = str(p['latestName']);
  const several = Math.max(0, (num(p['count']) ?? 1) - 1) > 0;
  const who = andOthers(p, lang);
  let title: string;
  if (relation === 'REPLY') {
    title = bg
      ? `${name} отговори на коментара ви`
      : `${name} replied to your comment`;
  } else if (relation === 'COMMENTER') {
    title = bg
      ? `${name} също коментира публикация, която сте коментирали`
      : `${name} also commented on a post you commented on`;
  } else if (relation === 'COACH') {
    title = bg
      ? `${who} ${several ? 'коментираха' : 'коментира'} тренировката ви`
      : `${who} commented on your class`;
  } else {
    title = bg
      ? `${who} ${several ? 'коментираха' : 'коментира'} публикацията ви`
      : `${who} commented on your post`;
  }
  const excerpt = str(p['excerpt']);
  return { title, body: excerpt ? quoted(excerpt, lang) : '' };
}

/** The push for a notification, in the device's language. */
export function pushText(
  type: NotificationType | string,
  params: Params | null | undefined,
  lang: PushLang,
): PushText {
  const p = params ?? {};
  const bg = lang === 'bg';
  const pass = (bgText: string, enText: string): string =>
    (bg ? bgText : enText)
      .replace('{plan}', str(p['planTitle']))
      .replace('{date}', lastDay(p['endsAt'], lang));

  switch (type as NotificationType) {
    case NotificationType.ATTENDANCE_REGISTERED:
      return attendance(p, lang);
    case NotificationType.SUBSCRIPTION_SOLD:
      return sold(p, lang);
    case NotificationType.SUBSCRIPTION_ENDING:
      return {
        title: bg ? 'Абонаментът ви изтича скоро' : 'Your pass ends soon',
        body: pass(
          '{plan} е валиден до {date} включително. Подновете в залата, за да продължите да тренирате.',
          '{plan}: the last day is {date}. Renew at the gym to keep training.',
        ),
      };
    case NotificationType.SUBSCRIPTION_LAST_DAY:
      return {
        title: bg ? 'Абонаментът ви изтича' : 'Your pass is about to end',
        body: pass(
          '{plan}: {date} е последният ден. Подновете в залата, за да продължите да тренирате.',
          '{plan}: {date} is the last day. Renew at the gym to keep training.',
        ),
      };
    case NotificationType.SUBSCRIPTION_ENDED:
      return {
        title: bg ? 'Абонаментът ви изтече' : 'Your pass has ended',
        body: pass(
          'На {date} {plan} изтече. Подновете в залата преди следващата си тренировка.',
          '{plan} ended on {date}. Renew at the gym before your next training.',
        ),
      };
    case NotificationType.SETTLEMENT_READY: {
      const from = day(p['periodStart'], lang);
      const to = day(p['periodEnd'], lang);
      return {
        title: bg ? 'Разчетът е готов' : 'Settlement report ready',
        body: bg
          ? `Разчетът за ${from} – ${to} чака да го прегледате.`
          : `The report for ${from} – ${to} waits for your review.`,
      };
    }
    case NotificationType.ACCOUNT_WAITING: {
      const name = str(p['name']) || str(p['email']);
      return {
        title: bg ? 'Нов акаунт за свързване' : 'New account to connect',
        body: name
          ? bg
            ? `${name} се регистрира и чака да бъде свързан с профил.`
            : `${name} registered and waits to be connected to a profile.`
          : bg
            ? 'Някой се регистрира и чака да бъде свързан с профил.'
            : 'Someone registered and waits to be connected to a profile.',
      };
    }
    case NotificationType.BADGE_EARNED:
      return badge(p, lang);
    case NotificationType.BADGES_EARNED: {
      const count = num(p['count']) ?? 0;
      return {
        title: bg
          ? plural(count, '# нова значка', '# нови значки')
          : plural(count, '# new badge', '# new badges'),
        body: bg
          ? 'Отвори „Значки“, за да ги вземеш.'
          : 'Open Badges to claim them.',
      };
    }
    case NotificationType.BADGE_AWARDED: {
      const note = str(p['note']);
      const by = str(p['awardedByName']);
      return {
        title: bg
          ? `Специална значка за теб: ${str(p['name'])}`
          : `A special badge for you: ${str(p['name'])}`,
        body: lines(
          note ? quoted(note, lang) : '',
          by
            ? bg
              ? `Връчена от ${by}. Отвори „Значки“, за да я вземеш.`
              : `Awarded by ${by}. Open Badges to claim it.`
            : bg
              ? 'Отвори „Значки“, за да я вземеш.'
              : 'Open Badges to claim it.',
        ),
      };
    }
    case NotificationType.MONTHLY_CHALLENGE_STARTED:
      return challengeStarted(p, lang);
    case NotificationType.MONTHLY_CHALLENGE_LAST_WEEK:
      return challengeLastWeek(p, lang);
    case NotificationType.FEED_REACTIONS: {
      const several = Math.max(0, (num(p['count']) ?? 1) - 1) > 0;
      const who = andOthers(p, lang);
      return {
        title: bg
          ? `${who} ${several ? 'реагираха' : 'реагира'} на публикацията ви`
          : `${who} reacted to your post`,
        body: feedPost(p, lang),
      };
    }
    case NotificationType.FEED_COMMENTS:
      return feedComments(p, lang);
    case NotificationType.FEED_REPORTED: {
      const excerpt = str(p['excerpt']);
      const comment = p['kind'] === 'COMMENT';
      return {
        title: bg
          ? comment
            ? 'Сигнал за коментар'
            : 'Сигнал за публикация'
          : comment
            ? 'A comment was reported'
            : 'A post was reported',
        body: lines(
          excerpt ? quoted(excerpt, lang) : '',
          bg
            ? 'Отворете я, за да я премахнете или да отхвърлите сигнала.'
            : 'Open it to remove it or dismiss the report.',
        ),
      };
    }
    case NotificationType.FRIEND_REQUEST:
      return {
        title: bg
          ? `${str(p['name'])} иска да сте приятели`
          : `${str(p['name'])} wants to be friends`,
        body: bg
          ? 'Приемете, за да виждате какво споделя с приятели, и обратното.'
          : 'Accept to see what they share with friends, and the other way round.',
      };
    case NotificationType.FRIEND_ACCEPTED:
      return {
        title: bg
          ? `${str(p['name'])} прие поканата ви за приятелство`
          : `${str(p['name'])} accepted your friend request`,
        body: bg
          ? 'Вече виждате споделеното с приятели един на друг.'
          : 'You now see what you share with friends.',
      };
    case NotificationType.FEEDBACK_SUBMITTED: {
      const category = FEEDBACK_CATEGORIES[str(p['category'])];
      const name = str(p['name']);
      const excerpt = str(p['excerpt']);
      return {
        title: category
          ? bg
            ? `Нова обратна връзка: ${category[0]}`
            : `New feedback: ${category[1]}`
          : bg
            ? 'Нова обратна връзка'
            : 'New feedback',
        body: lines(
          name ? (bg ? `От ${name}` : `From ${name}`) : '',
          excerpt ? quoted(excerpt, lang) : '',
        ),
      };
    }
    case NotificationType.FEEDBACK_CLOSED: {
      const excerpt = str(p['excerpt']);
      const reply = str(p['reply']);
      const declined = p['status'] === 'DECLINED';
      return {
        title: bg
          ? declined
            ? 'Обратната ви връзка е отказана'
            : 'Обратната ви връзка е разгледана'
          : declined
            ? 'Your feedback was declined'
            : 'Your feedback was addressed',
        body: lines(
          excerpt ? quoted(excerpt, lang) : '',
          reply ? (bg ? `Отговор: ${reply}` : `Reply: ${reply}`) : '',
        ),
      };
    }
    default:
      return { title: bg ? 'Известие' : 'Notification', body: '' };
  }
}

/** The test push from the settings page. */
export function testPushText(lang: PushLang): PushText {
  return lang === 'bg'
    ? {
        title: 'Известията работят',
        body: 'Така ще изглеждат известията от The Index на това устройство.',
      }
    : {
        title: 'Notifications work',
        body: 'This is how The Index notifications look on this device.',
      };
}
