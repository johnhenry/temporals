import type { Temporal } from "temporal-polyfill";
import type { DurationLike, Weekday } from "./types.js";
import { add, cmp, scaleDuration, weekdayNumber } from "./internal.js";
import { Interval } from "./interval.js";
import { IntervalSet } from "./interval-set.js";
import { range } from "./range.js";
import type { Seq } from "./seq.js";
import { getTemporal } from "./temporal.js";

/**
 * Working-time: business-day calendars (weekends + holidays), holiday rules
 * (which reuse the same nth-weekday logic as RRULE), working-hours windows, and
 * elapsed business-time between two instants.
 *
 * Public entry for the `@johnhenry/temporals/business` subpath.
 */

type PlainDate = Temporal.PlainDate;
type ZDT = Temporal.ZonedDateTime;

function pd(): typeof Temporal.PlainDate {
  return getTemporal().PlainDate;
}

/**
 * Weekend-observance rule for a holiday landing on a weekend.
 * `"us"` (a.k.a. `true`): Sat→Fri, Sun→Mon. `"uk"`: Sat & Sun → next Monday.
 */
export type Observed = boolean | "us" | "uk";

function applyObserved(date: PlainDate, observed: Observed): PlainDate {
  if (!observed) return date;
  const style = observed === "uk" ? "uk" : "us";
  if (date.dayOfWeek === 6) return style === "uk" ? date.add({ days: 2 }) : date.subtract({ days: 1 });
  if (date.dayOfWeek === 7) return date.add({ days: 1 }); // Sun → Mon (both styles)
  return date;
}

/** A rule that yields a holiday's date in a given year, or null if it doesn't occur. */
export type HolidayRule = (year: number) => Temporal.PlainDate | null;

/** A holiday on a fixed month/day (e.g. Jan 1), optionally shifted off weekends. */
export function fixedHoliday(month: number, day: number, opts: { observed?: Observed } = {}): HolidayRule {
  return (year) => {
    const d = pd().from({ year, month, day }, { overflow: "reject" });
    return applyObserved(d, opts.observed ?? false);
  };
}

/**
 * A holiday computed from Western (Gregorian) Easter Sunday plus an offset in
 * days (e.g. `-2` for Good Friday, `+1` for Easter Monday).
 */
export function easterHoliday(offsetDays = 0, opts: { observed?: Observed } = {}): HolidayRule {
  return (year) => {
    // Anonymous Gregorian computus.
    const a = year % 19;
    const b = Math.floor(year / 100);
    const c = year % 100;
    const d = Math.floor(b / 4);
    const e = b % 4;
    const f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4);
    const k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31);
    const day = ((h + l - 7 * m + 114) % 31) + 1;
    const easter = pd().from({ year, month, day }).add({ days: offsetDays });
    return applyObserved(easter, opts.observed ?? false);
  };
}

/**
 * A holiday on the nth weekday of a month (e.g. 4th Thursday of November;
 * `nth: -1` for the last). Same semantics as RRULE `byWeekday` nth.
 */
export function nthWeekdayHoliday(
  month: number,
  weekday: Weekday,
  nth: number,
  opts: { observed?: Observed } = {},
): HolidayRule {
  const wd = weekdayNumber(weekday);
  return (year) => {
    const first = pd().from({ year, month, day: 1 });
    const dim = first.daysInMonth;
    const firstOfWeekday = 1 + ((wd - first.dayOfWeek + 7) % 7);
    let day: number;
    if (nth > 0) {
      day = firstOfWeekday + (nth - 1) * 7;
      if (day > dim) return null;
    } else {
      const last = firstOfWeekday + Math.floor((dim - firstOfWeekday) / 7) * 7;
      day = last + (nth + 1) * 7;
      if (day < 1) return null;
    }
    return applyObserved(first.with({ day }), opts.observed ?? false);
  };
}

