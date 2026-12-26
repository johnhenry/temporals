import type {
  Frequency,
  TemporalPoint,
  Weekday,
  WeekdaySpec,
} from "./types.js";
import type { Temporal } from "temporal-polyfill";
import {
  add,
  cmp,
  datePart,
  daysInMonth,
  type DstPolicy,
  firstWeekdayOfMonth,
  isDateBearing,
  key,
  kindOf,
  type PlainDate,
  resolveWallToZoned,
  weekdayNumber,
  withDate,
} from "./internal.js";
import { formatUntil } from "./rfc5545.js";
import { Seq } from "./seq.js";

/**
 * An iCalendar-style recurrence rule (a pragmatic subset of RFC 5545).
 *
 * Supported: FREQ (yearly/monthly/weekly/daily/hourly/minutely/secondly),
 * INTERVAL, COUNT, UNTIL, BYMONTH, BYWEEKNO (yearly), BYYEARDAY, BYMONTHDAY
 * (incl. negative), BYDAY (incl. nth, e.g. `2TU`/`-1FR`),
 * BYHOUR/BYMINUTE/BYSECOND, BYSETPOS, WKST.
 */
export interface RecurRule<T extends TemporalPoint = TemporalPoint> {
  /**
   * First instance / anchor (DTSTART). Must be date-bearing. A `yearly` rule
   * without `byMonth` repeats the start's named month (`monthCode`). `yearly`
   * rules can't start in a leap month (`M06L`), nor can `monthly` ones in the
   * Chinese and Dangi calendars; a `monthly` rule can start in Hebrew Adar I.
   */
  start: T;
  /** How often the base period repeats. */
  freq: Frequency;
  /** Period multiplier; default 1. */
  interval?: number;
  /** Stop after this many instances; 0 gives none. */
  count?: number;
  /** Stop at this point, inclusive. */
  until?: T;
  /** Limit to these months, by number in the year (1–12; up to 13 in calendars with a 13th month). */
  byMonth?: number[];
  /**
   * ISO week numbers (1–53, or negative from year end). YEARLY only, and only
   * for a start in the ISO 8601 calendar: other calendars have no week numbers.
   */
  byWeekNo?: number[];
  /** Days of the year (1–366, or negative from year end). */
  byYearDay?: number[];
  /** Days of month (1–31, or negative from month end). */
  byMonthDay?: number[];
  /**
   * Weekdays, optionally with an ordinal (`"TU"` or `{ weekday: "TU", nth: 2 }`).
   * The ordinal counts within the month for MONTHLY, and for YEARLY with
   * `byMonth`; for YEARLY without `byMonth` it counts within the year.
   */
  byWeekday?: WeekdaySpec[];
  /** Hours of day (0–23) to expand to. */
  byHour?: number[];
  /** Minutes (0–59) to expand to. */
  byMinute?: number[];
  /** Seconds (0–59) to expand to. */
  bySecond?: number[];
  /** Select the nth occurrence(s) within each period (1-based; negative from end). */
  bySetPos?: number[];
  /** Week start for WEEKLY expansion; default `"MO"`. */
  weekStart?: Weekday;
  /**
   * Extra one-off occurrences to merge in (RFC 5545 RDATE). With a
   * `ZonedDateTime` start, one at the moment of another occurrence is not a
   * second one, whatever its time zone. An `Instant` (a UTC value from
   * `fromICS`) is returned in the time zone of the start.
   */
  include?: T[];
  /**
   * Occurrences to remove (RFC 5545 EXDATE), matched by value. With a
   * `ZonedDateTime` start they are matched by moment, so the same moment in
   * another time zone counts too, and so does an `Instant` (a UTC value from `fromICS`).
   */
  exclude?: T[];
  /** For `ZonedDateTime` starts: a wall time in a spring-forward gap — `"fire"` (shift forward, default) or `"skip"`. */
  dstGap?: "fire" | "skip";
  /** For `ZonedDateTime` starts: a wall time repeated on fall-back — fire at the `"first"` (default) or `"second"` offset. */
  dstOverlap?: "first" | "second";
}

interface NormWeekday {
  wd: number;
  nth?: number;
}

const MAX_EMPTY_PERIODS = 10_000;

function normWeekday(spec: WeekdaySpec): NormWeekday {
  if (typeof spec === "string") return { wd: weekdayNumber(spec) };
  return { wd: weekdayNumber(spec.weekday), nth: spec.nth };
}

function intRange(lo: number, hi: number): number[] {
  const out: number[] = [];
  for (let i = lo; i <= hi; i++) out.push(i);
  return out;
}

function resolveMonthDay(md: number, dim: number): number | null {
  const d = md > 0 ? md : dim + md + 1;
  return d >= 1 && d <= dim ? d : null;
}

function nthWeekdayDay(
  ref: PlainDate,
  year: number,
  month: number,
  wd: number,
  nth: number,
): number | null {
  const dim = daysInMonth(ref, year, month);
  const first = firstWeekdayOfMonth(ref, year, month, wd); // 1..7
  if (nth > 0) {
    const day = first + (nth - 1) * 7;
    return day <= dim ? day : null;
  }
  // negative: count from the last occurrence
  const last = first + Math.floor((dim - first) / 7) * 7;
  const day = last + (nth + 1) * 7;
  return day >= 1 ? day : null;
}

function allWeekdayDays(ref: PlainDate, year: number, month: number, wd: number): number[] {
  const dim = daysInMonth(ref, year, month);
  const days: number[] = [];
  for (let d = firstWeekdayOfMonth(ref, year, month, wd); d <= dim; d += 7) days.push(d);
  return days;
}

