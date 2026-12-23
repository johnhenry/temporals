import type { TemporalPoint, Weekday } from "./types.js";
import { add, kindOf, weekdayNumber } from "./internal.js";

/**
 * Calendar rounding and bucketing: `startOf` / `endOf` / `truncate` to a unit,
 * plus quarter and fiscal-period helpers. `endOf` is the **exclusive** upper
 * bound (the start of the next unit), consistent with the library's half-open
 * `[start, end)` convention.
 */

export type CalendarUnit =
  | "year"
  | "fiscalYear"
  | "quarter"
  | "fiscalQuarter"
  | "month"
  | "week"
  | "day"
  | "hour"
  | "minute"
  | "second";

const ZERO_TIME = { hour: 0, minute: 0, second: 0, millisecond: 0, microsecond: 0, nanosecond: 0 };
const ZERO_SUBSECOND = { millisecond: 0, microsecond: 0, nanosecond: 0 };

interface AnyPoint {
  month: number;
  day: number;
  dayOfWeek: number;
  with(fields: object, opts?: object): AnyPoint;
  withPlainDate?(d: unknown): AnyPoint;
  toPlainDate?(): { with(f: object): unknown };
  startOfDay?(): AnyPoint;
  subtract(d: object): AnyPoint;
}

function hasTime(k: ReturnType<typeof kindOf>): boolean {
  return k === "datetime" || k === "zoneddatetime" || k === "time";
}

/** Options for {@link startOf} / {@link endOf} / {@link truncate}. */
export interface CalendarUnitOptions {
  /** First day of the week for the `"week"` unit. Default `"MO"`. */
  weekStart?: Weekday;
  /**
   * Month (1–12) in which the fiscal year starts, for the `"fiscalYear"` and
   * `"fiscalQuarter"` units. Default 1 (the calendar year). Same meaning as the
   * `startMonth` argument of {@link fiscalYearOf} / {@link fiscalQuarterOf}.
   */
  fiscalStartMonth?: number;
}

/**
 * Number of whole months from the start of the fiscal year to the month of
 * `p` (0–11). Fiscal units assume 12-month years, like `fiscalYearOf`.
 */
function fiscalMonthIndex(point: TemporalPoint, k: ReturnType<typeof kindOf>, unit: string, startMonth: number): number {
  if (k === "time" || k === "instant") {
    throw new TypeError(`temporals: startOf("${unit}") is not defined for ${k}`);
  }
  if (!Number.isInteger(startMonth) || startMonth < 1 || startMonth > 12) {
    throw new RangeError(`temporals: fiscalStartMonth must be an integer from 1 to 12, got ${startMonth}`);
  }
  assertTwelveMonths(point, `startOf("${unit}")`);
  return ((point as unknown as { month: number }).month - startMonth + 12) % 12;
}

/**
 * Start of the calendar/clock unit containing `point`.
 *
 * `"fiscalYear"` and `"fiscalQuarter"` use `opts.fiscalStartMonth`: the fiscal
 * year starts on day 1 of that month, and fiscal quarters are the four
 * three-month blocks counted from it (the same buckets `fiscalYearOf` and
 * `fiscalQuarterOf` label).
 */
export function startOf<T extends TemporalPoint>(
  point: T,
  unit: CalendarUnit,
  opts: CalendarUnitOptions = {},
): T {
  const k = kindOf(point);
  const p = point as unknown as AnyPoint;
  const zoned = k === "zoneddatetime";

  // Date-level units, applied to the calendar date then floored to day start.
  const toDayStart = (adjusted: AnyPoint): T => {
    if (zoned) return (adjusted.startOfDay!() as unknown) as T;
    if (hasTime(k)) return (adjusted.with(ZERO_TIME) as unknown) as T;
    return adjusted as unknown as T; // PlainDate / PlainYearMonth
  };

  switch (unit) {
    case "year":
      return toDayStart(p.with({ month: 1, day: 1 }));
    case "fiscalYear":
    case "fiscalQuarter": {
      const index = fiscalMonthIndex(point, k, unit, opts.fiscalStartMonth ?? 1);
      const back = unit === "fiscalYear" ? index : index % 3;
      // Go to day 1 first, so stepping back whole months cannot clamp the day.
      // (A PlainYearMonth has no day to reset.)
      const first = k === "yearmonth" ? p : p.with({ day: 1 });
      return toDayStart(back === 0 ? first : first.subtract({ months: back }));
    }
    case "quarter": {
      const q = Math.floor((p.month - 1) / 3);
      return toDayStart(p.with({ month: q * 3 + 1, day: 1 }));
    }
    case "month":
      // A PlainYearMonth is already the start of its month (and has no day to set).
      return toDayStart(k === "yearmonth" ? p : p.with({ day: 1 }));
    case "week": {
      if (k === "time" || k === "yearmonth") {
        throw new TypeError(`temporals: startOf("week") is not defined for ${k}`);
      }
      const wkst = weekdayNumber(opts.weekStart ?? "MO");
      const offset = (p.dayOfWeek - wkst + 7) % 7;
      return toDayStart(offset === 0 ? p : p.subtract({ days: offset }));
    }
    case "day":
      return toDayStart(p);
    case "hour":
      return hasTime(k) ? ((p.with({ minute: 0, second: 0, ...ZERO_SUBSECOND }) as unknown) as T) : point;
    case "minute":
      return hasTime(k) ? ((p.with({ second: 0, ...ZERO_SUBSECOND }) as unknown) as T) : point;
    case "second":
      return hasTime(k) ? ((p.with({ ...ZERO_SUBSECOND }) as unknown) as T) : point;
    default:
      throw new RangeError(`temporals: unknown calendar unit "${unit}"`);
  }
}