/** A set of holiday rules with a fast per-date lookup. */
export class Holidays {
  private readonly rules: HolidayRule[];
  private readonly cache = new Map<number, Set<string>>();

  constructor(rules: HolidayRule[]) {
    this.rules = rules;
  }

  /** Build a holiday set from rules. */
  static of(...rules: HolidayRule[]): Holidays {
    return new Holidays(rules);
  }

  private yearSet(year: number): Set<string> {
    let set = this.cache.get(year);
    if (!set) {
      set = new Set(
        this.rules.map((r) => r(year)).filter((d): d is PlainDate => d !== null).map((d) => d.toString()),
      );
      this.cache.set(year, set);
    }
    return set;
  }

  /** Whether the given calendar date is a holiday. */
  has(date: PlainDate): boolean {
    // A rule invoked with nominal year N can produce a date landing in
    // calendar year N-1 or N+1 (e.g. a fixed holiday with `observed: true`
    // shifting backward across the year boundary, such as New Year's Day
    // falling on a Saturday observed on Dec 31 of the prior year). Since
    // `yearSet` caches each rule's output keyed by the *input* year, check
    // the date's own year plus both neighbors rather than assuming a rule's
    // output always stays within the year it was computed for.
    const s = date.toString();
    return (
      this.yearSet(date.year).has(s) ||
      this.yearSet(date.year - 1).has(s) ||
      this.yearSet(date.year + 1).has(s)
    );
  }

  /** All holiday dates in a year, sorted. */
  inYear(year: number): PlainDate[] {
    return [...this.yearSet(year)].map((s) => pd().from(s)).sort((a, b) => cmp(a, b));
  }
}

/** The 11 US federal holidays (weekend-observed), ready to drop into a calendar. */
export function usFederalHolidays(): Holidays {
  return Holidays.of(
    fixedHoliday(1, 1, { observed: true }), // New Year's Day
    nthWeekdayHoliday(1, "MO", 3), // Martin Luther King Jr. Day
    nthWeekdayHoliday(2, "MO", 3), // Washington's Birthday
    nthWeekdayHoliday(5, "MO", -1), // Memorial Day
    fixedHoliday(6, 19, { observed: true }), // Juneteenth
    fixedHoliday(7, 4, { observed: true }), // Independence Day
    nthWeekdayHoliday(9, "MO", 1), // Labor Day
    nthWeekdayHoliday(10, "MO", 2), // Columbus Day
    fixedHoliday(11, 11, { observed: true }), // Veterans Day
    nthWeekdayHoliday(11, "TH", 4), // Thanksgiving
    fixedHoliday(12, 25, { observed: true }), // Christmas
  );
}

/**
 * Two consecutive holidays that each get their own substitute day (Christmas Day
 * and Boxing Day in the UK and Canada; in Scotland also 1 and 2 January). When either lands on a
 * weekend it is observed two days later, so a weekend pair never shares one
 * Monday the way two `observed: "uk"` rules would: a weekend 25 December is
 * observed on the 27th, a weekend 26 December on the 28th.
 */
function pairedHolidays(month: number, day: number): [HolidayRule, HolidayRule] {
  const shifted = (dayOfMonth: number): HolidayRule => (year) => {
    const d = pd().from({ year, month, day: dayOfMonth });
    return d.dayOfWeek >= 6 ? d.add({ days: 2 }) : d;
  };
  return [shifted(day), shifted(day + 1)];
}

/** A region with its own bank holidays, for {@link ukBankHolidays}. */
export type UkRegion = "england-wales" | "scotland" | "northern-ireland";

