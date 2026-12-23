import type { Temporal } from "temporal-polyfill";
import type { TemporalPoint, Weekday, WeekdaySpec } from "./types.js";
import type { RecurRule } from "./recur.js";
import { parseCron, type DayField, type ParsedCron } from "./cron.js";

/**
 * Best-effort humaniser and cron↔RRULE converters. Conversions are inherently
 * lossy — cron and RRULE have different models (matching vs stepping, the
 * day-of-month/day-of-week OR quirk, clock-alignment) — so the converters cover
 * the common patterns and return `null` when they can't map faithfully rather
 * than guessing.
 */

const DOW_FULL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH_FULL = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const ORDINAL = ["", "first", "second", "third", "fourth", "fifth"];
const CRON_DOW_TO_RRULE: Weekday[] = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const RRULE_TO_CRON_DOW: Record<Weekday, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

const pad = (n: number) => String(n).padStart(2, "0");
const sorted = (s: Set<number>) => [...s].sort((a, b) => a - b);

function listNames(values: number[], names: string[]): string {
  const labels = values.map((v) => names[v] ?? String(v));
  if (labels.length === 1) return labels[0]!;
  if (labels.length === 2) return `${labels[0]} and ${labels[1]}`;
  return `${labels.slice(0, -1).join(", ")}, and ${labels.at(-1)}`;
}

/** A single-token step expression: `*\/n`, `a-b/n`, or `a/n` (= `a`..max). */
interface Step {
  n: number;
  from: number;
  to: number;
  /** Covers the field's whole range (`*\/n`, `min/n`, `min-max/n`). */
  full: boolean;
}

/**
 * Parse `token` as a step over [min, max]. Returns `null` for anything else
 * (lists, plain values, named values, `n = 1`) so callers fall back to the
 * literal description. With `period`, a full-range step is only accepted when it
 * divides the period evenly: `*\/45` minutes is `:00` and `:45`, not "every 45".
 */
function stepOf(token: string | undefined, min: number, max: number, period?: number): Step | null {
  const m = token ? /^(\*|\d+|\d+-\d+)\/(\d+)$/.exec(token) : null;
  if (!m) return null;
  const n = Number(m[2]);
  if (n < 2) return null;
  let from = min;
  let to = max;
  if (m[1] !== "*") {
    const [a, b] = m[1]!.split("-");
    from = Number(a);
    if (b !== undefined) to = Number(b);
  }
  const full = from === min && to === max;
  if (full && period !== undefined && period % n !== 0) return null;
  return { n, from, to, full };
}

