// Targeted tests for `recur.ts` branches that the other recur suites do not reach
// (issue #23). Dates are checked against the 2026-2028 calendar; where a rule yields
// many dates the assertions state the property the dates must have instead.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Temporal } from "temporal-polyfill";
import { formatRule, recur, ruleFromString, splitSeries } from "../src/index.js";
import type { RecurRule } from "../src/index.js";

const D = (s: string) => Temporal.PlainDate.from(s);
const DT = (s: string) => Temporal.PlainDateTime.from(s);
const T = (s: string) => Temporal.PlainTime.from(s);
const Z = (s: string) => Temporal.ZonedDateTime.from(`${s}[America/New_York]`);
const strs = (it: Iterable<{ toString(): string }>) => [...it].map((x) => x.toString());

// --- monthly ---------------------------------------------------------------

test("monthly: last Friday of each month (negative ordinal)", () => {
  const out = recur({ start: D("2026-01-01"), freq: "monthly", byWeekday: [{ weekday: "FR", nth: -1 }], count: 4 });
  assert.deepEqual(strs(out), ["2026-01-30", "2026-02-27", "2026-03-27", "2026-04-24"]);
});

test("monthly: a 5th weekday skips the months that have only four", () => {
  // Mondays fall five times in March, June, August and November 2026.
  const fifthMonday = recur({ start: D("2026-01-01"), freq: "monthly", byWeekday: [{ weekday: "MO", nth: 5 }], count: 4 });
  assert.deepEqual(strs(fifthMonday), ["2026-03-30", "2026-06-29", "2026-08-31", "2026-11-30"]);
  // Counting back five Fridays lands on the first one, in months that have five.
  const fifthLastFriday = recur({ start: D("2026-01-01"), freq: "monthly", byWeekday: [{ weekday: "FR", nth: -5 }], count: 4 });
  assert.deepEqual(strs(fifthLastFriday), ["2026-01-02", "2026-05-01", "2026-07-03", "2026-10-02"]);
});

test("monthly: byMonthDay and byWeekday together intersect (Friday the 13th)", () => {
  const out = recur({ start: D("2026-01-01"), freq: "monthly", byMonthDay: [13], byWeekday: ["FR"], count: 3 });
  assert.deepEqual(strs(out), ["2026-02-13", "2026-03-13", "2026-11-13"]);
});

test("monthly: a positive bySetPos picks from the start of the period", () => {
  const firstWorkday = recur({
    start: D("2026-01-01"),
    freq: "monthly",
    byWeekday: ["MO", "TU", "WE", "TH", "FR"],
    bySetPos: [1],
    count: 4,
  });
  // 1 February and 1 March 2026 are Sundays.
  assert.deepEqual(strs(firstWorkday), ["2026-01-01", "2026-02-02", "2026-03-02", "2026-04-01"]);
});

// --- daily -----------------------------------------------------------------

test("daily: byMonth, byMonthDay, byYearDay and byWeekday act as filters", () => {
  const march = recur({ start: D("2026-01-01"), freq: "daily", byMonth: [3], count: 2 });
  assert.deepEqual(strs(march), ["2026-03-01", "2026-03-02"]);

  const monthEnds = recur({ start: D("2026-01-01"), freq: "daily", byMonthDay: [-1], count: 3 });
  assert.deepEqual(strs(monthEnds), ["2026-01-31", "2026-02-28", "2026-03-31"]);

  const yearEnds = recur({ start: D("2026-01-01"), freq: "daily", byYearDay: [-1], count: 2 });
  assert.deepEqual(strs(yearEnds), ["2026-12-31", "2027-12-31"]);

  const weekends = recur({ start: D("2026-01-01"), freq: "daily", byWeekday: ["SA", "SU"], count: 4 });
  assert.deepEqual(strs(weekends), ["2026-01-03", "2026-01-04", "2026-01-10", "2026-01-11"]);
});

// --- yearly ----------------------------------------------------------------

test("yearly byWeekNo: a negative week counts from the year's last ISO week, on the start's weekday", () => {
  // 2026-01-01 is a Thursday. ISO year 2026 has 53 weeks, 2027 has 52.
  const out = recur({ start: D("2026-01-01"), freq: "yearly", byWeekNo: [-1], count: 2 }).toArray();
  assert.deepEqual(strs(out), ["2026-12-31", "2027-12-30"]);
  assert.deepEqual(out.map((d) => [d.weekOfYear, d.dayOfWeek]), [[53, 4], [52, 4]]);
});

test("yearly byYearDay: a day the year does not have is skipped", () => {
  const leapDay366 = recur({ start: D("2026-01-01"), freq: "yearly", byYearDay: [366], count: 2 });
  assert.deepEqual(strs(leapDay366), ["2028-12-31", "2032-12-31"]);
});