/**
 * UK bank holidays for one region (default `"england-wales"`), with substitute
 * days for holidays that land on a weekend.
 *
 * - `"england-wales"`: New Year's Day, Good Friday, Easter Monday, Early May
 *   (first Monday of May), Spring (last Monday of May), Summer (last Monday of
 *   August), Christmas Day and Boxing Day.
 * - `"northern-ireland"`: the same, plus St Patrick's Day (17 March) and the
 *   Battle of the Boyne (12 July).
 * - `"scotland"`: New Year's Day, 2 January, Good Friday, Early May, Spring,
 *   Summer (*first* Monday of August), St Andrew's Day (30 November), Christmas
 *   Day and Boxing Day. Easter Monday is not a bank holiday there.
 *
 * Rule-based only: one-off days set by royal proclamation (for example the
 * moved or extra days of 2002, 2012, 2020, 2022 and 2023, or Scotland's
 * 15 June 2026) are not included; the README shows how to add one. Any other
 * region throws `RangeError`.
 */
export function ukBankHolidays(region: UkRegion = "england-wales"): Holidays {
  const goodFriday = easterHoliday(-2);
  const earlyMay = nthWeekdayHoliday(5, "MO", 1);
  const spring = nthWeekdayHoliday(5, "MO", -1);
  const christmasAndBoxingDay = pairedHolidays(12, 25);

  if (region === "scotland") {
    return Holidays.of(
      ...pairedHolidays(1, 1), // New Year's Day, 2 January
      goodFriday,
      earlyMay,
      spring,
      nthWeekdayHoliday(8, "MO", 1), // Summer bank holiday
      fixedHoliday(11, 30, { observed: "uk" }), // St Andrew's Day
      ...christmasAndBoxingDay,
    );
  }
  if (region !== "england-wales" && region !== "northern-ireland") {
    throw new RangeError(
      `temporals: ukBankHolidays region "${String(region)}" is not supported (use "england-wales", "scotland" or "northern-ireland")`,
    );
  }
  const regional =
    region === "northern-ireland"
      ? [
          fixedHoliday(3, 17, { observed: "uk" }), // St Patrick's Day
          fixedHoliday(7, 12, { observed: "uk" }), // Battle of the Boyne
        ]
      : [];
  return Holidays.of(
    fixedHoliday(1, 1, { observed: "uk" }), // New Year's Day
    goodFriday,
    easterHoliday(1), // Easter Monday
    earlyMay,
    spring,
    nthWeekdayHoliday(8, "MO", -1), // Summer bank holiday
    ...regional,
    ...christmasAndBoxingDay,
  );
}

/**
 * The Monday before 25 May (Victoria Day): the 18th to the 24th, so not always
 * the third or the last Monday of the month.
 */
const victoriaDay: HolidayRule = (year) => {
  const d = pd().from({ year, month: 5, day: 24 });
  return d.subtract({ days: d.dayOfWeek - 1 });
};

/**
 * The 10 Canadian federal general holidays (Canada Labour Code): New Year's Day,
 * Good Friday, Victoria Day, Canada Day, Labour Day, National Day for Truth and
 * Reconciliation (30 September), Thanksgiving, Remembrance Day, Christmas Day
 * and Boxing Day.
 *
 * A holiday on a weekend is observed on the next working day, and a weekend
 * Christmas and Boxing Day on the next two. The Code itself lets an employer
 * choose the working day before or after; moving forward is what federal public
 * service agreements and Payments Canada do.
 *
 * Provincial holidays are not included, nor are Easter Monday and the Civic
 * Holiday in August, which some federal employers and calendars add. Today's
 * rules apply to every year: 30 September, a holiday since 2021, is included
 * in earlier years too.
 */
export function canadaFederalHolidays(): Holidays {
  const nextWorkingDay = { observed: "uk" } as const; // Saturday and Sunday both move to Monday
  return Holidays.of(
    fixedHoliday(1, 1, nextWorkingDay), // New Year's Day
    easterHoliday(-2), // Good Friday
    victoriaDay,
    fixedHoliday(7, 1, nextWorkingDay), // Canada Day
    nthWeekdayHoliday(9, "MO", 1), // Labour Day
    fixedHoliday(9, 30, nextWorkingDay), // National Day for Truth and Reconciliation
    nthWeekdayHoliday(10, "MO", 2), // Thanksgiving
    fixedHoliday(11, 11, nextWorkingDay), // Remembrance Day
    ...pairedHolidays(12, 25), // Christmas Day and Boxing Day
  );
}