function ordinal(n: number): string {
  const r = n % 100;
  if (r >= 11 && r <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10 > 3 ? 0 : n % 10]}`;
}

/** English for the seconds field alone, or `null` when it adds nothing ("0"). */
function describeSeconds(p: ParsedCron, token: string): string | null {
  if (p.second.wildcard) return "every second";
  const step = stepOf(token, 0, 59, 60);
  if (step) {
    return step.full ? `every ${step.n} seconds` : `every ${step.n} seconds from ${step.from} through ${step.to}`;
  }
  const secs = sorted(p.second.values);
  if (secs.length === 1) return secs[0] === 0 ? null : `at second ${secs[0]}`;
  const contiguous = secs.length > 2 && secs.every((v, i) => i === 0 || v === secs[i - 1]! + 1);
  if (contiguous) return `every second from ${secs[0]} through ${secs.at(-1)}`;
  return `at seconds ${secs.join(", ")}`;
}

function describeTime(p: ParsedCron, secondToken = "", minuteToken = "", hourToken = ""): string {
  const mins = sorted(p.minute.values);
  const hours = sorted(p.hour.values);
  const singleSecond = p.hasSeconds && !p.second.wildcard && p.second.values.size === 1;
  const secPart = singleSecond ? `:${pad([...p.second.values][0]!)}` : "";
  if (!p.hour.wildcard && hours.length === 1 && !p.minute.wildcard && mins.length === 1) {
    if (!p.hasSeconds || singleSecond) return `at ${pad(hours[0]!)}:${pad(mins[0]!)}${secPart}`;
    return `${describeSeconds(p, secondToken)}, at ${pad(hours[0]!)}:${pad(mins[0]!)}`;
  }
  const sec = p.hasSeconds ? describeSeconds(p, secondToken) : null;
  const every = p.minute.wildcard && p.hour.wildcard;
  if (every) {
    if (!sec) return "every minute";
    if (singleSecond) return `${sec} of every minute`;
    return sec;
  }
  const base = describeTimeBase(p, mins, hours, minuteToken, hourToken);
  return sec ? `${sec}, ${base}` : base;
}

function describeTimeBase(
  p: ParsedCron,
  mins: number[],
  hours: number[],
  minuteToken: string,
  hourToken: string,
): string {
  const mStep = stepOf(minuteToken, 0, 59, 60);
  const hStep = stepOf(hourToken, 0, 23, 24);
  if (mStep || hStep) {
    const hourRange = hStep && !hStep.full ? ` from ${hStep.from} through ${hStep.to}` : "";
    if (mStep) {
      const mp = mStep.full
        ? `every ${mStep.n} minutes`
        : `every ${mStep.n} minutes from minute ${mStep.from} through ${mStep.to}`;
      if (hStep) return `${mp} of every ${ordinal(hStep.n)} hour${hourRange}`;
      if (p.hour.wildcard) return mStep.full ? mp : `${mp} past the hour`;
      return `${mp} of hours ${listNames(hours, [])}`;
    }
    const everyNth = `every ${ordinal(hStep!.n)} hour${hourRange}`;
    if (!p.minute.wildcard && mins.length === 1) {
      if (mins[0] === 0) return `every ${hStep!.n} hours${hourRange}`;
      return `at minute ${mins[0]} of ${everyNth}`;
    }
    if (p.minute.wildcard) return `every minute of ${everyNth}`;
    return `at minute ${listNames(mins, [])} of ${everyNth}`;
  }
  if (p.hour.wildcard && !p.minute.wildcard && mins.length === 1) {
    return `at ${mins[0]} minutes past every hour`;
  }
  const hourPart = p.hour.wildcard ? "every hour" : `hours ${listNames(hours, [])}`;
  const minPart = p.minute.wildcard ? "every minute" : `minute ${listNames(mins, [])}`;
  return `at ${minPart} of ${hourPart}`;
}

function describeDom(dom: DayField, token = ""): string {
  const step = stepOf(token, 1, 31);
  if (step && !dom.lastOffsets?.length && !dom.lastWeekday && !dom.nearestWeekday?.length) {
    const range = step.full ? "" : ` from ${step.from} through ${step.to}`;
    return `on every ${ordinal(step.n)} day of the month${range}`;
  }
  const bits: string[] = [];
  if (dom.values.size) bits.push(`day-of-month ${listNames(sorted(dom.values), [])}`);
  for (const off of dom.lastOffsets ?? []) {
    bits.push(off === 0 ? "the last day of the month" : `${off} day(s) before month end`);
  }
  if (dom.lastWeekday) bits.push("the last weekday of the month");
  for (const n of dom.nearestWeekday ?? []) bits.push(`the weekday nearest day ${n}`);
  return `on ${bits.join(" or ")}`;
}

function describeDow(dow: DayField): string {
  const bits: string[] = [];
  if (dow.values.size) bits.push(listNames(sorted(dow.values), DOW_FULL));
  for (const x of dow.nthWeekday ?? []) bits.push(`the ${ORDINAL[x.n]} ${DOW_FULL[x.wd]}`);
  for (const wd of dow.lastDow ?? []) bits.push(`the last ${DOW_FULL[wd]}`);
  return `on ${bits.join(" or ")}`;
}

/** A best-effort English description of a cron expression. */
export function describeCron(expr: string, seconds?: boolean): string {
  const p = parseCron(expr, seconds);
  const tokens = expr.trim().split(/\s+/);
  // Macros (`@daily`) expand to fewer tokens; only index fields of a plain expression.
  const o = tokens.length === (p.hasSeconds ? 6 : 5) ? 0 : -1;
  const tok = (i: number) => (o === 0 ? (tokens[i + (p.hasSeconds ? 1 : 0)] ?? "") : "");
  const secondToken = p.hasSeconds && o === 0 ? tokens[0]! : "";
  const parts: string[] = [describeTime(p, secondToken, tok(0), tok(1))];
  const domR = !p.dom.wildcard;
  const dowR = !p.dow.wildcard;
  if (domR && dowR) parts.push(`${describeDom(p.dom)} or ${describeDow(p.dow)} (cron OR)`);
  else if (domR) parts.push(describeDom(p.dom, tok(2)));
  else if (dowR) parts.push(describeDow(p.dow));
  if (!p.month.wildcard) {
    const step = stepOf(tok(3), 1, 12, 12);
    const names = ["", ...MONTH_FULL];
    if (step) {
      const range = step.full ? "" : ` from ${names[step.from]} through ${names[step.to]}`;
      parts.push(`in every ${ordinal(step.n)} month${range}`);
    } else parts.push(`in ${listNames(sorted(p.month.values), names)}`);
  }
  return parts.join(", ");
}

/**
 * Best-effort cron → RRULE. Handles fixed time-of-day schedules (single hour +
 * minute) at daily / weekly / monthly / yearly cadence, including the Quartz
 * `L` (last day) and `d#n` / `dL` (nth / last weekday) specials. Returns `null`
 * for patterns RRULE can't faithfully represent (`W` nearest-weekday, the
 * day-of-month/day-of-week OR case, multi-hour/minute sets, mixed cadences).
 */