function daysInYear(ref: PlainDate, year: number): number {
  return ref.with({ year, month: 1, day: 1 }, { overflow: "constrain" }).daysInYear;
}

/** Resolve a 1-based (or negative-from-end) day-of-year to a PlainDate, or null. */
function resolveYearDay(ref: PlainDate, year: number, yd: number): PlainDate | null {
  const total = daysInYear(ref, year);
  const ord = yd > 0 ? yd : total + yd + 1;
  if (ord < 1 || ord > total) return null;
  return ref.with({ year, month: 1, day: 1 }, { overflow: "constrain" }).add({ days: ord - 1 });
}

/** Number of ISO weeks (52 or 53) in an ISO week-year. Dec 28 is always in the last week. */
function isoWeeksInYear(ref: PlainDate, year: number): number {
  return ref.with({ year, month: 12, day: 28 }, { overflow: "constrain" }).weekOfYear ?? 52;
}

/** Days-of-month (sorted, unique) selected within a single month. */
function expandMonth(
  ref: PlainDate,
  year: number,
  month: number,
  byMonthDay: number[] | undefined,
  byWeekday: NormWeekday[] | undefined,
  fallbackDay: number | undefined,
): number[] {
  const dim = daysInMonth(ref, year, month);
  const hasMD = byMonthDay && byMonthDay.length > 0;
  const hasWD = byWeekday && byWeekday.length > 0;

  let mdDays: number[] | undefined;
  if (hasMD) {
    mdDays = [];
    for (const md of byMonthDay!) {
      const d = resolveMonthDay(md, dim);
      if (d !== null) mdDays.push(d);
    }
  }

  let wdDays: number[] | undefined;
  if (hasWD) {
    const set = new Set<number>();
    for (const { wd, nth } of byWeekday!) {
      if (nth !== undefined) {
        const day = nthWeekdayDay(ref, year, month, wd, nth);
        if (day !== null) set.add(day);
      } else {
        for (const day of allWeekdayDays(ref, year, month, wd)) set.add(day);
      }
    }
    wdDays = [...set];
  }

  let days: number[];
  if (mdDays && wdDays) {
    const wdSet = new Set(wdDays);
    days = mdDays.filter((d) => wdSet.has(d));
  } else if (mdDays) {
    days = mdDays;
  } else if (wdDays) {
    days = wdDays;
  } else if (fallbackDay !== undefined) {
    days = fallbackDay <= dim ? [fallbackDay] : [];
  } else {
    days = [];
  }

  return [...new Set(days)].sort((a, b) => a - b);
}

