import type { Temporal } from "temporal-polyfill";
import { Schedule } from "./schedule.js";
import { checkFields, checkVersion, type CronScheduleJSON, type ScheduleJSON } from "./schedule-json.js";
import type { TemporalPoint } from "./types.js";
import { cronOccurrences, parseCron, type CronOptions } from "./cron.js";

/**
 * Public entry for the `@johnhenry/temporals/cron` subpath. Cron lives here — separate from
 * the core `@johnhenry/temporals` entry — so the core stays free of the cron parser.
 */

export { cron, parseCron, type CronOptions, type ParsedCron, type Field, type DayField } from "./cron.js";
export { describeCron, cronToRule, ruleToCron, ruleToCronDetailed, type RuleToCronResult } from "./cron-extra.js";

/**
 * A unified {@link Schedule} from a cron expression (occurrences are
 * `ZonedDateTime`). Bridges cron into the core Schedule interface without the
 * core depending on cron.
 *
 * ```ts
 * import { cronSchedule } from "@johnhenry/temporals/cron";
 * cronSchedule("0 9 * * 1-5", { timeZone: "America/New_York" }).nextN(now, 3);
 * ```
 */
export function cronSchedule(
  expr: string,
  options: CronOptions,
): Schedule<Temporal.ZonedDateTime> {
  const parsed = parseCron(expr, options.seconds);
  return new Schedule<Temporal.ZonedDateTime>(
    (from) => cronOccurrences(parsed, from, options, true),
    () => cronToJSON(expr, options),
  );
}

const CRON_FIELDS = ["timeZone", "seconds", "dstGap", "dstOverlap"] as const;

/** `from` is left out: `cronSchedule` ignores it. */
function cronToJSON(expression: string, { timeZone, seconds, dstGap, dstOverlap }: CronOptions): CronScheduleJSON {
  const options: CronScheduleJSON["options"] = { timeZone };
  if (seconds !== undefined) options.seconds = seconds;
  if (dstGap !== undefined) options.dstGap = dstGap;
  if (dstOverlap !== undefined) options.dstOverlap = dstOverlap;
  return { version: 1, type: "cron", expression, options };
}

/**
 * Rebuild any schedule from its `toJSON()` output: cron, rule or range. The core's
 * `Schedule.fromJSON` handles only rules and ranges, so that the core doesn't
 * carry the cron parser.
 *
 * ```ts
 * import { cronSchedule, scheduleFromJSON } from "@johnhenry/temporals/cron";
 * const text = JSON.stringify(cronSchedule("0 9 * * 1-5", { timeZone: "America/New_York" }));
 * scheduleFromJSON(JSON.parse(text)).nextN(now, 3);
 * ```
 */
export function scheduleFromJSON<T extends TemporalPoint = Temporal.ZonedDateTime>(json: ScheduleJSON): Schedule<T> {
  const checked = checkVersion(json);
  if (checked.type !== "cron") return Schedule.fromJSON<T>(checked);
  const options = checkFields(checked.options, "options", CRON_FIELDS) as CronScheduleJSON["options"];
  if (typeof checked.expression !== "string" || typeof options.timeZone !== "string") {
    throw new RangeError("temporals: cron schedule JSON needs a string expression and options.timeZone");
  }
  return cronSchedule(checked.expression, { ...options }) as unknown as Schedule<T>;
}