const SAFETY = 4000; // ~10y — guards against a pathological all-non-business config

/** A business-day calendar: weekends plus optional holidays. */
export class BusinessCalendar {
  private readonly weekend: Set<number>;
  private readonly holidays?: Holidays;

  constructor(opts: { weekend?: Weekday[]; holidays?: Holidays } = {}) {
    const wk = opts.weekend ?? (["SA", "SU"] as Weekday[]);
    this.weekend = new Set(wk.map(weekdayNumber));
    this.holidays = opts.holidays;
  }

  private toDate(date: PlainDate | ZDT | Temporal.PlainDateTime): PlainDate {
    const anyD = date as unknown as { toPlainDate?: () => PlainDate };
    return anyD.toPlainDate ? anyD.toPlainDate() : (date as PlainDate);
  }

  /** Whether `date` is a working day (not a weekend, not a holiday). */
  isBusinessDay(date: PlainDate | ZDT | Temporal.PlainDateTime): boolean {
    const d = this.toDate(date);
    if (this.weekend.has(d.dayOfWeek)) return false;
    return !this.holidays?.has(d);
  }

  /** The next business day strictly after `date`. */
  nextBusinessDay(date: PlainDate): PlainDate {
    let d = date.add({ days: 1 });
    for (let i = 0; i < SAFETY; i++, d = d.add({ days: 1 })) if (this.isBusinessDay(d)) return d;
    throw new RangeError("temporals: no business day found (check weekend/holiday config)");
  }

  /** The previous business day strictly before `date`. */
  previousBusinessDay(date: PlainDate): PlainDate {
    let d = date.subtract({ days: 1 });
    for (let i = 0; i < SAFETY; i++, d = d.subtract({ days: 1 })) if (this.isBusinessDay(d)) return d;
    throw new RangeError("temporals: no business day found (check weekend/holiday config)");
  }

  /** Move `n` business days from `date` (negative goes backward). */
  addBusinessDays(date: PlainDate, n: number): PlainDate {
    let d = date;
    const step = n >= 0 ? 1 : -1;
    for (let remaining = Math.abs(n); remaining > 0; remaining--) {
      d = step > 0 ? this.nextBusinessDay(d) : this.previousBusinessDay(d);
    }
    return d;
  }

  /** Count of business days in `[start, end)`. */
  businessDaysBetween(start: PlainDate, end: PlainDate): number {
    let count = 0;
    for (let d = start; cmp(d, end) < 0; d = d.add({ days: 1 })) if (this.isBusinessDay(d)) count++;
    return count;
  }

  /** A lazy sequence of business days in `[start, end)` (or unbounded from `start`). */
  businessDays(opts: { start: PlainDate; end?: PlainDate }): Seq<PlainDate> {
    return range({ start: opts.start, end: opts.end, step: { days: 1 } }).filter((d) =>
      this.isBusinessDay(d),
    );
  }

  /**
   * The nth business day of a month (1-based; negative counts from the end,
   * `-1` = last business day), or `null` if the month has fewer. Handy for
   * payroll / settlement rules.
   */
  nthBusinessDay(year: number, month: number, n: number): PlainDate | null {
    const first = getTemporal().PlainDate.from({ year, month, day: 1 });
    const days: PlainDate[] = [];
    for (let day = 1; day <= first.daysInMonth; day++) {
      const d = first.with({ day });
      if (this.isBusinessDay(d)) days.push(d);
    }
    const idx = n > 0 ? n - 1 : days.length + n;
    return days[idx] ?? null;
  }
}

/** A working-hours window as `"HH:MM"` open/close local times. */
export type Window = [open: string, close: string];

