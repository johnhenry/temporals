import type { Temporal } from "temporal-polyfill";
import type { DurationLike, TemporalPoint } from "./types.js";
import { until } from "./internal.js";
import type { RangeOptions } from "./range.js";
import type { RecurRule } from "./recur.js";
import { getTemporal } from "./temporal.js";

/**
 * The JSON form of a {@link Schedule} (version 1): plain objects, with every
 * Temporal value written as its ISO string plus a tag naming its type.
 */

/** The Temporal types a serialized point can have. */
export type PointKind =
  | "PlainDate"
  | "PlainDateTime"
  | "ZonedDateTime"
  | "PlainYearMonth"
  | "PlainTime"
  | "Instant";

/** A Temporal value in JSON: its type and its ISO string. */
export interface TemporalJSON<K extends PointKind | "Duration" = PointKind> {
  /** The Temporal type `value` is read as. */
  kind: K;
  /** The value's `toString()`. */
  value: string;
}

/** `Schedule.rule(...)` as JSON: the rule, with its points tagged. */
export interface RuleScheduleJSON {
  /** Format version. */
  version: 1;
  /** Which kind of schedule this is. */
  type: "rule";
  /** The {@link RecurRule}. */
  rule: Omit<RecurRule, "start" | "until" | "include" | "exclude"> & {
    /** `RecurRule.start`. */
    start: TemporalJSON;
    /** `RecurRule.until`. */
    until?: TemporalJSON;
    /** `RecurRule.include` (RDATE). */
    include?: TemporalJSON[];
    /** `RecurRule.exclude` (EXDATE). */
    exclude?: TemporalJSON[];
  };
}

/** `Schedule.range(...)` as JSON: the range options, with their Temporal values tagged. */
export interface RangeScheduleJSON {
  /** Format version. */
  version: 1;
  /** Which kind of schedule this is. */
  type: "range";
  /** The {@link RangeOptions}. */
  options: Omit<RangeOptions<TemporalPoint>, "start" | "end" | "step"> & {
    /** `RangeOptions.start`. */
    start: TemporalJSON;
    /** `RangeOptions.end`. */
    end?: TemporalJSON;
    /** `RangeOptions.step`. */
    step: TemporalJSON<"Duration">;
  };
}

/** `cronSchedule(...)` as JSON: the expression and the options that affect it. */
export interface CronScheduleJSON {
  /** Format version. */
  version: 1;
  /** Which kind of schedule this is. */
  type: "cron";
  /** The cron expression as it was given. */
  expression: string;
  /** The cron options. */
  options: {
    /** IANA time zone the expression is evaluated in. */
    timeZone: string;
    /** `CronOptions.seconds`. */
    seconds?: boolean;
    /** `CronOptions.dstGap`. */
    dstGap?: "fire" | "skip";
    /** `CronOptions.dstOverlap`. */
    dstOverlap?: "first" | "second";
  };
}

/** What `schedule.toJSON()` returns. */
export type ScheduleJSON = RuleScheduleJSON | RangeScheduleJSON | CronScheduleJSON;

/** Every rule field that is not a Temporal value; the `satisfies` keeps the list complete. */
const RULE_FIELDS = Object.keys({
  freq: 1,
  interval: 1,
  count: 1,
  byMonth: 1,
  byWeekNo: 1,
  byYearDay: 1,
  byMonthDay: 1,
  byWeekday: 1,
  byHour: 1,
  byMinute: 1,
  bySecond: 1,
  bySetPos: 1,
  weekStart: 1,
  dstGap: 1,
  dstOverlap: 1,
} satisfies Record<Exclude<keyof RecurRule, "start" | "until" | "include" | "exclude">, 1>);

const RANGE_FIELDS = Object.keys({
  count: 1,
  inclusive: 1,
  overflow: 1,
} satisfies Record<Exclude<keyof RangeOptions<TemporalPoint>, "start" | "end" | "step">, 1>);

const POINT_KINDS: readonly string[] = [
  "PlainDate",
  "PlainDateTime",
  "ZonedDateTime",
  "PlainYearMonth",
  "PlainTime",
  "Instant",
] satisfies PointKind[];

function encodePoint(p: TemporalPoint): TemporalJSON {
  return { kind: p.constructor.name as PointKind, value: p.toString() };
}