/** Alias of {@link startOf}. */
export const truncate = startOf;

const UNIT_STEP: Record<CalendarUnit, object> = {
  year: { years: 1 },
  fiscalYear: { years: 1 },
  quarter: { months: 3 },
  fiscalQuarter: { months: 3 },
  month: { months: 1 },
  week: { weeks: 1 },
  day: { days: 1 },
  hour: { hours: 1 },
  minute: { minutes: 1 },
  second: { seconds: 1 },
};

/**
 * Exclusive end of the unit containing `point` — i.e. the start of the next
 * unit. Pairs with half-open intervals: `[startOf(p,u), endOf(p,u))`.
 */
export function endOf<T extends TemporalPoint>(
  point: T,
  unit: CalendarUnit,
  opts: CalendarUnitOptions = {},
): T {
  return add(startOf(point, unit, opts), UNIT_STEP[unit]);
}

function assertTwelveMonths(point: TemporalPoint, fn: string): void {
  const n = (point as unknown as { monthsInYear?: number }).monthsInYear;
  if (n !== undefined && n !== 12) {
    throw new RangeError(
      `${fn} assumes 12-month years; this point's year has ${n} months (calendar: ${(point as unknown as { calendarId?: string }).calendarId}).`,
    );
  }
}

/**
 * Calendar quarter (1–4) of a date-bearing point. Assumes 12-month years:
 * throws `RangeError` for a year with a different month count (e.g. a Hebrew
 * leap year) rather than returning a wrong answer.
 */
export function quarterOf(point: TemporalPoint): number {
  assertTwelveMonths(point, "quarterOf");
  const m = (point as unknown as { month: number }).month;
  return Math.floor((m - 1) / 3) + 1;
}

/**
 * Fiscal quarter (1–4) for a fiscal year that starts in `startMonth` (1–12,
 * default 1 = calendar year). e.g. an October start makes Oct–Dec Q1.
 */
export function fiscalQuarterOf(point: TemporalPoint, startMonth = 1): number {
  assertTwelveMonths(point, "fiscalQuarterOf");
  const m = (point as unknown as { month: number }).month;
  const shifted = ((m - startMonth + 12) % 12) + 1;
  return Math.floor((shifted - 1) / 3) + 1;
}

/**
 * Fiscal year label for a fiscal year starting in `startMonth`. Months before
 * the start belong to the fiscal year named for the calendar year they end in.
 */
export function fiscalYearOf(point: TemporalPoint, startMonth = 1): number {
  assertTwelveMonths(point, "fiscalYearOf");
  const p = point as unknown as { month: number; year: number };
  if (startMonth === 1) return p.year;
  return p.month >= startMonth ? p.year + 1 : p.year;
}

/**
 * ISO 8601 week number (1–53) and week-year of a date-bearing point. The
 * week-year can differ from the calendar year near year boundaries
 * (`2027-01-01` is week 53 of 2026). ISO calendar only: throws `RangeError`
 * for other calendars, where week numbering is undefined.
 */
export function isoWeekOf(point: TemporalPoint): { year: number; week: number } {
  const p = point as unknown as { weekOfYear?: number; yearOfWeek?: number };
  if (p.weekOfYear === undefined || p.yearOfWeek === undefined) {
    throw new RangeError("isoWeekOf requires a point in a calendar with ISO week numbering (iso8601)");
  }
  return { year: p.yearOfWeek, week: p.weekOfYear };
}