/**
 * How a window's wall-clock open/close time resolves on a DST transition day,
 * mirroring `Temporal`'s `disambiguation`:
 * - `"compatible"` (default): a skipped time moves forward, a repeated time uses the first occurrence.
 * - `"earlier"`: a skipped time moves back by the gap, a repeated time uses the first occurrence.
 * - `"later"`: a skipped time moves forward, a repeated time uses the second occurrence.
 * - `"reject"`: throw a `RangeError` if a window boundary is skipped or repeated.
 */
export type DstPolicy = "compatible" | "earlier" | "later" | "reject";

/** Daily working-hours windows, evaluated in the zone of the instants you pass. */
export class WorkingHours {
  private readonly windows: Window[];
  private readonly calendar?: BusinessCalendar;
  private readonly dst: DstPolicy;

  constructor(opts: { windows?: Window[]; calendar?: BusinessCalendar; dst?: DstPolicy } = {}) {
    this.dst = opts.dst ?? "compatible";
    this.windows = (opts.windows ?? [["09:00", "17:00"]]).slice().sort((a, b) => a[0].localeCompare(b[0]));
    this.calendar = opts.calendar;
  }

  private dayWindows(date: PlainDate, timeZone: string): Interval<ZDT>[] {
    // The window is attributed to its *start* day's business-day status.
    if (this.calendar && !this.calendar.isBusinessDay(date)) return [];
    const T = getTemporal();
    return this.windows.map(([open, close]) => {
      const openT = T.PlainTime.from(open);
      const closeT = T.PlainTime.from(close);
      const crosses = T.PlainTime.compare(closeT, openT) <= 0; // e.g. 22:00–06:00
      const disambiguation = this.dst;
      const s = date.toPlainDateTime(openT).toZonedDateTime(timeZone, { disambiguation });
      const e = (crosses ? date.add({ days: 1 }) : date)
        .toPlainDateTime(closeT)
        .toZonedDateTime(timeZone, { disambiguation });
      return new Interval<ZDT>(s, e);
    });
  }

  /** Working intervals clipped to `[start, end)`, in `start`'s time zone. */
  intervalsBetween(start: ZDT, end: ZDT): IntervalSet<ZDT> {
    const tz = start.timeZoneId;
    const endDate = end.toPlainDate();
    const all: Interval<ZDT>[] = [];
    // Start one day early so a window that began the previous day (overnight
    // shift) and bleeds into [start, end) is captured; clipping trims it.
    for (let d = start.toPlainDate().subtract({ days: 1 }); cmp(d, endDate) <= 0; d = d.add({ days: 1 })) {
      all.push(...this.dayWindows(d, tz));
    }
    return IntervalSet.from(all).intersection(IntervalSet.from([new Interval<ZDT>(start, end)]));
  }

  /** Whether an instant falls within working hours (and a business day). */
  isOpen(instant: ZDT): boolean {
    const tz = instant.timeZoneId;
    const d = instant.toPlainDate();
    // Check the previous day too, for overnight windows.
    const wins = [...this.dayWindows(d.subtract({ days: 1 }), tz), ...this.dayWindows(d, tz)];
    return wins.some((iv) => iv.contains(instant));
  }

  /** The next instant that is open — `instant` itself if already open — or undefined within a year. */
  nextOpen(instant: ZDT): ZDT | undefined {
    return this.intervalsBetween(instant, instant.add({ days: 366 })).intervals[0]?.start;
  }
}

/** Elapsed working time in `[start, end)` under the given working hours. */
export function businessDuration(start: ZDT, end: ZDT, hours: WorkingHours): Temporal.Duration {
  return hours.intervalsBetween(start, end).totalDuration();
}

/** A schedulable participant: their working hours, zone, and (optional) busy blocks. */
export interface Participant {
  /** The participant's working hours (evaluated in their `timeZone`). */
  hours: WorkingHours;
  /** The participant's IANA zone. Defaults to the `within` window's zone. */
  timeZone?: string;
  /** Already-booked intervals to treat as unavailable. */
  busy?: IntervalSet<ZDT>;
}

