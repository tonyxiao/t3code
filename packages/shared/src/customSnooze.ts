import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const DURATION =
  /^(?:in )?([+-]?(?:\d+(?:\.\d+)?|\.\d+))\s*(minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w)$/;
const DAY_NAME =
  "today|tomorrow|tmr|tonight|next week|(?:next )?(?:sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)";
const DAY = new RegExp(`^(${DAY_NAME})(?: (?:at )?(.+))?$`);
const CLOCK_FIRST = new RegExp(
  String.raw`^(\d{1,2}(?::\d{2})? ?(?:am|pm)?|noon|midnight) (${DAY_NAME})$`,
);
const DATE = /^(\d{4}-\d{2}-\d{2})(?:(?: at |t| )(.+))?$/;
const CLOCK = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/;
const EXPLICIT_OFFSET = /^\d{4}-\d{2}-\d{2}t[\d:.]+(?:z|[+-][\d:]+)$/i;
const INSTANT =
  /^(\d{4}-\d{2}-\d{2})t(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

const calendarDate = (input: string) => {
  const date = DateTime.make(input);
  return Option.isSome(date) && DateTime.formatIso(date.value).slice(0, 10) === input
    ? date.value
    : undefined;
};

export function parseSnoozeInstant(input: string): DateTime.Utc | undefined {
  const match = INSTANT.exec(input);
  return match?.[1] && calendarDate(match[1])
    ? Option.getOrUndefined(DateTime.make(input))
    : undefined;
}

function parseClock(text: string | undefined, defaultHour: number, shorthand: boolean) {
  if (text === undefined) return { hour: defaultHour, minute: 0 };
  if (text === "noon") return { hour: 12, minute: 0 };
  if (text === "midnight") return { hour: 0, minute: 0 };
  const match = CLOCK.exec(text);
  if (!match?.[1]) return undefined;
  const [, hourText, minuteText, meridiem] = match;
  let hour = Number(hourText);
  const minute = Number(minuteText ?? 0);
  if (minute > 59 || (meridiem ? hour < 1 || hour > 12 : hour > 23)) return null;
  if (meridiem) hour = (hour % 12) + (meridiem === "pm" ? 12 : 0);
  else if (shorthand && hourText.length === 1 && hour >= 1 && hour <= 6) hour += 12;
  return { hour, minute };
}

function dayOffset(day: string, weekDay: number) {
  if (day === "today" || day === "tonight") return 0;
  if (day === "tomorrow" || day === "tmr") return 1;
  const target = day === "next week" ? 1 : WEEKDAYS.indexOf(day.replace(/^next /, "").slice(0, 3));
  return (7 + target - weekDay) % 7 || 7;
}

type PhraseResolution =
  | { readonly kind: "resolved"; readonly snoozedUntil: string }
  | { readonly kind: "invalid" }
  | { readonly kind: "unrecognized" };

export function parseSnoozePhrase(input: {
  readonly text: string;
  readonly now: string;
  readonly timeZone: string;
}): PhraseResolution {
  const phrase = input.text.trim().toLowerCase().replace(/\s+/g, " ");
  const now = parseSnoozeInstant(input.now);
  const timeZone = DateTime.zoneMakeNamed(input.timeZone);
  if (!phrase || now === undefined || Option.isNone(timeZone)) return { kind: "invalid" };

  const future = (wake: DateTime.DateTime | undefined): PhraseResolution =>
    wake !== undefined && DateTime.toEpochMillis(wake) > DateTime.toEpochMillis(now)
      ? { kind: "resolved", snoozedUntil: DateTime.formatIso(wake) }
      : { kind: "invalid" };

  const duration = DURATION.exec(phrase);
  if (duration) {
    const amount = Number(duration[1]);
    const unit = duration[2]?.[0];
    const unitMs =
      unit === "m" ? 60_000 : unit === "h" ? HOUR_MS : unit === "d" ? DAY_MS : 7 * DAY_MS;
    return future(
      Option.getOrUndefined(DateTime.make(DateTime.toEpochMillis(now) + amount * unitMs)),
    );
  }
  if (EXPLICIT_OFFSET.test(phrase)) return future(parseSnoozeInstant(phrase));
  if (/^(?:yesterday\b|last (?:week|month|year)\b)|\bago$/.test(phrase)) return { kind: "invalid" };

  const zonedNow = DateTime.setZone(now, timeZone.value);
  const dateMatch = DATE.exec(phrase);
  const dayMatch = dateMatch ? null : DAY.exec(phrase);
  const clockFirst = dateMatch || dayMatch ? null : CLOCK_FIRST.exec(phrase);
  const day = dayMatch?.[1] ?? clockFirst?.[2];
  let date: DateTime.Utc | undefined;
  if (dateMatch?.[1]) {
    date = calendarDate(dateMatch[1]);
  } else if (day !== undefined) {
    date = DateTime.add(DateTime.removeTime(zonedNow), {
      days: dayOffset(day, DateTime.toParts(zonedNow).weekDay),
    });
  } else {
    return { kind: "unrecognized" };
  }
  if (date === undefined) return { kind: "invalid" };

  const clock = parseClock(
    dateMatch?.[2] ?? dayMatch?.[2] ?? clockFirst?.[1],
    day === "tonight" ? 18 : 9,
    day !== undefined,
  );
  if (clock === undefined) return { kind: "unrecognized" };
  if (clock === null) return { kind: "invalid" };
  const wake = DateTime.makeZoned(DateTime.setParts(date, clock), {
    timeZone: timeZone.value,
    adjustForTimeZone: true,
    disambiguation: "reject",
  });
  return future(Option.getOrUndefined(wake));
}
