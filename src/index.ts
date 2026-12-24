// Core sequence wrapper
export { Seq } from "./seq.js";

// Interval value type + algebra
export { Interval, type AllenRelation } from "./interval.js";
export { IntervalSet, conflicts } from "./interval-set.js";

// Calendar rounding & bucketing
export {
  startOf,
  endOf,
  truncate,
  quarterOf,
  fiscalQuarterOf,
  fiscalYearOf,
  isoWeekOf,
  type CalendarUnit,
  type CalendarUnitOptions,
} from "./calendar.js";

// Generators
export { range, type RangeOptions } from "./range.js";
export { chunks, windows, type ChunksOptions, type WindowsOptions } from "./intervals.js";
export {
  recur,
  recurFromString,
  ruleFromString,
  splitSeries,
  formatRule,
  type RecurRule,
  type RecurFn,
} from "./recur.js";
export { parseRecurrenceSet, formatRecurrenceSet } from "./recurrence-set.js";

// Fluent builders
export {
  seq,
  recurBuilder,
  SeqBuilder,
  RecurBuilder,
} from "./builder.js";

// Unified schedule interface (cron lives in the `@johnhenry/temporals/cron` subpath)
export { Schedule } from "./schedule.js";
export type {
  ScheduleJSON,
  RuleScheduleJSON,
  RangeScheduleJSON,
  CronScheduleJSON,
  TemporalJSON,
  PointKind,
} from "./schedule-json.js";

// Backoff / retry delay sequences
export { backoff, type BackoffOptions } from "./backoff.js";

// DST / time-zone transition helpers
export { isDST, dstSavingsNanoseconds, nextTransition, previousTransition, transitionsBetween } from "./dst.js";

// Temporal resolution (only needed by helpers that construct values)
export { getTemporal, configureTemporal } from "./temporal.js";

// Shared types
export type {
  TemporalPoint,
  DurationLike,
  Overflow,
  Weekday,
  WeekdaySpec,
  Frequency,
} from "./types.js";