/**
 * A candidate meeting window, enriched so ranking is trivial for the caller.
 * `start`/`end` mirror `interval` for convenience.
 */
export interface MeetingSlot {
  /** The candidate window (with `step`: one meeting of exactly `duration`). */
  interval: Interval<ZDT>;
  /** Window start, in the `within` window's zone (mirrors `interval.start`). */
  start: ZDT;
  /** Window end, in the `within` window's zone (mirrors `interval.end`). */
  end: ZDT;
  /** The slot's start as a wall-clock time in each participant's zone (participant order). */
  localStarts: Temporal.PlainTime[];
  /** Earliest local start hour across participants — for "not too early for anyone" scoring. */
  earliestLocalHour: number;
  /** Latest local start hour across participants — for "not too late for anyone" scoring. */
  latestLocalHour: number;
  /** The whole free window this slot was cut from. Only present when `step` is set. */
  window?: Interval<ZDT>;
}

/** Rates a slot; higher is better. The built-in scores are between 0 and 1. */
export type MeetingScore = (slot: MeetingSlot) => number;

/** One entry of the `scorers` option of {@link meetingSlots}. */
export interface MeetingScorer {
  /** The score function, for example {@link preferMornings} or your own. */
  score: MeetingScore;
  /** Multiplies the score before the scorers are summed. Default 1. */
  weight?: number;
}

/** Options for {@link meetingSlots}. */
export interface MeetingSlotsOptions {
  /** Everyone who has to be working and free. */
  participants: Participant[];
  /** The span to search. Its start's zone is the zone of the returned slots. */
  within: Interval<ZDT>;
  /** The length of the meeting. */
  duration: DurationLike;
  /** Return at most this many slots (the best ones when `scorers` is set). */
  limit?: number;
  /**
   * Cut each free window into meetings of exactly `duration`, one starting every
   * `step` from the window's start. Without it a slot is a whole free window.
   */
  step?: DurationLike;
  /**
   * Order the slots by the weighted sum of these scores, highest first; equal
   * sums stay in chronological order. Usually combined with `step`, since
   * without it the scorers can only compare whole windows by their start.
   */
  scorers?: MeetingScorer[];
}

/**
 * Candidate meeting windows within `within` during which **every** participant
 * is both working and free, and which are at least `duration` long — earliest
 * first. Each participant's hours are evaluated in their own zone; comparison is
 * by instant. Slots come enriched with per-participant local times so callers
 * can rank by preference/fairness.
 *
 * Ranking is opt-in: `step` turns each window into `duration`-long candidates and
 * `scorers` orders them. Every candidate in `within` is then scored before
 * `limit` applies, so the cost grows with the length of `within` over `step`.
 */