/** PlainDate candidates for one period, given the frequency. */
function periodCandidates(
  rule: RecurRule,
  ref: PlainDate,
  byWeekday: NormWeekday[] | undefined,
  state: PeriodState,
): PlainDate[] {
  const { byMonth, byMonthDay } = rule;
  const monthOk = (m: number) => !byMonth || byMonth.includes(m);

  switch (rule.freq) {
    case "daily": {
      const d = state.date!;
      if (!monthOk(d.month)) return [];
      if (byMonthDay && byMonthDay.length > 0) {
        const ok = byMonthDay.some(
          (md) => resolveMonthDay(md, d.daysInMonth) === d.day,
        );
        if (!ok) return [];
      }
      if (rule.byYearDay && rule.byYearDay.length > 0) {
        const total = d.daysInYear;
        const ok = rule.byYearDay.some(
          (yd) => (yd > 0 ? yd : total + yd + 1) === d.dayOfYear,
        );
        if (!ok) return [];
      }
      if (byWeekday && byWeekday.length > 0) {
        if (!byWeekday.some((w) => w.wd === d.dayOfWeek)) return [];
      }
      return [d];
    }
    case "weekly": {
      const wkst = weekdayNumber(rule.weekStart ?? "MO");
      const wdNums =
        byWeekday && byWeekday.length > 0
          ? byWeekday.map((w) => w.wd)
          : [ref.dayOfWeek];
      const wantSet = new Set(wdNums);
      const out: PlainDate[] = [];
      let day = state.weekStartDate!;
      for (let i = 0; i < 7; i++) {
        if (wantSet.has(day.dayOfWeek) && monthOk(day.month)) out.push(day);
        day = day.add({ days: 1 });
      }
      void wkst;
      return out;
    }
    case "monthly": {
      const anchor = state.anchor!;
      const month = anchor.month;
      if (!monthOk(month)) return [];
      const days = expandMonth(anchor, anchor.year, month, byMonthDay, byWeekday, ref.day);
      return days.map((d) => anchor.with({ day: d }));
    }
    case "yearly": {
      const anchor = state.anchor!;
      const year = anchor.year;
      const hasMD = byMonthDay && byMonthDay.length > 0;
      const hasWD = byWeekday && byWeekday.length > 0;
      const hasYD = rule.byYearDay && rule.byYearDay.length > 0;
      const hasWN = rule.byWeekNo && rule.byWeekNo.length > 0;

      // BYWEEKNO expands to whole ISO weeks (filtered by BYDAY / BYMONTH).
      if (hasWN) {
        const weeks = new Set(
          rule.byWeekNo!.map((w) => (w > 0 ? w : isoWeeksInYear(ref, year) + w + 1)),
        );
        const wdNums = new Set(hasWD ? byWeekday!.map((w) => w.wd) : [ref.dayOfWeek]);
        const out: PlainDate[] = [];
        // Scan the ISO week-year with a ±1 week margin for boundary weeks.
        let d = ref.with({ year, month: 1, day: 1 }, { overflow: "constrain" }).subtract({ days: 7 });
        const stop = ref.with({ year, month: 12, day: 31 }, { overflow: "constrain" }).add({ days: 7 });
        for (; cmp(d, stop) <= 0; d = d.add({ days: 1 })) {
          if (
            d.yearOfWeek === year &&
            weeks.has(d.weekOfYear ?? -1) &&
            wdNums.has(d.dayOfWeek) &&
            monthOk(d.month)
          ) {
            out.push(d);
          }
        }
        return out;
      }

      // BYYEARDAY expands to specific days of the year (filtered by BYMONTH / BYDAY).
      if (hasYD && !hasMD) {
        const wdNums = hasWD ? new Set(byWeekday!.map((w) => w.wd)) : null;
        const out: PlainDate[] = [];
        for (const yd of rule.byYearDay!) {
          const d = resolveYearDay(ref, year, yd);
          if (!d) continue;
          if (!monthOk(d.month)) continue;
          if (wdNums && !wdNums.has(d.dayOfWeek)) continue;
          out.push(d);
        }
        const seen = new Set<string>();
        return out
          .filter((d) => {
            const kk = key(d);
            if (seen.has(kk)) return false;
            seen.add(kk);
            return true;
          })
          .sort((a, b) => cmp(a, b));
      }

      // RFC 5545 section 3.3.10: without BYMONTH, a numbered BYDAY in a YEARLY rule
      // counts within the year (`20MO` is the 20th Monday of the year), not
      // within each month. Un-numbered weekdays still mean every such weekday.
      if (hasWD && !byMonth && byWeekday!.some((w) => w.nth !== undefined)) {
        const total = anchor.daysInYear;
        const picked = new Map<string, PlainDate>();
        for (const { wd, nth } of byWeekday!) {
          const firstOffset = (wd - anchor.dayOfWeek + 7) % 7;
          const occurrences = Math.floor((total - 1 - firstOffset) / 7) + 1;
          let indexes: number[];
          if (nth === undefined) indexes = intRange(0, occurrences - 1);
          else if (nth > 0) indexes = [nth - 1];
          else indexes = [occurrences + nth];
          for (const i of indexes) {
            if (!Number.isInteger(i) || i < 0 || i >= occurrences) continue;
            const d = anchor.add({ days: firstOffset + i * 7 });
            if (hasMD && !byMonthDay!.some((md) => resolveMonthDay(md, d.daysInMonth) === d.day)) continue;
            picked.set(key(d), d);
          }
        }
        return [...picked.values()].sort((a, b) => cmp(a, b));
      }

      // Calendar-aware month span (Hebrew leap years have 13 months, etc.).
      const monthsInYear = anchor.monthsInYear;
      // Without BYMONTH the start's month repeats by name (`monthCode`): its number
      // shifts by one in years where a leap month comes before it. validate()
      // rejects leap-month starts, so every year has this month.
      const months =
        byMonth ??
        (hasMD || hasWD
          ? intRange(1, monthsInYear)
          : [anchor.with({ monthCode: ref.monthCode, day: 1 }).month]);
      const out: PlainDate[] = [];
      for (const month of months) {
        if (month < 1 || month > monthsInYear) continue;
        const monthAnchor = anchor.with({ month, day: 1 }, { overflow: "constrain" });
        const days = expandMonth(monthAnchor, year, month, byMonthDay, byWeekday, ref.day);
        for (const d of days) out.push(monthAnchor.with({ day: d }));
      }
      return out;
    }
    default:
      throw new RangeError(
        `temporals: recurrence freq "${rule.freq}" is not supported (yearly/monthly/weekly/daily only)`,
      );
  }
}

interface PeriodState {
  date?: PlainDate; // daily
  weekStartDate?: PlainDate; // weekly
  anchor?: PlainDate; // monthly: 1st of the month; yearly: 1st day of the year
}

function startOfWeek(pd: PlainDate, wkst: number): PlainDate {
  const offset = (pd.dayOfWeek - wkst + 7) % 7;
  return pd.subtract({ days: offset });
}

function initState(rule: RecurRule, ref: PlainDate): PeriodState {
  switch (rule.freq) {
    case "daily":
      return { date: ref };
    case "weekly":
      return { weekStartDate: startOfWeek(ref, weekdayNumber(rule.weekStart ?? "MO")) };
    case "monthly":
      return { anchor: ref.with({ day: 1 }) };
    case "yearly":
      return { anchor: ref.with({ month: 1, day: 1 }, { overflow: "constrain" }) };
    default:
      throw new RangeError(`temporals: unsupported freq "${rule.freq}"`);
  }
}

function advanceState(rule: RecurRule, state: PeriodState): PeriodState {
  const interval = rule.interval ?? 1;
  switch (rule.freq) {
    case "daily":
      return { date: state.date!.add({ days: interval }) };
    case "weekly":
      return { weekStartDate: state.weekStartDate!.add({ weeks: interval }) };
    case "monthly":
      // Calendar arithmetic (no year*12 assumption).
      return { anchor: state.anchor!.add({ months: interval }) };
    case "yearly":
      return { anchor: state.anchor!.add({ years: interval }) };
    default:
      throw new RangeError(`temporals: unsupported freq "${rule.freq}"`);
  }
}

