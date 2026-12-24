import type { Temporal } from "temporal-polyfill";
import type { TemporalPoint } from "./types.js";
import { kindOf } from "./internal.js";
import { getTemporal } from "./temporal.js";

/**
 * Duration humanising, relative-time formatting, and shorthand parsing.
 * Public entry for the `@johnhenry/temporals/humanize` subpath.
 */

const FIELDS: [string, string, string][] = [
  ["years", "year", "y"],
  ["months", "month", "mo"],
  ["weeks", "week", "w"],
  ["days", "day", "d"],
  ["hours", "hour", "h"],
  ["minutes", "minute", "m"],
  ["seconds", "second", "s"],
  ["milliseconds", "millisecond", "ms"],
  ["microseconds", "microsecond", "µs"],
  ["nanoseconds", "nanosecond", "ns"],
];

const PRECISION_FIELDS = { second: 7, millisecond: 8, microsecond: 9, nanosecond: 10 } as const;

/** Options for {@link humanizeDuration}. */
export interface HumanizeOptions {
  /** Abbreviated form (`2d 3h` instead of `2 days, 3 hours`). */
  short?: boolean;
  /** Keep at most this many (largest) units. */
  max?: number;
  /**
   * Smallest unit to render. Defaults to `"second"`, so sub-second parts of the
   * duration are ignored (the long-standing behaviour). Pass `"millisecond"`,
   * `"microsecond"` or `"nanosecond"` to include them (`1s 500ms`).
   */
  precision?: "second" | "millisecond" | "microsecond" | "nanosecond";
  /**
   * Locale for localized output. When set and the runtime provides
   * `Intl.DurationFormat` (Node 24+/modern browsers), formatting is localized;
   * otherwise it falls back to the built-in English rendering, without an
   * error or warning.
   */
  locale?: string | string[];
}

type DurationFormatCtor = new (
  locales?: string | string[],
  options?: { style?: "long" | "short" | "narrow" | "digital"; secondsDisplay?: "always" | "auto" },
) => { format(input: Record<string, number>): string };

/**
 * A human-readable duration, reading the units present on the `Duration` as-is.
 * Balance/round the duration first if you want e.g. `90 minutes` shown as
 * `1 hour, 30 minutes`.
 */
export function humanizeDuration(duration: Temporal.Duration, opts: HumanizeOptions = {}): string {
  const { short = false, max = Infinity, locale, precision = "second" } = opts;
  const fields = FIELDS.slice(0, PRECISION_FIELDS[precision]);
  const d = duration as unknown as Record<string, number>;

  // Localized path (opt-in): use Intl.DurationFormat when a locale is requested
  // and the runtime supports it; otherwise fall through to English.
  const DF = (Intl as unknown as { DurationFormat?: DurationFormatCtor }).DurationFormat;
  if (locale && DF) {
    const input: Record<string, number> = {};
    let kept = 0;
    for (const [field] of fields) {
      const v = d[field] ?? 0;
      if (v === 0) continue;
      input[field] = v;
      if (++kept >= max) break;
    }
    const style = short ? "narrow" : "long";
    // Nothing to show (a zero duration, or only parts below `precision`):
    // Intl.DurationFormat rejects an empty record, so ask for "0 seconds".
    if (kept === 0) return new DF(locale, { style, secondsDisplay: "always" }).format({ seconds: 0 });
    return new DF(locale, { style }).format(input);
  }

  const parts: string[] = [];
  for (const [field, long, abbr] of fields) {
    const v = d[field] ?? 0;
    if (v === 0) continue;
    parts.push(short ? `${v}${abbr}` : `${v} ${long}${Math.abs(v) === 1 ? "" : "s"}`);
    if (parts.length >= max) break;
  }
  if (parts.length === 0) return short ? "0s" : "0 seconds";
  return parts.join(short ? " " : ", ");
}

const REL_ORDER: [string, Intl.RelativeTimeFormatUnit][] = [
  ["years", "year"],
  ["months", "month"],
  ["weeks", "week"],
  ["days", "day"],
  ["hours", "hour"],
  ["minutes", "minute"],
  ["seconds", "second"],
];

/** Options for {@link formatRelative} / {@link fromNow}. */
export interface RelativeOptions {
  /** BCP-47 locale(s) passed to `Intl.RelativeTimeFormat`. */
  locale?: string | string[];
  /** `"auto"` (default) allows "yesterday"/"tomorrow"; `"always"` forces "N units". */
  numeric?: "always" | "auto";
}

/**
 * Format `to` relative to `from` ("in 5 minutes", "3 days ago") via
 * `Intl.RelativeTimeFormat`, using the largest non-zero unit.
 */