export function cronToRule<T extends TemporalPoint>(
  expr: string,
  start: T,
  seconds?: boolean,
): RecurRule<T> | null {
  const p = parseCron(expr, seconds);
  const hours = sorted(p.hour.values);
  const mins = sorted(p.minute.values);
  if (p.hour.wildcard || p.minute.wildcard || hours.length !== 1 || mins.length !== 1) return null;
  if (p.hasSeconds && (p.second.wildcard || p.second.values.size !== 1)) return null;

  const domR = !p.dom.wildcard;
  const dowR = !p.dow.wildcard;
  if (domR && dowR) return null; // OR semantics
  if (p.dom.nearestWeekday || p.dom.lastWeekday) return null; // W / LW not representable

  const byMonth = p.month.wildcard ? undefined : sorted(p.month.values);
  const rule: RecurRule<T> = { start, freq: "daily", byHour: [hours[0]!], byMinute: [mins[0]!] };
  if (p.hasSeconds) rule.bySecond = [[...p.second.values][0]!];
  if (byMonth) rule.byMonth = byMonth;

  if (dowR) {
    const nthCount = (p.dow.nthWeekday?.length ?? 0) + (p.dow.lastDow?.length ?? 0);
    if (nthCount > 0 && p.dow.values.size > 0) return null; // mixed weekly + monthly cadence
    const wds: WeekdaySpec[] = [
      ...sorted(p.dow.values).map((v) => CRON_DOW_TO_RRULE[v]!),
      ...(p.dow.nthWeekday ?? []).map((x) => ({ weekday: CRON_DOW_TO_RRULE[x.wd]!, nth: x.n })),
      ...(p.dow.lastDow ?? []).map((wd) => ({ weekday: CRON_DOW_TO_RRULE[wd]!, nth: -1 })),
    ];
    rule.freq = nthCount > 0 ? "monthly" : "weekly";
    rule.byWeekday = wds;
  } else if (domR) {
    const days = [...p.dom.values];
    for (const off of p.dom.lastOffsets ?? []) days.push(off === 0 ? -1 : -(off + 1));
    rule.freq = byMonth ? "yearly" : "monthly";
    rule.byMonthDay = days.sort((a, b) => a - b);
  } else if (byMonth) {
    rule.freq = "yearly";
  }
  return rule;
}

/**
 * Result of `ruleToCronDetailed`: either a cron expression or `null` with an
 * explanation of why the conversion failed.
 */
export interface RuleToCronResult {
  /** The cron expression (5 fields: minute hour dom month dow), or null if not representable */
  cron: string | null;
  /** When cron is null, explains why the rule can't be converted (e.g., "needs byHour") */
  reason?: string;
}

/**
 * Best-effort RRULE → cron. Handles fixed time-of-day daily / weekly / monthly /
 * yearly rules, emitting Quartz `L` for last-day / last-weekday and `d#n` for
 * nth-weekday. Returns `null` when the rule uses features cron can't express
 * (intervals, bySetPos, sub-daily, `nth` other than last, …).
 */
export function ruleToCron(rule: RecurRule): string | null {
  return ruleToCronDetailed(rule).cron;
}

