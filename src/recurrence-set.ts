import type { Temporal } from "temporal-polyfill";
import type { TemporalPoint } from "./types.js";
import { cmp, kindOf } from "./internal.js";
import { formatRule, ruleFromString, type RecurRule } from "./recur.js";
import {
  type ContentLine,
  formatDateLines,
  joinLines,
  parseContentLine,
  parseDateValue,
  splitLines,
} from "./rfc5545.js";

const PROPERTIES = new Set(["DTSTART", "RRULE", "EXDATE", "RDATE"]);

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** `DATE`, `UTC`, `TZID` or `floating`: what a date line's parameters and value text say it is. */
type Form = "DATE" | "UTC" | "TZID" | "floating";

function dateForm(params: Record<string, string>, text: string): Form {
  const value = (params["VALUE"] ?? "DATE-TIME").toUpperCase();
  if (value === "DATE") {
    if (!/^\d{8}$/.test(text)) throw new RangeError(`"${text}" is not a DATE (YYYYMMDD)`);
    return "DATE";
  }
  if (value !== "DATE-TIME") throw new RangeError(`VALUE=${value} is not supported`);
  if (!/^\d{8}T\d{6}Z?$/.test(text)) {
    throw new RangeError(`"${text}" is not a DATE-TIME (YYYYMMDDTHHMMSS, with VALUE=DATE for a date)`);
  }
  const utc = text.endsWith("Z");
  if (params["TZID"] !== undefined) {
    if (utc) throw new RangeError("a UTC value cannot have a TZID");
    return "TZID";
  }
  return utc ? "UTC" : "floating";
}

/** Parse a date value strictly. A UTC value becomes a `ZonedDateTime` in `UTC`, which `recur` accepts. */
function parseStrict({ params }: ContentLine, text: string): TemporalPoint {
  const form = dateForm(params, text);
  const point = parseDateValue(form === "DATE" ? { VALUE: "DATE" } : params, text);
  return form === "UTC" ? (point as Temporal.Instant).toZonedDateTimeISO("UTC") : point;
}

/** Put a zoned `point` in the zone of `start` (the same instant); reject any other kind mismatch. */
function likeStart(point: TemporalPoint, start: TemporalPoint): TemporalPoint {
  const k = kindOf(start);
  if (kindOf(point) !== k) {
    throw new RangeError("its value type differs from DTSTART (all-day, floating or zoned/UTC)");
  }
  return k === "zoneddatetime"
    ? (point as Temporal.ZonedDateTime).withTimeZone((start as Temporal.ZonedDateTime).timeZoneId)
    : point;
}

/** RFC 5545 ties UNTIL's form to DTSTART's: DATE, floating, or UTC for a zoned or UTC start. */
function checkUntil(rrule: string, start: TemporalPoint): void {
  const until = /(?:^|;)\s*UNTIL\s*=\s*([^;]*)/i.exec(rrule)?.[1]?.trim();
  if (until === undefined) return;
  const form = !/T/i.test(until) ? "date" : /Z$/i.test(until) ? "zoneddatetime" : "datetime";
  if (form !== kindOf(start)) {
    throw new RangeError("the form of UNTIL differs from DTSTART (a DATE, a floating DATE-TIME, or UTC for a zoned start)");
  }
}

/**
 * Parse RFC 5545 recurrence-set text (`DTSTART`, `RRULE`, and any number of
 * `EXDATE` / `RDATE` lines, in any order, folded or not) into a
 * {@link RecurRule} for {@link recur}: `EXDATE` becomes `exclude` and `RDATE`
 * becomes `include`.
 *
 * `VALUE=DATE` gives `PlainDate`, a floating time `PlainDateTime`, `TZID=` a
 * `ZonedDateTime` in that zone, and a UTC (`Z`) time a `ZonedDateTime` in
 * `UTC`. Zoned and UTC `EXDATE` / `RDATE` values are converted to the start's
 * zone, so they match occurrences by instant.
 *
 * Throws a `RangeError` that names the line for any other property, a repeated
 * `DTSTART` or `RRULE`, a value it cannot read, or a value whose type differs
 * from `DTSTART`; and for text without a `DTSTART` or an `RRULE`.
 *
 * ```ts
 * const rule = parseRecurrenceSet(
 *   "DTSTART;TZID=America/New_York:20260105T090000\nRRULE:FREQ=WEEKLY;COUNT=4\nEXDATE;TZID=America/New_York:20260112T090000",
 * );
 * recur(rule).toArray();
 * ```
 */