export function formatRelative<T extends TemporalPoint>(from: T, to: T, opts: RelativeOptions = {}): string {
  const k = kindOf(from);
  const largestUnit = k === "time" || k === "instant" ? "hour" : "year";
  const dur = (from as unknown as { until(o: T, opt: object): Temporal.Duration }).until(to, {
    largestUnit,
  });
  const rtf = new Intl.RelativeTimeFormat(opts.locale as string | undefined, {
    numeric: opts.numeric ?? "auto",
  });
  const fields = dur as unknown as Record<string, number>;
  for (const [field, unit] of REL_ORDER) {
    let v = fields[field] ?? 0;
    if (v !== 0 && field === "days" && (k === "zoneddatetime" || k === "datetime")) {
      // `until` counts elapsed 24h spans ("1 day 23 hours" for 47h); relative
      // days are calendar days, so count date boundaries in the target's zone.
      v = calendarDays(from, to);
    }
    if (v !== 0) return rtf.format(v, unit);
  }
  return rtf.format(0, "second");
}

/** Signed number of calendar dates from `from` to `to`, in `to`'s time zone. */
function calendarDays<T extends TemporalPoint>(from: T, to: T): number {
  type DateLike = { toPlainDate(): Temporal.PlainDate };
  type Zoned = DateLike & { withTimeZone(tz: string): DateLike; timeZoneId: string };
  const f = kindOf(from) === "zoneddatetime" ? (from as unknown as Zoned).withTimeZone((to as unknown as Zoned).timeZoneId) : (from as unknown as DateLike);
  return f.toPlainDate().until((to as unknown as DateLike).toPlainDate(), { largestUnit: "day" }).days;
}

function nowLike<T extends TemporalPoint>(point: T): T {
  const Now = getTemporal().Now;
  switch (kindOf(point)) {
    case "date":
      return Now.plainDateISO() as unknown as T;
    case "datetime":
      return Now.plainDateTimeISO() as unknown as T;
    case "zoneddatetime":
      return Now.zonedDateTimeISO((point as unknown as Temporal.ZonedDateTime).timeZoneId) as unknown as T;
    case "time":
      return Now.plainTimeISO() as unknown as T;
    case "instant":
      return Now.instant() as unknown as T;
    default:
      throw new TypeError("temporals: fromNow() is not defined for PlainYearMonth");
  }
}

/** Format `point` relative to now ("in 2 hours", "5 days ago"). */
export function fromNow<T extends TemporalPoint>(point: T, opts?: RelativeOptions): string {
  return formatRelative(nowLike(point), point, opts);
}

const DURATION_UNITS: Record<string, string> = {};
for (const [field, names] of [
  ["years", "y yr yrs year years"],
  ["months", "mo mos month months"],
  ["weeks", "w wk wks week weeks"],
  ["days", "d day days"],
  ["hours", "h hr hrs hour hours"],
  ["minutes", "m min mins minute minutes"],
  ["seconds", "s sec secs second seconds"],
  ["milliseconds", "ms msec msecs millisecond milliseconds"],
] as const) {
  for (const name of names.split(" ")) DURATION_UNITS[name] = field;
}

/**
 * Parse a shorthand duration string (`"1h30m"`, `"2d"`, `"1h 30m 15s"`) into a
 * `Temporal.Duration`. Units: `y mo w d h m s ms` (`m` = minutes, `mo` = months),
 * or their English words (`"90 seconds"`, `"2 hours, 3 minutes"`). Parts may be
 * separated by spaces, commas or `and`. The whole string must be made of such
 * parts with whole-number values; anything else throws a `RangeError`.
 */
export function parseDuration(text: string): Temporal.Duration {
  const fields: Record<string, number> = {};
  const re = /\s*(?:and\b\s*)?(-?\d+(?:\.\d+)?)\s*([a-z]+)\s*,?/giy;
  let match: RegExpExecArray | null;
  let end = 0;
  while ((match = re.exec(text)) !== null) {
    end = re.lastIndex;
    const unit = DURATION_UNITS[match[2]!.toLowerCase()];
    if (!unit) throw new RangeError(`temporals: unknown duration unit "${match[2]}"`);
    const n = Number(match[1]);
    if (!Number.isInteger(n)) {
      throw new RangeError(`temporals: duration values must be whole numbers ("${match[1]}${match[2]}")`);
    }
    fields[unit] = (fields[unit] ?? 0) + n;
  }
  if (end === 0 || text.slice(end).trim() !== "") {
    throw new RangeError(`temporals: could not parse duration "${text}"`);
  }
  return getTemporal().Duration.from(fields);
}