test("yearly byYearDay: two values naming the same day yield it once, in order", () => {
  // In a 365-day year day -365 is 1 January; in leap year 2028 it is 2 January.
  const out = recur({ start: D("2026-01-01"), freq: "yearly", byYearDay: [1, -365], count: 4 });
  assert.deepEqual(strs(out), ["2026-01-01", "2027-01-01", "2028-01-01", "2028-01-02"]);
});

test("yearly byYearDay: byWeekday and byMonth filter the listed days", () => {
  const days = [1, 50, 100, 150, 200, 250, 300, 350];
  const mondays = recur({ start: D("2026-01-01"), freq: "yearly", byYearDay: days, byWeekday: ["MO"], count: 5 }).toArray();
  assert.equal(mondays.length, 5);
  for (const d of mondays) {
    assert.equal(d.dayOfWeek, 1, `${d} is a Monday`);
    assert.ok(days.includes(d.dayOfYear), `${d} is one of the listed days of the year`);
  }
  for (let i = 1; i < mondays.length; i++) {
    assert.ok(Temporal.PlainDate.compare(mondays[i - 1]!, mondays[i]!) < 0, "ascending");
  }
  // Day 100 of 2026 is 10 April, day 200 is 19 July.
  const july = recur({ start: D("2026-01-01"), freq: "yearly", byYearDay: [200, 100], byMonth: [7], count: 2 });
  assert.deepEqual(strs(july), ["2026-07-19", "2027-07-19"]);
  const both = recur({ start: D("2026-01-01"), freq: "yearly", byYearDay: [200, 100], count: 2 });
  assert.deepEqual(strs(both), ["2026-04-10", "2026-07-19"]);
});

test("yearly: a numbered weekday next to a plain one keeps every plain weekday", () => {
  // First Friday of the year plus every Monday of the year.
  const out = recur({
    start: D("2026-01-01"),
    freq: "yearly",
    byWeekday: [{ weekday: "FR", nth: 1 }, "MO"],
    until: D("2026-12-31"),
  }).toArray();
  const fridays = out.filter((d) => d.dayOfWeek === 5);
  const mondays = out.filter((d) => d.dayOfWeek === 1);
  assert.deepEqual(strs(fridays), ["2026-01-02"]);
  assert.equal(mondays.length, 52);
  assert.equal(out.length, 53);
  assert.equal(String(mondays[0]), "2026-01-05");
  assert.equal(String(mondays[51]), "2026-12-28");
});

test("yearly: a byMonth value the calendar does not have is ignored", () => {
  const out = recur({ start: D("2026-01-15"), freq: "yearly", byMonth: [1, 13], count: 2 });
  assert.deepEqual(strs(out), ["2026-01-15", "2027-01-15"]);
});

// --- time parts ------------------------------------------------------------

test("byHour / byMinute / bySecond expand a ZonedDateTime rule on the wall clock", () => {
  const out = recur({
    start: Z("2026-01-05T09:00:00"),
    freq: "daily",
    byHour: [9, 17],
    byMinute: [30],
    bySecond: [15],
    count: 3,
  });
  assert.deepEqual(strs(out), [
    "2026-01-05T09:30:15-05:00[America/New_York]",
    "2026-01-05T17:30:15-05:00[America/New_York]",
    "2026-01-06T09:30:15-05:00[America/New_York]",
  ]);
});

test("byMinute or bySecond alone keep the start's other time fields", () => {
  const minutes = recur({ start: DT("2026-01-05T09:00:00"), freq: "daily", byMinute: [0, 30], count: 3 });
  assert.deepEqual(strs(minutes), ["2026-01-05T09:00:00", "2026-01-05T09:30:00", "2026-01-06T09:00:00"]);
  const seconds = recur({ start: DT("2026-01-05T09:10:00"), freq: "daily", bySecond: [0, 45], count: 3 });
  assert.deepEqual(strs(seconds), ["2026-01-05T09:10:00", "2026-01-05T09:10:45", "2026-01-06T09:10:00"]);
});

test("a repeated byHour value yields each time once", () => {
  const out = recur({ start: DT("2026-01-05T09:00:00"), freq: "daily", byHour: [9, 9], count: 2 });
  assert.deepEqual(strs(out), ["2026-01-05T09:00:00", "2026-01-06T09:00:00"]);
});

test("time parts are ignored for a PlainDate start", () => {
  const out = recur({ start: D("2026-01-05"), freq: "daily", byHour: [9, 17], count: 2 });
  assert.deepEqual(strs(out), ["2026-01-05", "2026-01-06"]);
});

// --- sub-daily -------------------------------------------------------------