export function parseRecurrenceSet(text: string): RecurRule {
  const lines = splitLines(text)
    .filter((l) => l !== "")
    .map((line) => ({ line, prop: parseContentLine(line) }));
  const at = <R>(line: string, fn: () => R): R => {
    try {
      return fn();
    } catch (e) {
      throw new RangeError(`temporals: invalid recurrence set line "${line}": ${message(e)}`, { cause: e });
    }
  };

  let startLine: (typeof lines)[number] | undefined;
  let ruleLine: (typeof lines)[number] | undefined;
  for (const entry of lines) {
    const { line, prop } = entry;
    if (!line.includes(":") || !PROPERTIES.has(prop.name)) {
      throw new RangeError(
        `temporals: unsupported recurrence set line "${line}" (expected DTSTART, RRULE, EXDATE or RDATE)`,
      );
    }
    if (prop.name === "DTSTART") {
      if (startLine) throw new RangeError(`temporals: a recurrence set takes one DTSTART; found another: "${line}"`);
      startLine = entry;
    } else if (prop.name === "RRULE") {
      if (ruleLine) throw new RangeError(`temporals: a recurrence set takes one RRULE; found another: "${line}"`);
      ruleLine = entry;
    }
  }
  if (!ruleLine) throw new RangeError("temporals: the recurrence set has no RRULE line");
  if (!startLine) {
    throw new RangeError(`temporals: the recurrence set has no DTSTART line, which "${ruleLine.line}" needs`);
  }

  const { line: dtstart, prop: startProp } = startLine;
  const start = at(dtstart, () => parseStrict(startProp, startProp.value));
  const { line: rrule, prop: ruleProp } = ruleLine;
  const rule = at(rrule, () => {
    checkUntil(ruleProp.value, start);
    return ruleFromString(ruleProp.value, start);
  });
  for (const { line, prop } of lines) {
    if (prop.name !== "EXDATE" && prop.name !== "RDATE") continue;
    const values = at(line, () => prop.value.split(",").map((v) => likeStart(parseStrict(prop, v.trim()), start)));
    if (prop.name === "EXDATE") (rule.exclude ??= []).push(...values);
    else (rule.include ??= []).push(...values);
  }
  return rule;
}

/** Whether a point reads back unchanged from its line (same kind, calendar and value). */
function readsBack(point: TemporalPoint, line: string): boolean {
  const prop = parseContentLine(line);
  let back: TemporalPoint;
  try {
    back = parseStrict(prop, prop.value);
  } catch {
    return false;
  }
  const calendar = (point as { calendarId?: string }).calendarId ?? "iso8601";
  return kindOf(back) === kindOf(point) && calendar === "iso8601" && cmp(back, point) === 0;
}

/**
 * Write a rule as RFC 5545 recurrence-set text: `DTSTART`, `RRULE`, then
 * `EXDATE` (`exclude`) and `RDATE` (`include`) when present. Lines end in CRLF
 * and are folded at 75 octets. {@link parseRecurrenceSet} reads it back.
 *
 * A start in the `UTC` zone is written with a `Z`, any other zoned start with
 * `TZID=`; zoned `exclude` / `include` values are written in the start's zone,
 * or in UTC at the second of two repeated wall-clock times.
 *
 * Throws a `RangeError` for a value the text cannot carry exactly: a calendar
 * other than ISO 8601, a fraction of a second, a year outside 0-9999, the
 * second of two repeated wall-clock times as the start, a kind other than `PlainDate`,
 * `PlainDateTime` and `ZonedDateTime`, or a list value or `until` whose kind
 * differs from the start's. `dstGap` and `dstOverlap` have no RFC 5545 form and
 * are not written.
 */
export function formatRecurrenceSet(rule: RecurRule): string {
  const { start } = rule;
  const lines = (name: string, points: readonly TemporalPoint[]): string[] => {
    const converted = points.map((p) => {
      const bad = (why: string) =>
        new RangeError(`temporals: formatRecurrenceSet cannot write ${name} ${p.toString()}: ${why}`);
      let point: TemporalPoint;
      try {
        point = likeStart(p, start);
      } catch (e) {
        throw bad(message(e));
      }
      const written =
        kindOf(point) === "zoneddatetime" && (point as Temporal.ZonedDateTime).timeZoneId === "UTC"
          ? (point as Temporal.ZonedDateTime).toInstant()
          : point;
      if (!readsBack(point, formatDateLines(name, [written])[0]!)) {
        throw bad("RFC 5545 text has no exact form for it");
      }
      return written;
    });
    return formatDateLines(name, converted);
  };

  const out = lines("DTSTART", [start]);
  if (rule.until !== undefined && kindOf(rule.until) !== kindOf(start)) {
    throw new RangeError(
      `temporals: formatRecurrenceSet cannot write UNTIL ${rule.until.toString()}: its kind differs from the start's`,
    );
  }
  const rrule = formatRule(rule);
  if (/UNTIL=[+-]/.test(rrule)) {
    throw new RangeError(
      `temporals: formatRecurrenceSet cannot write UNTIL ${rule.until!.toString()}: its year is outside 0-9999`,
    );
  }
  out.push(`RRULE:${rrule}`);
  out.push(...lines("EXDATE", rule.exclude ?? []), ...lines("RDATE", rule.include ?? []));
  return joinLines(out);
}
