import type { Temporal } from "temporal-polyfill";
import type { TemporalPoint } from "./types.js";
import { cmp } from "./internal.js";
import { Seq } from "./seq.js";
import { range, type RangeOptions } from "./range.js";
import { recur, type RecurRule } from "./recur.js";
import {
  checkVersion,
  rangeFromJSON,
  rangeToJSON,
  ruleFromJSON,
  ruleToJSON,
  type ScheduleJSON,
} from "./schedule-json.js";

/**
 * A `Schedule` is the unifying answer to "**when does this happen?**". Cron
 * expressions, RRULE rules, and plain ranges all compile to the same thing: a
 * lazy, ascending stream of occurrences you can query relative to a point.
 *
 * It is pure — it computes *when*, never *does* anything. Pair it with a runner
 * (see the reference scheduler) to actually fire.
 */
export class Schedule<T extends TemporalPoint = Temporal.ZonedDateTime> {
  /**
   * @param occ Produces occurrences at/after `from`, ascending (inclusive of `from`).
   * @param source Returns the JSON this schedule can be rebuilt from, for {@link toJSON}.
   *   `Schedule.rule`, `Schedule.range` and `cronSchedule` pass it.
   */
  constructor(
    private readonly occ: (from: T) => Seq<T>,
    private readonly source?: () => ScheduleJSON,
  ) {}

  /** Occurrences at or after `from`, ascending and lazy. */
  occurrences(from: T): Seq<T> {
    return this.occ(from);
  }

  /** The next occurrence strictly after `from`, or `undefined` if the schedule ends. */
  next(from: T): T | undefined {
    for (const t of this.occ(from)) if (cmp(t, from) > 0) return t;
    return undefined;
  }

  /** The next `n` occurrences strictly after `from`. */
  nextN(from: T, n: number): T[] {
    return this.occ(from)
      .filter((t) => cmp(t, from) > 0)
      .take(n)
      .toArray();
  }

  /** Occurrences within `[start, end)` (or `[start, end]` with `inclusiveEnd`). */
  between(start: T, end: T, opts?: { inclusiveEnd?: boolean }): T[] {
    const inclusive = opts?.inclusiveEnd ?? false;
    return this.occ(start)
      .takeWhile((t) => (inclusive ? cmp(t, end) <= 0 : cmp(t, end) < 0))
      .toArray();
  }

  /**
   * A plain, versioned object that {@link Schedule.fromJSON} (or `scheduleFromJSON`
   * from the cron subpath) turns back into an equivalent schedule. `JSON.stringify`
   * calls it. Throws a `TypeError` for a schedule built from a custom function
   * (`Schedule.of`), which has nothing to write down.
   */
  toJSON(): ScheduleJSON {
    if (!this.source) {
      throw new TypeError(
        "temporals: a Schedule built from a custom function (Schedule.of) can't be serialized; use Schedule.rule, Schedule.range or cronSchedule",
      );
    }
    return this.source();
  }

  /**
   * Rebuild a schedule from {@link toJSON} output (already parsed). Handles rules
   * and ranges; for a cron schedule it throws a `RangeError`, because the core
   * doesn't carry the cron parser: use `scheduleFromJSON` from
   * `@johnhenry/temporals/cron`, which handles all three. An unknown version, type
   * or field also throws. `T` is the point type you stored; it isn't checked.
   */
  static fromJSON<T extends TemporalPoint = TemporalPoint>(json: ScheduleJSON): Schedule<T> {
    const checked = checkVersion(json);
    switch (checked.type) {
      case "rule":
        return Schedule.rule(ruleFromJSON<T>(checked));
      case "range":
        return Schedule.range(rangeFromJSON<T>(checked));
      case "cron":
        throw new RangeError(
          "temporals: Schedule.fromJSON can't rebuild a cron schedule; use scheduleFromJSON from \"@johnhenry/temporals/cron\"",
        );
      default:
        throw new RangeError(`temporals: unknown schedule JSON type "${String((checked as { type?: unknown }).type)}"`);
    }
  }

  /** Wrap a custom occurrences function. */
  static of<T extends TemporalPoint>(occ: (from: T) => Seq<T>): Schedule<T> {
    return new Schedule(occ);
  }

  /** A schedule from an RRULE-style recurrence rule. */
  static rule<T extends TemporalPoint>(rule: RecurRule<T>): Schedule<T> {
    const all = recur(rule);
    return new Schedule<T>((from) => all.dropWhile((t) => cmp(t, from) < 0), () => ruleToJSON(rule));
  }

  /** A schedule from a stepped range. */
  static range<T extends TemporalPoint>(options: RangeOptions<T>): Schedule<T> {
    const all = range(options);
    return new Schedule<T>((from) => all.dropWhile((t) => cmp(t, from) < 0), () => rangeToJSON(options));
  }
}