/** Expand date candidates into typed values, applying time rules (and DST policy for zoned). */
function applyTimes<T extends TemporalPoint>(template: T, date: PlainDate, rule: RecurRule): T[] {
  const k = kindOf(template);

  // ZonedDateTime: build the wall time, then resolve under the DST policy.
  if (k === "zoneddatetime") {
    const zdt = template as unknown as Temporal.ZonedDateTime;
    const tz = zdt.timeZoneId;
    const baseTime = zdt.toPlainTime();
    const hours = rule.byHour && rule.byHour.length ? rule.byHour : [baseTime.hour];
    const minutes = rule.byMinute && rule.byMinute.length ? rule.byMinute : [baseTime.minute];
    const seconds = rule.bySecond && rule.bySecond.length ? rule.bySecond : [baseTime.second];
    const policy: DstPolicy = { dstGap: rule.dstGap, dstOverlap: rule.dstOverlap };
    const out: T[] = [];
    for (const hour of hours)
      for (const minute of minutes)
        for (const second of seconds) {
          const wall = date.toPlainDateTime(baseTime.with({ hour, minute, second }));
          const resolved = resolveWallToZoned(wall, tz, policy);
          if (resolved) out.push(resolved as unknown as T);
        }
    return out;
  }

  const base = withDate(template, date);
  const hasTime =
    (rule.byHour && rule.byHour.length) ||
    (rule.byMinute && rule.byMinute.length) ||
    (rule.bySecond && rule.bySecond.length);
  if (!hasTime || k === "date") return [base];

  const t = base as unknown as {
    hour: number;
    minute: number;
    second: number;
    with(fields: object): T;
  };
  const hours = rule.byHour && rule.byHour.length ? rule.byHour : [t.hour];
  const minutes = rule.byMinute && rule.byMinute.length ? rule.byMinute : [t.minute];
  const seconds = rule.bySecond && rule.bySecond.length ? rule.bySecond : [t.second];
  const out: T[] = [];
  for (const hour of hours)
    for (const minute of minutes)
      for (const second of seconds) out.push(t.with({ hour, minute, second }));
  return out;
}

function applySetPos<T extends TemporalPoint>(items: T[], setPos: number[] | undefined): T[] {
  if (!setPos || setPos.length === 0) return items;
  const picked: T[] = [];
  for (const pos of setPos) {
    const idx = pos > 0 ? pos - 1 : items.length + pos;
    if (idx >= 0 && idx < items.length) picked.push(items[idx]!);
  }
  return picked;
}

const SUB_DAILY = new Set<Frequency>(["hourly", "minutely", "secondly"]);

function isTimeBearing(k: ReturnType<typeof kindOf>): boolean {
  return k === "datetime" || k === "zoneddatetime" || k === "time";
}

/** Whether a rule cannot start on `d`, because it is in a leap month that later periods don't have. */
const isLeapMonthStart = (d: PlainDate, freq: Frequency): boolean =>
  d.monthCode.endsWith("L") && (freq === "yearly" || (freq === "monthly" && d.calendarId !== "hebrew"));

function validate(rule: RecurRule): void {
  const k = kindOf(rule.start);
  if (SUB_DAILY.has(rule.freq)) {
    if (!isTimeBearing(k)) {
      throw new TypeError(
        "temporals: sub-daily recurrence requires a time-bearing start (PlainDateTime, ZonedDateTime, or PlainTime)",
      );
    }
  } else if (!isDateBearing(k)) {
    throw new TypeError(
      "temporals: recur() requires a date-bearing start (PlainDate, PlainDateTime, or ZonedDateTime)",
    );
  }
  if (rule.byWeekNo && rule.freq !== "yearly") {
    throw new RangeError("temporals: BYWEEKNO is only valid with FREQ=YEARLY");
  }
  if (rule.byWeekNo?.length || rule.freq === "yearly" || rule.freq === "monthly") {
    const ref = datePart(rule.start);
    // Temporal only numbers weeks in the ISO 8601 calendar (`weekOfYear` is
    // undefined elsewhere), so there is no week rule to apply.
    if (rule.byWeekNo?.length && ref.weekOfYear === undefined) {
      throw new RangeError(
        `temporals: BYWEEKNO needs a start in the ISO 8601 calendar; the "${ref.calendarId}" calendar has no week numbers`,
      );
    }
    // Most years don't have this month (Chinese and Dangi leap months, Hebrew
    // Adar I), so a yearly rule has no date to repeat in them. A monthly rule
    // steps through consecutive months, so from Adar I it is well defined.
    if (isLeapMonthStart(ref, rule.freq)) {
      throw new RangeError(
        `temporals: a ${rule.freq} recurrence that starts in a leap month (${ref.monthCode}, "${ref.calendarId}" calendar) is unsupported`,
      );
    }
  }
  if (rule.bySetPos && SUB_DAILY.has(rule.freq)) {
    throw new RangeError("temporals: BYSETPOS with sub-daily frequencies is not supported");
  }
  if (rule.interval !== undefined && (!Number.isInteger(rule.interval) || rule.interval < 1)) {
    throw new RangeError("temporals: recur() interval must be a positive integer");
  }
  if (rule.count !== undefined && Number.isNaN(rule.count)) {
    throw new RangeError("temporals: recur() count must be a number");
  }
  if (k !== "zoneddatetime" && rule.include?.some((d) => kindOf(d) === "instant")) {
    throw new RangeError(
      `temporals: an extra date (include, RDATE) in UTC needs a start with a time zone; the start is ${rule.start}, without one`,
    );
  }
  // These parts have no meaning at these frequencies (RFC 5545 section 3.3.10) and
  // used to be dropped without notice.
  if (rule.byMonthDay?.length && rule.freq === "weekly") {
    throw new RangeError("temporals: BYMONTHDAY is not valid with FREQ=WEEKLY");
  }
  if (rule.byYearDay?.length && (rule.freq === "weekly" || rule.freq === "monthly")) {
    throw new RangeError(`temporals: BYYEARDAY is not valid with FREQ=${FREQ_TO_STR[rule.freq]}`);
  }
}

const MAX_SUBDAILY_SKIP = 1_000_000;