function decode(json: unknown, field: string, kinds: readonly string[]): unknown {
  const { kind, value } = (json ?? {}) as { kind?: unknown; value?: unknown };
  if (typeof kind !== "string" || typeof value !== "string" || !kinds.includes(kind)) {
    throw new RangeError(
      `temporals: schedule JSON "${field}" must be { kind, value } with kind ${kinds.join(" | ")}`,
    );
  }
  const T = getTemporal();
  // "prefer": keep the stored offset while it is still valid (it tells a repeated
  // hour apart); if the zone's rules changed since, keep the wall time instead of throwing.
  if (kind === "ZonedDateTime") return T.ZonedDateTime.from(value, { offset: "prefer" });
  return T[kind as "PlainDate" | "Duration"].from(value);
}

function decodePoint<T extends TemporalPoint>(json: unknown, field: string): T {
  return decode(json, field, POINT_KINDS) as T;
}

function decodePoints<T extends TemporalPoint>(json: unknown, field: string): T[] {
  if (!Array.isArray(json)) throw new RangeError(`temporals: schedule JSON "${field}" must be an array`);
  return json.map((p) => decodePoint<T>(p, field));
}

/** Deep-copy the listed fields that are set, so the result shares nothing with the source. */
function copyFields(from: object, fields: readonly string[]): Record<string, unknown> {
  const src = from as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const f of fields) if (src[f] !== undefined) out[f] = structuredClone(src[f]);
  return out;
}

/** Reject a field this version does not know rather than drop it and change the schedule. */
export function checkFields(json: unknown, what: string, known: readonly string[]): object {
  if (typeof json !== "object" || json === null) {
    throw new RangeError(`temporals: schedule JSON "${what}" must be an object`);
  }
  for (const k of Object.keys(json)) {
    if (!known.includes(k)) throw new RangeError(`temporals: unknown field "${k}" in schedule JSON "${what}"`);
  }
  return json;
}

/** Check that `json` is a version 1 schedule object and return it. */
export function checkVersion(json: unknown): ScheduleJSON {
  if (typeof json !== "object" || json === null) {
    throw new TypeError("temporals: schedule JSON must be an object (parse a string with JSON.parse first)");
  }
  const { version } = json as { version?: unknown };
  if (version !== 1) {
    throw new RangeError(`temporals: unsupported schedule JSON version ${String(version)} (expected 1)`);
  }
  return json as ScheduleJSON;
}

export function ruleToJSON(rule: RecurRule): RuleScheduleJSON {
  const out = copyFields(rule, RULE_FIELDS) as RuleScheduleJSON["rule"];
  // JSON has no Infinity (it would become null); no count means the same.
  if (out.count === Infinity) delete out.count;
  out.start = encodePoint(rule.start);
  if (rule.until !== undefined) out.until = encodePoint(rule.until);
  if (rule.include) out.include = rule.include.map(encodePoint);
  if (rule.exclude) out.exclude = rule.exclude.map(encodePoint);
  return { version: 1, type: "rule", rule: out };
}

export function ruleFromJSON<T extends TemporalPoint>(json: RuleScheduleJSON): RecurRule<T> {
  const src = checkFields(json.rule, "rule", [...RULE_FIELDS, "start", "until", "include", "exclude"]) as RuleScheduleJSON["rule"];
  const rule = copyFields(src, RULE_FIELDS) as unknown as RecurRule<T>;
  rule.start = decodePoint<T>(src.start, "start");
  if (src.until !== undefined) rule.until = decodePoint<T>(src.until, "until");
  if (src.include !== undefined) rule.include = decodePoints<T>(src.include, "include");
  if (src.exclude !== undefined) rule.exclude = decodePoints<T>(src.exclude, "exclude");
  return rule;
}

export function rangeToJSON<T extends TemporalPoint>(options: RangeOptions<T>): RangeScheduleJSON {
  const out = copyFields(options, RANGE_FIELDS) as unknown as RangeScheduleJSON["options"];
  out.start = encodePoint(options.start);
  if (options.end !== undefined) out.end = encodePoint(options.end);
  // Take Duration from the point itself, so no global Temporal is needed here.
  const Duration = until(options.start, options.start).constructor as unknown as {
    from(d: DurationLike): Temporal.Duration;
  };
  out.step = { kind: "Duration", value: Duration.from(options.step).toString() };
  return { version: 1, type: "range", options: out };
}

export function rangeFromJSON<T extends TemporalPoint>(json: RangeScheduleJSON): RangeOptions<T> {
  const src = checkFields(json.options, "options", [...RANGE_FIELDS, "start", "end", "step"]) as RangeScheduleJSON["options"];
  const options = copyFields(src, RANGE_FIELDS) as unknown as RangeOptions<T>;
  options.start = decodePoint<T>(src.start, "start");
  if (src.end !== undefined) options.end = decodePoint<T>(src.end, "end");
  options.step = decode(src.step, "step", ["Duration"]) as Temporal.Duration;
  return options;
}