test("sub-daily: date parts filter the stream", () => {
  const start = DT("2026-01-01T00:00:00");
  const march = recur({ start, freq: "hourly", interval: 12, byMonth: [3], count: 2 });
  assert.deepEqual(strs(march), ["2026-03-01T00:00:00", "2026-03-01T12:00:00"]);

  const monthEnd = recur({ start, freq: "hourly", interval: 12, byMonthDay: [-1], count: 3 });
  assert.deepEqual(strs(monthEnd), ["2026-01-31T00:00:00", "2026-01-31T12:00:00", "2026-02-28T00:00:00"]);

  const day2AndLast = recur({ start, freq: "hourly", interval: 12, byYearDay: [2, -1], count: 3 });
  assert.deepEqual(strs(day2AndLast), ["2026-01-02T00:00:00", "2026-01-02T12:00:00", "2026-12-31T00:00:00"]);

  const saturdays = recur({ start, freq: "hourly", interval: 12, byWeekday: ["SA"], count: 3 });
  assert.deepEqual(strs(saturdays), ["2026-01-03T00:00:00", "2026-01-03T12:00:00", "2026-01-10T00:00:00"]);
});

test("sub-daily: byMinute and bySecond filter, and `secondly` steps in seconds", () => {
  const quarterPast = recur({ start: DT("2026-01-01T00:00:00"), freq: "minutely", interval: 5, byMinute: [15], count: 2 });
  assert.deepEqual(strs(quarterPast), ["2026-01-01T00:15:00", "2026-01-01T01:15:00"]);

  const halfMinute = recur({ start: DT("2026-01-01T00:00:00"), freq: "secondly", interval: 10, bySecond: [30], count: 2 });
  assert.deepEqual(strs(halfMinute), ["2026-01-01T00:00:30", "2026-01-01T00:01:30"]);
});

test("sub-daily: `until` ends the sequence, inclusive; an extra date after it stays (#17)", () => {
  const out = recur({
    start: DT("2026-01-01T00:00:00"),
    freq: "hourly",
    until: DT("2026-01-01T03:00:00"),
    include: [DT("2026-01-01T01:30:00"), DT("2026-01-02T00:00:00")],
  });
  assert.deepEqual(strs(out), [
    "2026-01-01T00:00:00",
    "2026-01-01T01:00:00",
    "2026-01-01T01:30:00",
    "2026-01-01T02:00:00",
    "2026-01-01T03:00:00",
    "2026-01-02T00:00:00",
  ]);
});

test("sub-daily: a PlainTime start wraps around midnight and skips the date filters", () => {
  const out = recur({ start: T("22:00"), freq: "hourly", byMonth: [3], byMinute: [0], count: 4 });
  assert.deepEqual(strs(out), ["22:00:00", "23:00:00", "00:00:00", "01:00:00"]);
});

// --- validation, splitSeries, RRULE strings -------------------------------

test("recur: an unknown frequency throws a RangeError", () => {
  const rule = { start: D("2026-01-01"), freq: "fortnightly" } as unknown as RecurRule<Temporal.PlainDate>;
  assert.throws(() => recur(rule).take(1).toArray(), /unsupported freq "fortnightly"/);
});

test("splitSeries: RDATE entries go to the side of the cut they fall on", () => {
  const rule: RecurRule<Temporal.PlainDate> = {
    start: D("2026-01-01"),
    freq: "weekly",
    count: 6,
    include: [D("2026-01-03"), D("2026-01-20")],
  };
  const all = strs(recur(rule));
  const { before, after } = splitSeries(rule, D("2026-01-15"));
  assert.deepEqual(strs(before.include!), ["2026-01-03"]);
  assert.deepEqual(strs(after.include!), ["2026-01-20"]);
  assert.deepEqual([...strs(recur(before)), ...strs(recur(after))], all);
});

test("ruleFromString: empty parts are skipped; bad BYDAY, bad FREQ and a missing FREQ throw", () => {
  const rule = ruleFromString(";FREQ=DAILY;;COUNT=2;", D("2026-01-01"));
  assert.equal(rule.freq, "daily");
  assert.equal(rule.count, 2);
  assert.throws(() => ruleFromString("FREQ=WEEKLY;BYDAY=XX", D("2026-01-01")), /invalid BYDAY token "XX"/);
  assert.throws(() => ruleFromString("FREQ=FORTNIGHTLY", D("2026-01-01")), /unsupported FREQ "FORTNIGHTLY"/);
  assert.throws(() => ruleFromString("COUNT=2", D("2026-01-01")), /missing FREQ/);
});

test("formatRule: a weekday object without an ordinal is written as the bare weekday", () => {
  const text = formatRule({ start: D("2026-01-01"), freq: "weekly", byWeekday: [{ weekday: "MO" }, { weekday: "FR", nth: -1 }] });
  assert.equal(text, "FREQ=WEEKLY;BYDAY=MO,-1FR");
});