/** Whether a sub-daily instant passes the BY* filters (all treated as limits). */
function passesSubDaily(p: TemporalPoint, rule: RecurRule, byWeekday: NormWeekday[] | undefined): boolean {
  const k = kindOf(p);
  const anyP = p as unknown as {
    month: number;
    day: number;
    daysInMonth: number;
    dayOfWeek: number;
    dayOfYear: number;
    daysInYear: number;
    hour: number;
    minute: number;
    second: number;
  };
  if (isDateBearing(k)) {
    if (rule.byMonth && !rule.byMonth.includes(anyP.month)) return false;
    if (rule.byMonthDay && !rule.byMonthDay.some((md) => resolveMonthDay(md, anyP.daysInMonth) === anyP.day)) {
      return false;
    }
    if (rule.byYearDay) {
      const total = anyP.daysInYear;
      if (!rule.byYearDay.some((yd) => (yd > 0 ? yd : total + yd + 1) === anyP.dayOfYear)) return false;
    }
    if (byWeekday && byWeekday.length > 0 && !byWeekday.some((w) => w.wd === anyP.dayOfWeek)) {
      return false;
    }
  }
  if (rule.byHour && !rule.byHour.includes(anyP.hour)) return false;
  if (rule.byMinute && !rule.byMinute.includes(anyP.minute)) return false;
  if (rule.bySecond && !rule.bySecond.includes(anyP.second)) return false;
  return true;
}

function* subDailyGen<T extends TemporalPoint>(rule: RecurRule<T>): Generator<T> {
  const start = rule.start;
  const interval = rule.interval ?? 1;
  const unit =
    rule.freq === "hourly"
      ? { hours: interval }
      : rule.freq === "minutely"
        ? { minutes: interval }
        : { seconds: interval };
  const byWeekday = rule.byWeekday?.map(normWeekday);

  let cur = start;
  let skip = 0;
  while (true) {
    if (rule.until !== undefined && cmp(cur, rule.until) > 0) return; // bound the walk
    if (passesSubDaily(cur, rule, byWeekday)) {
      yield cur;
      skip = 0;
    } else if (++skip > MAX_SUBDAILY_SKIP) {
      throw new RangeError(
        "temporals: sub-daily recurrence matched nothing for a very long span (likely an impossible rule)",
      );
    }
    cur = add(cur, unit);
  }
}

/** The raw, ascending stream of rule occurrences at/after `start` (no count/until/exdate). */
function* ruleStreamGen<T extends TemporalPoint>(rule: RecurRule<T>): Generator<T> {
  const start = rule.start;
  const ref = datePart(start);
  const byWeekday = rule.byWeekday?.map(normWeekday);
  let state = initState(rule, ref);
  let emptyStreak = 0;

  while (true) {
    const dates = periodCandidates(rule, ref, byWeekday, state);

    let typed: T[] = [];
    for (const d of dates) typed.push(...applyTimes(start, d, rule));
    typed.sort((a, b) => cmp(a, b));
    const seen = new Set<string>();
    typed = typed.filter((v) => {
      const kk = key(v);
      if (seen.has(kk)) return false;
      seen.add(kk);
      return true;
    });
    typed = applySetPos(typed, rule.bySetPos).sort((a, b) => cmp(a, b));

    let produced = false;
    for (const c of typed) {
      if (cmp(c, start) < 0) continue;
      yield c;
      produced = true;
    }

    if (produced) {
      emptyStreak = 0;
    } else if (++emptyStreak > MAX_EMPTY_PERIODS) {
      throw new RangeError(
        `temporals: recurrence produced no occurrences for ${MAX_EMPTY_PERIODS} consecutive periods (likely an impossible rule)`,
      );
    }
    state = advanceState(rule, state);
  }
}

const ruleDates = <T extends TemporalPoint>(rule: RecurRule<T>): Generator<T> =>
  SUB_DAILY.has(rule.freq) ? subDailyGen(rule) : ruleStreamGen(rule);

/** Equal for two points that are the same occurrence: the moment if they have one, else kind and value. */
function occurrenceKey(p: TemporalPoint): string {
  const k = kindOf(p);
  return k === "zoneddatetime" || k === "instant" ? String((p as Temporal.Instant).epochNanoseconds) : key(p);
}

/** An `Instant` in the zone and calendar of a zoned `start`; any other point as it is. */
function inZoneOf<T extends TemporalPoint>(p: T, start: T): T {
  if (kindOf(p) !== "instant" || kindOf(start) !== "zoneddatetime") return p;
  const { timeZoneId, calendarId } = start as Temporal.ZonedDateTime;
  return (p as Temporal.Instant).toZonedDateTimeISO(timeZoneId).withCalendar(calendarId) as T;
}

/**
 * Merge the rule stream with RDATE extras, drop EXDATE matches and duplicates,
 * and apply `until` / `count`. `until` ends the rule only: as in RFC 5545, an
 * RDATE after it is still an occurrence.
 */
function* postProcess<T extends TemporalPoint>(base: Iterator<T>, rule: RecurRule<T>): Generator<T> {
  const start = rule.start;
  const exSet = new Set((rule.exclude ?? []).map(occurrenceKey));
  const extras = (rule.include ?? [])
    .map((d) => inZoneOf(d, start))
    .filter((d) => cmp(d, start) >= 0)
    .sort((a, b) => cmp(a, b));
  const { until, count } = rule;
  if (count !== undefined && count <= 0) return;
  let ei = 0;
  let emitted = 0;
  let lastKey: string | undefined;
  let nr = base.next();

  while (true) {
    // Ascending, so once a rule date passes `until` this stays false and the rule is not pulled again.
    const hasRule = !nr.done && (until === undefined || cmp(nr.value, until) <= 0);
    const hasExtra = ei < extras.length;
    if (!hasRule && !hasExtra) return;

    let v: T;
    let fromRule: boolean;
    if (hasRule && (!hasExtra || cmp(nr.value, extras[ei]!) <= 0)) {
      v = nr.value;
      fromRule = true;
    } else {
      v = extras[ei]!;
      fromRule = false;
    }
    if (fromRule) nr = base.next();
    else ei++;

    const kk = occurrenceKey(v);
    if (kk === lastKey || exSet.has(kk)) continue; // EXDATE or adjacent duplicate (RDATE == rule)
    lastKey = kk;
    yield v;
    if (count !== undefined && ++emitted >= count) return;
  }
}