/**
 * Best-effort RRULE → cron with detailed failure reasons.
 *
 * Converts recurring rules to cron expressions (5-field standard format).
 * When the rule uses unsupported features, returns `{ cron: null, reason: "..." }`
 * so callers can tell users what to change.
 *
 * Supports:
 * - Fixed time-of-day (single byHour, single or absent byMinute)
 * - Daily / weekly / monthly / yearly frequencies
 * - Quartz specials: `L` (last day), `dL` (last weekday), `d#n` (nth weekday)
 *
 * Does not support:
 * - Intervals other than 1 (e.g., every 2 weeks)
 * - Sub-daily frequencies (hourly, minutely, secondly)
 * - bySetPos, byWeekNo, byYearDay (not cron-expressible)
 * - nth weekday other than last (-2, -3, …)
 *
 * @example
 * ```js
 * ruleToCronDetailed({ freq: 'daily', byHour: [9], byMinute: [0] })
 * // => { cron: "0 9 * * *" }
 *
 * ruleToCronDetailed({ freq: 'daily' })
 * // => { cron: null, reason: "needs byHour (hour of day)" }
 *
 * ruleToCronDetailed({ freq: 'daily', interval: 2, byHour: [9], byMinute: [0] })
 * // => { cron: null, reason: "interval must be 1 (cron doesn't support every 2+ days)" }
 * ```
 */
export function ruleToCronDetailed(rule: RecurRule): RuleToCronResult {
  // Reject non-1 intervals
  if (rule.interval && rule.interval !== 1) {
    return {
      cron: null,
      reason: "interval must be 1 (cron doesn't support every 2+ days/weeks/months)",
    };
  }

  // Reject features with no cron equivalent
  if (rule.bySetPos) {
    return { cron: null, reason: "bySetPos is not supported in cron" };
  }
  if (rule.byWeekNo) {
    return { cron: null, reason: "byWeekNo is not supported in cron" };
  }
  if (rule.byYearDay) {
    return { cron: null, reason: "byYearDay is not supported in cron" };
  }

  // Reject sub-daily frequencies
  if (["hourly", "minutely", "secondly"].includes(rule.freq)) {
    return { cron: null, reason: `${rule.freq} is not supported in cron (needs fixed daily cadence)` };
  }

  // Require byHour (cron needs a fixed hour)
  const hour = rule.byHour && rule.byHour.length === 1 ? rule.byHour[0]! : undefined;
  if (hour === undefined) {
    return { cron: null, reason: "needs byHour (hour of day, must be a single value)" };
  }

  // A numbered weekday in a YEARLY rule without byMonth counts within the year
  // (the 20th Monday of the year); cron's `d#n` counts within a month.
  if (
    rule.freq === "yearly" &&
    !rule.byMonth?.length &&
    rule.byWeekday?.some((w) => typeof w !== "string" && w.nth !== undefined)
  ) {
    return { cron: null, reason: "a yearly nth weekday needs byMonth (cron counts weekdays within a month)" };
  }

  // byMinute is optional; default to 0
  const minute = rule.byMinute && rule.byMinute.length === 1 ? rule.byMinute[0]! : 0;

  const month = rule.byMonth && rule.byMonth.length ? rule.byMonth.join(",") : "*";

  let dom = "*";
  let dow = "*";
  if (rule.byWeekday && rule.byWeekday.length) {
    const tokens: string[] = [];
    for (const w of rule.byWeekday) {
      if (typeof w === "string") tokens.push(String(RRULE_TO_CRON_DOW[w]));
      else if (w.nth === undefined) tokens.push(String(RRULE_TO_CRON_DOW[w.weekday]));
      else if (w.nth === -1) tokens.push(`${RRULE_TO_CRON_DOW[w.weekday]}L`);
      else if (w.nth >= 1) tokens.push(`${RRULE_TO_CRON_DOW[w.weekday]}#${w.nth}`);
      else return { cron: null, reason: `weekday nth=${w.nth} is not supported (use -1 for last, 1+ for nth)` };
    }
    dow = tokens.join(",");
  }
  if (rule.byMonthDay && rule.byMonthDay.length) {
    const tokens: string[] = [];
    for (const d of rule.byMonthDay) {
      if (d >= 1) tokens.push(String(d));
      else if (d === -1) tokens.push("L");
      else tokens.push(`L-${-d - 1}`);
    }
    dom = tokens.join(",");
  }
  return { cron: `${minute} ${hour} ${dom} ${month} ${dow}` };
}