export function meetingSlots(opts: MeetingSlotsOptions): MeetingSlot[] {
  const { participants, within, duration, limit = Infinity, step } = opts;
  if (step !== undefined && cmp(add(within.start, step), within.start) <= 0) {
    throw new RangeError("temporals: meetingSlots step must be a positive duration");
  }
  if (participants.length === 0) return [];
  const defaultTz = within.start.timeZoneId;

  let common: IntervalSet<ZDT> | undefined;
  for (const p of participants) {
    const tz = p.timeZone ?? defaultTz;
    const free = p.hours
      .intervalsBetween(within.start.withTimeZone(tz), within.end.withTimeZone(tz))
      .difference(p.busy ?? IntervalSet.empty<ZDT>());
    common = common ? common.intersection(free) : free;
  }
  if (!common) return [];

  const toSlot = (start: ZDT, end: ZDT): MeetingSlot => {
    const localStarts = participants.map((p) => start.withTimeZone(p.timeZone ?? defaultTz).toPlainTime());
    const hours = localStarts.map((t) => t.hour);
    return {
      interval: new Interval<ZDT>(start, end),
      start,
      end,
      localStarts,
      earliestLocalHour: Math.min(...hours),
      latestLocalHour: Math.max(...hours),
    };
  };

  const neededMs = within.start.add(duration).epochMilliseconds - within.start.epochMilliseconds;
  function* candidates(windows: IntervalSet<ZDT>): Generator<MeetingSlot> {
    for (const iv of windows) {
      if (iv.end.epochMilliseconds - iv.start.epochMilliseconds < neededMs) continue;
      // Normalise endpoints to the window's zone so `start`/`end` are predictable
      // (the intersection can otherwise inherit any participant's zone).
      const start = iv.start.withTimeZone(defaultTz);
      const end = iv.end.withTimeZone(defaultTz);
      if (step === undefined) {
        yield toSlot(start, end);
        continue;
      }
      const window = new Interval<ZDT>(start, end);
      for (let n = 0; ; n++) {
        const from = n === 0 ? start : add(start, scaleDuration(step, n));
        const to = from.add(duration);
        if (cmp(to, end) > 0) break;
        yield { ...toSlot(from, to), window };
      }
    }
  }

  if (opts.scorers?.length) return rankSlots([...candidates(common)], opts.scorers).slice(0, Math.max(0, limit));

  const out: MeetingSlot[] = [];
  for (const slot of candidates(common)) {
    out.push(slot);
    if (out.length >= limit) break;
  }
  return out;
}

/** Order slots by descending weighted score; the sort is stable, so ties stay chronological. */
function rankSlots(slots: MeetingSlot[], scorers: MeetingScorer[]): MeetingSlot[] {
  const scored = slots.map((slot) => {
    let total = 0;
    for (const { score, weight = 1 } of scorers) total += weight * score(slot);
    if (Number.isNaN(total)) throw new RangeError("temporals: a meetingSlots scorer returned NaN");
    return { slot, total };
  });
  scored.sort((a, b) => (a.total === b.total ? 0 : a.total > b.total ? -1 : 1));
  return scored.map((s) => s.slot);
}

/** Time of day in hours, with a fraction (09:30 is 9.5). */
function hourOfDay(t: Temporal.PlainTime): number {
  return t.hour + t.minute / 60 + t.second / 3600;
}

/**
 * Score for {@link meetingSlots}: earlier in the day is better, averaged over the
 * participants' local start times. A 05:00 start scores 1, falling evenly to 0 at
 * midnight; a start between midnight and 05:00 is night, not morning, and scores 0.
 */
export function preferMornings(slot: MeetingSlot): number {
  const scores = slot.localStarts.map((t) => {
    const h = hourOfDay(t);
    return h < 5 ? 0 : 1 - (h - 5) / 19;
  });
  return scores.reduce((a, b) => a + b, 0) / scores.length;
}

/**
 * Score for {@link meetingSlots}: judges a slot by its worst-off participant, the
 * one whose local start is furthest from midday. 1 when everyone starts at noon,
 * 0 when someone starts at midnight, so an early start for one side and a late one
 * for the other are balanced instead of one side taking all of it.
 */
export function timezoneFairness(slot: MeetingSlot): number {
  return 1 - Math.max(...slot.localStarts.map((t) => Math.abs(hourOfDay(t) - 12))) / 12;
}

/**
 * Score for {@link meetingSlots}: keeps the free time that is left in one piece.
 * 1 when the slot touches an end of its free window (or fills it), 0 when it sits
 * in the middle and leaves two equal halves. Needs `step`: a slot without a
 * `window` is a whole free window, so it always scores 1. The window is the time
 * *everyone* is free, not each participant's own calendar.
 */
export function minimizeFragmentation(slot: MeetingSlot): number {
  if (!slot.window) return 1;
  const before = slot.start.epochMilliseconds - slot.window.start.epochMilliseconds;
  const after = slot.window.end.epochMilliseconds - slot.end.epochMilliseconds;
  const left = before + after;
  return left === 0 ? 1 : 1 - (2 * Math.min(before, after)) / left;
}