/**
 * A lazy sequence of recurrence instances. Unbounded unless `count` or `until`
 * is set — bound infinite rules with `.take(n)`. Supports RDATE (`include`),
 * EXDATE (`exclude`), and an explicit DST policy for zoned starts.
 */
export function recur<T extends TemporalPoint>(rule: RecurRule<T>): Seq<T> {
  validate(rule);
  return new Seq<T>(() => postProcess(ruleDates(rule), rule));
}

/** Whether a rule date may have been moved out of a DST gap: its wall time is then not the one the rule repeats. */
function mayBeMoved(o: Temporal.ZonedDateTime, rule: RecurRule): boolean {
  const gap = o.offsetNanoseconds - o.subtract({ hours: 24 }).offsetNanoseconds;
  if (gap <= 0 || rule.dstGap === "skip") return false;
  const wall = o.toPlainDateTime().subtract({ nanoseconds: gap });
  const start = rule.start as Temporal.ZonedDateTime;
  const fits = (by: number[] | undefined, unit: "hour" | "minute" | "second") => (by?.length ? by : [start[unit]]).includes(wall[unit]);
  return (
    wall.toZonedDateTime(o.timeZoneId).epochNanoseconds === o.epochNanoseconds &&
    fits(rule.byHour, "hour") && fits(rule.byMinute, "minute") && fits(rule.bySecond, "second")
  );
}

/** Whether `rule` with the rule date `o` as its start gives the same dates from `o` on. */
function canRestartAt(o: TemporalPoint, rule: RecurRule): boolean {
  if (SUB_DAILY.has(rule.freq)) return true;
  if (isLeapMonthStart(datePart(o), rule.freq)) return false;
  if (kindOf(o) === "zoneddatetime" && mayBeMoved(o as Temporal.ZonedDateTime, rule)) return false;
  if (!rule.byWeekNo?.length) return true;
  // Around New Year the week can belong to another year than the date, and the years are counted from the date's.
  const { year, yearOfWeek } = datePart(o);
  return year === yearOfWeek || (year < yearOfWeek! && (rule.interval ?? 1) === 1);
}

/**
 * Whether `rule` gives the same dates from `at` on when it starts there, for an
 * `at` that is not one of its dates: every period counts, and the rule takes
 * nothing from its start that differs in `at`.
 */
function repeatsFrom(at: TemporalPoint, rule: RecurRule): boolean {
  if (SUB_DAILY.has(rule.freq) || (rule.interval ?? 1) !== 1 || !canRestartAt(at, rule)) return false;
  const { byWeekday, byMonthDay, byYearDay } = rule;
  const byDay =
    rule.freq === "daily" || byWeekday?.length || (rule.freq !== "weekly" && byMonthDay?.length) || (rule.freq === "yearly" && byYearDay?.length);
  const [a, b] = [at, rule.start].map((p) => {
    const d = datePart(p);
    const zone = (p as { timeZoneId?: string }).timeZoneId;
    if (kindOf(p) === "date") return [d.calendarId, zone];
    const t = (p as Temporal.PlainDateTime).toPlainTime();
    const time = t.with({
      hour: rule.byHour?.length ? 0 : t.hour,
      minute: rule.byMinute?.length ? 0 : t.minute,
      second: rule.bySecond?.length ? 0 : t.second,
    });
    return [d.calendarId, zone, time];
  });
  return !!byDay && String(a) === String(b) && !datePart(at).monthCode.endsWith("L");
}

/**
 * Whether `after` can start at `at`, an extra date after `until`. No date of the
 * rule is left then, so its pattern does not matter, and with an earlier start a
 * later `until` would bring back old dates. But the rule still has to be valid
 * from there and find dates: a filter with an interval can miss every one.
 */
function endedRuleCanStartAt(at: TemporalPoint, rule: RecurRule): boolean {
  const { byWeekday, byMonth, byMonthDay, byYearDay, byWeekNo } = rule;
  const filtered = [byWeekday, byMonth, byMonthDay, byYearDay, byWeekNo].some((l) => l?.length);
  const place = (p: TemporalPoint) => {
    const { timeZoneId, calendarId } = p as { timeZoneId?: string; calendarId?: string };
    return `${timeZoneId} ${calendarId}`;
  };
  const inLeapMonth = (at as { monthCode?: string }).monthCode?.endsWith("L") ?? false;
  return place(at) === place(rule.start) && !inLeapMonth && ((rule.interval ?? 1) === 1 || !filtered);
}

/**
 * Split a recurring series at an occurrence — the rule algebra behind a
 * "this and following" edit. Returns `before` (occurrences strictly before
 * `at`) and `after` (occurrences from `at` onward); modify `after` to apply the
 * change to this-and-following instances. `at` must be an occurrence of `rule`.
 *
 * `count` is divided so the two halves reproduce the original set, and
 * EXDATE (`exclude`) / RDATE (`include`) entries are partitioned across the cut.
 *
 * `after` starts at `at`, unless the rule does not repeat from there: `at` is an
 * extra date (`include`) beside the pattern, a DST gap moved it, or it is in a
 * leap month in which the rule cannot start. Then `after` starts at an earlier
 * date of the rule, and its `exclude` has the dates before `at`. An edit of such an
 * `after` (another `byHour`, a smaller `interval`, a later `until`, a moved
 * `start`) can bring back a date before `at`, which also uses up one of `count`.
 * If `after.start` is before `at`, look at the first dates after an edit.
 *
 * ```ts
 * const { before, after } = splitSeries(rule, thatTuesday);
 * recur({ ...after, byHour: [15] }); // "this and following" now at 3pm
 * ```
 */
export function splitSeries<T extends TemporalPoint>(
  rule: RecurRule<T>,
  at: T,
): {
  /** Rule covering occurrences strictly before `at`. */
  before: RecurRule<T>;
  /** Rule covering occurrences from `at` onward (edit this for the change). */
  after: RecurRule<T>;
} {
  const upto = recur(rule)
    .takeWhile((o) => cmp(o, at) <= 0)
    .toArray();
  const isOccurrence = upto.length > 0 && cmp(upto[upto.length - 1]!, at) === 0;
  if (!isOccurrence) {
    throw new RangeError("temporals: splitSeries `at` must be an occurrence of the series");
  }
  const kBefore = upto.length - 1;

  // `before` ends exactly at the count of occurrences before `at`.
  const before: RecurRule<T> = { ...rule, count: kBefore, until: undefined };
  const pastUntil = rule.until !== undefined && cmp(at, rule.until) > 0;
  if (pastUntil) {
    // `at` is an extra date after the end of the rule, so that end already bounds `before`.
    before.until = rule.until;
    before.count = undefined;
  }
  // `after` resumes at `at`, or at the last date before it that keeps the pattern,
  // carrying the remaining count (or the original UNTIL).
  const end = pastUntil ? rule.until! : at;
  const ofRule = new Seq<T>(() => ruleDates(rule)).takeWhile((o) => cmp(o, end) <= 0).toArray();
  const last = ofRule.at(-1);
  const extra = last === undefined || cmp(last, at) !== 0;
  let i = ofRule.length - 1;
  while (i >= 0 && !canRestartAt(ofRule[i]!, rule)) i--;
  const startsAtCut = pastUntil ? endedRuleCanStartAt(at, rule) : extra && repeatsFrom(at, rule);
  const after: RecurRule<T> = { ...rule, start: startsAtCut ? at : (ofRule[i] ?? rule.start) };
  const skipped = startsAtCut ? [] : ofRule.slice(Math.max(i, 0)).filter((o) => cmp(o, at) < 0);
  if (rule.count !== undefined) after.count = Math.max(0, rule.count - kBefore);

  if (rule.include) {
    before.include = rule.include.filter((d) => cmp(d, at) < 0);
    after.include = rule.include.filter((d) => cmp(d, at) >= 0);
  }
  if (rule.exclude) {
    before.exclude = rule.exclude.filter((d) => cmp(d, at) < 0);
    after.exclude = rule.exclude.filter((d) => cmp(d, at) >= 0);
  }
  if (skipped.length > 0) after.exclude = [...skipped, ...(after.exclude ?? [])];
  return { before, after };
}

// ---------------------------------------------------------------------------
// RFC 5545 RRULE string interop
// ---------------------------------------------------------------------------

const FREQ_TO_STR: Record<Frequency, string> = {
  yearly: "YEARLY",
  monthly: "MONTHLY",
  weekly: "WEEKLY",
  daily: "DAILY",
  hourly: "HOURLY",
  minutely: "MINUTELY",
  secondly: "SECONDLY",
};
const STR_TO_FREQ: Record<string, Frequency> = {
  YEARLY: "yearly",
  MONTHLY: "monthly",
  WEEKLY: "weekly",
  DAILY: "daily",
  HOURLY: "hourly",
  MINUTELY: "minutely",
  SECONDLY: "secondly",
};

function parseWeekday(token: string): WeekdaySpec {
  const m = /^([+-]?\d+)?(MO|TU|WE|TH|FR|SA|SU)$/.exec(token.trim());
  if (!m) throw new RangeError(`temporals: invalid BYDAY token "${token}"`);
  const weekday = m[2] as Weekday;
  return m[1] ? { weekday, nth: Number(m[1]) } : weekday;
}

function intList(name: string, value: string): number[] {
  return value.split(",").map((s) => {
    const t = s.trim();
    if (!/^[+-]?\d+$/.test(t)) throw new RangeError(`temporals: invalid ${name} value "${value}"`);
    return Number(t);
  });
}

/** A non-negative integer (COUNT, INTERVAL); anything else is rejected, not coerced to NaN. */
function uint(name: string, value: string): number {
  if (!/^\d+$/.test(value)) throw new RangeError(`temporals: invalid ${name} value "${value}"`);
  return Number(value);
}

/**
 * Parse an RFC 5545 RRULE string plus a DTSTART value into a {@link RecurRule}
 * object (so callers can attach `include`/`exclude`/DST policy before running).
 */
export function ruleFromString<T extends TemporalPoint>(rrule: string, dtstart: T): RecurRule<T> {
  const body = rrule.replace(/^RRULE:/i, "");
  const rule: RecurRule<T> = { start: dtstart, freq: "daily" };
  let freqSeen = false;

  for (const part of body.split(";")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    // `part.slice(0, -1)` (what `part.slice(0, eq)` becomes when `eq` is -1,
    // i.e. no "=" in this part) silently drops the part's last character —
    // fall back to the whole part so error messages below quote it intact.
    const name = (eq === -1 ? part : part.slice(0, eq)).trim().toUpperCase();
    const value = eq === -1 ? "" : part.slice(eq + 1).trim();
    switch (name) {
      case "FREQ": {
        const f = STR_TO_FREQ[value.toUpperCase()];
        if (!f) throw new RangeError(`temporals: unsupported FREQ "${value}"`);
        rule.freq = f;
        freqSeen = true;
        break;
      }
      case "INTERVAL":
        rule.interval = uint("INTERVAL", value);
        break;
      case "COUNT":
        rule.count = uint("COUNT", value);
        break;
      case "UNTIL": {
        if (dtstart == null) {
          throw new RangeError("temporals: RRULE has UNTIL but no DTSTART was provided");
        }
        if (kindOf(dtstart) === "zoneddatetime") {
          // RFC 5545 UNTIL is a bare UTC date-time (no `[Time_Zone_ID]`
          // annotation) when DTSTART carries a time zone, but ZonedDateTime.from
          // requires that annotation. Parse it as an Instant (accepts both the
          // basic and extended UTC forms) and re-attach DTSTART's time zone.
          const zdt = dtstart as unknown as Temporal.ZonedDateTime;
          const instantCtor = zdt.toInstant().constructor as unknown as {
            from(s: string): Temporal.Instant;
          };
          rule.until = instantCtor.from(value).toZonedDateTimeISO(zdt.timeZoneId) as unknown as T;
        } else {
          const ctor = (dtstart as unknown as { constructor: { from(s: string): T } })
            .constructor;
          rule.until = ctor.from(value);
        }
        break;
      }
      case "BYMONTH":
        rule.byMonth = intList("BYMONTH", value);
        break;
      case "BYWEEKNO":
        rule.byWeekNo = intList("BYWEEKNO", value);
        break;
      case "BYYEARDAY":
        rule.byYearDay = intList("BYYEARDAY", value);
        break;
      case "BYMONTHDAY":
        rule.byMonthDay = intList("BYMONTHDAY", value);
        break;
      case "BYDAY":
        rule.byWeekday = value.split(",").map(parseWeekday);
        break;
      case "BYHOUR":
        rule.byHour = intList("BYHOUR", value);
        break;
      case "BYMINUTE":
        rule.byMinute = intList("BYMINUTE", value);
        break;
      case "BYSECOND":
        rule.bySecond = intList("BYSECOND", value);
        break;
      case "BYSETPOS":
        rule.bySetPos = intList("BYSETPOS", value);
        break;
      case "WKST":
        rule.weekStart = value.toUpperCase() as Weekday;
        break;
      default:
        throw new RangeError(`temporals: unsupported RRULE part "${name}"`);
    }
  }
  if (!freqSeen) throw new RangeError("temporals: RRULE is missing FREQ");
  return rule;
}

/**
 * Build a {@link recur} sequence from an RFC 5545 RRULE string plus a DTSTART
 * value, e.g. `recurFromString("FREQ=MONTHLY;BYDAY=2TU;COUNT=12", start)`.
 */
export function recurFromString<T extends TemporalPoint>(rrule: string, dtstart: T): Seq<T> {
  return recur(ruleFromString(rrule, dtstart));
}

/**
 * Serialise a rule's recurrence parameters back to an RFC 5545 RRULE string.
 *
 * `until` is written in the RFC 5545 basic form, whole seconds, ISO calendar:
 * `UNTIL=20260106` for a `PlainDate`, `UNTIL=20260106T090000` for a
 * `PlainDateTime`, and UTC (`UNTIL=20260103T110000Z`) for a `ZonedDateTime` or
 * an `Instant`.
 */
export function formatRule(rule: RecurRule): string {
  const parts: string[] = [`FREQ=${FREQ_TO_STR[rule.freq]}`];
  if (rule.interval && rule.interval !== 1) parts.push(`INTERVAL=${rule.interval}`);
  if (rule.count !== undefined) parts.push(`COUNT=${rule.count}`);
  if (rule.until !== undefined) parts.push(`UNTIL=${formatUntil(rule.until)}`);
  if (rule.byMonth) parts.push(`BYMONTH=${rule.byMonth.join(",")}`);
  if (rule.byWeekNo) parts.push(`BYWEEKNO=${rule.byWeekNo.join(",")}`);
  if (rule.byYearDay) parts.push(`BYYEARDAY=${rule.byYearDay.join(",")}`);
  if (rule.byMonthDay) parts.push(`BYMONTHDAY=${rule.byMonthDay.join(",")}`);
  if (rule.byWeekday?.length) { // recur() reads an empty list as no BYDAY
    const tokens = rule.byWeekday.map((w) =>
      typeof w === "string" ? w : `${w.nth ?? ""}${w.weekday}`,
    );
    parts.push(`BYDAY=${tokens.join(",")}`);
  }
  if (rule.byHour) parts.push(`BYHOUR=${rule.byHour.join(",")}`);
  if (rule.byMinute) parts.push(`BYMINUTE=${rule.byMinute.join(",")}`);
  if (rule.bySecond) parts.push(`BYSECOND=${rule.bySecond.join(",")}`);
  if (rule.bySetPos) parts.push(`BYSETPOS=${rule.bySetPos.join(",")}`);
  if (rule.weekStart && rule.weekStart !== "MO") parts.push(`WKST=${rule.weekStart}`);
  return parts.join(";");
}

/** The type of {@link recur}, including its `.fromString` RRULE-string helper. */
export interface RecurFn {
  /** Build a recurrence sequence from a rule object. */
  <T extends TemporalPoint>(rule: RecurRule<T>): Seq<T>;
  /** Build a recurrence sequence from an RFC 5545 RRULE string + DTSTART. */
  fromString<T extends TemporalPoint>(rrule: string, dtstart: T): Seq<T>;
}
// No cast here: a plain assignment is what puts `fromString` into the declared type of `recur`.
recur.fromString = recurFromString;
