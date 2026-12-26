import { test } from "node:test";
import assert from "node:assert/strict";
import { Temporal } from "temporal-polyfill";
import * as fc from "fast-check";
import { recur, splitSeries, conflicts, Interval, type RecurRule } from "../src/index.js";

const D = (s: string) => Temporal.PlainDate.from(s);
const strs = (it: Iterable<{ toString(): string }>) => [...it].map((x) => x.toString());

test("splitSeries: count-based series divides cleanly", () => {
  const rule = { start: D("2026-01-01"), freq: "monthly" as const, byWeekday: [{ weekday: "TU" as const, nth: 2 }], count: 6 };
  const all = recur(rule).toArray();
  const { before, after } = splitSeries(rule, all[2]!); // split at the 3rd occurrence
  assert.deepEqual(strs(recur(before)), strs(all.slice(0, 2)));
  assert.deepEqual(strs(recur(after)), strs(all.slice(2)));
  // the two halves reproduce the original
  assert.deepEqual([...strs(recur(before)), ...strs(recur(after))], strs(all));
});

test("splitSeries: until-based series", () => {
  const rule = { start: D("2026-01-01"), freq: "daily" as const, until: D("2026-01-05") };
  const { before, after } = splitSeries(rule, D("2026-01-03"));
  assert.deepEqual(strs(recur(before)), ["2026-01-01", "2026-01-02"]);
  assert.deepEqual(strs(recur(after)), ["2026-01-03", "2026-01-04", "2026-01-05"]);
});

test("splitSeries: partitions EXDATE across the cut", () => {
  const rule = { start: D("2026-01-01"), freq: "daily" as const, count: 5, exclude: [D("2026-01-02"), D("2026-01-10")] };
  const { before, after } = splitSeries(rule, D("2026-01-04"));
  assert.deepEqual(before.exclude!.map(String), ["2026-01-02"]);
  assert.deepEqual(after.exclude!.map(String), ["2026-01-10"]);
  assert.deepEqual(strs(recur(before)), ["2026-01-01", "2026-01-03"]);
  assert.deepEqual(strs(recur(after)), ["2026-01-04", "2026-01-05", "2026-01-06"]);
});

test("splitSeries: rejects a non-occurrence split point", () => {
  assert.throws(
    () => splitSeries({ start: D("2026-01-01"), freq: "monthly", byWeekday: [{ weekday: "TU", nth: 2 }] }, D("2026-01-14")),
    /must be an occurrence/,
  );
});

test("conflicts: finds all overlapping pairs (half-open)", () => {
  const iv = (a: number, b: number) => new Interval(D(`2026-01-0${a}`), D(`2026-01-0${b}`));
  const pairs = conflicts([iv(1, 4), iv(2, 5), iv(6, 8), iv(3, 7)]);
  assert.equal(pairs.length, 4);
  const asStr = pairs.map(([a, b]) => `${a.toString()} x ${b.toString()}`);
  assert.ok(asStr.includes("2026-01-01/2026-01-04 x 2026-01-02/2026-01-05"));
  assert.ok(asStr.includes("2026-01-03/2026-01-07 x 2026-01-06/2026-01-08"));
});

test("conflicts: abutting intervals do not conflict; disjoint sets are empty", () => {
  const iv = (a: number, b: number) => new Interval(D(`2026-01-0${a}`), D(`2026-01-0${b}`));
  assert.deepEqual(conflicts([iv(1, 3), iv(3, 5)]), []); // touch at 3, no overlap
  assert.deepEqual(conflicts([iv(1, 2), iv(3, 4)]), []); // disjoint
});

const Z = (s: string) => Temporal.ZonedDateTime.from(s);
/** The two halves of a split at each of the first occurrences, next to the whole. */
function checkSplits(rule: RecurRule, n = 8) {
  const all = strs(recur(rule).take(n + 12));
  const some = recur(rule).take(n).toArray();
  for (const [i, at] of some.entries()) {
    const { before, after } = splitSeries(rule, at);
    assert.deepEqual(strs(recur(before)), all.slice(0, i), `before ${at}`);
    assert.deepEqual(strs(recur(after).take(12)), all.slice(i, i + 12), `after ${at}`);
  }
}

test("splitSeries: at an extra date, the second half keeps the pattern (#54)", () => {
  const rule = { start: D("2026-01-01"), freq: "daily" as const, interval: 2, count: 6, include: [D("2026-01-04"), D("2026-01-06")], exclude: [D("2026-01-03")] };
  const { before, after } = splitSeries(rule, D("2026-01-04"));
  assert.deepEqual(strs(recur(before)), ["2026-01-01"]);
  assert.deepEqual(strs(recur(after)), ["2026-01-04", "2026-01-05", "2026-01-06", "2026-01-07", "2026-01-09"]);
  assert.equal(String(after.start), "2026-01-03");
  checkSplits(rule);
  // after `until`, and in another time zone than the start
  checkSplits({ ...rule, count: undefined, until: D("2026-01-05"), include: [D("2026-02-01"), D("2026-02-05")] });
  const start = Z("2026-01-05T09:00[America/New_York]");
  checkSplits({ start, freq: "weekly", byWeekday: ["MO", "TH"], include: [Z("2026-01-06T21:00[Europe/Paris]")] });
  checkSplits({ start, freq: "hourly", interval: 5, include: [start.add({ hours: 7 })] });
});

test("splitSeries: at an extra date that changes nothing in the pattern, the second half starts there (#54)", () => {
  const rule = { start: D("2026-01-05"), freq: "weekly" as const, byWeekday: ["MO", "TH"] as const, include: [D("2026-01-14")] };
  const { after } = splitSeries({ ...rule, byWeekday: [...rule.byWeekday] }, D("2026-01-14"));
  assert.equal(String(after.start), "2026-01-14");
  assert.equal(after.exclude, undefined);
  checkSplits({ ...rule, byWeekday: [...rule.byWeekday] });
});

test("splitSeries: at an occurrence that a DST gap moved (#54)", () => {
  const start = Z("2026-03-06T02:30[America/New_York]");
  const { after } = splitSeries({ start, freq: "daily" }, Z("2026-03-08T03:30[America/New_York]"));
  assert.deepEqual(strs(recur(after).take(2)), ["2026-03-08T03:30:00-04:00[America/New_York]", "2026-03-09T02:30:00-04:00[America/New_York]"]);
  checkSplits({ start, freq: "daily" });
  checkSplits({ start: start.with({ day: 8 }), freq: "daily", count: 3 });
  checkSplits({ start, freq: "daily", interval: 2, byHour: [2, 3] });
  // every date is in the gap
  checkSplits({ start: start.with({ day: 8 }), freq: "yearly", byMonth: [3], byWeekday: [{ weekday: "SU", nth: 2 }] });
  // the gap reaches the next day
  checkSplits({ start: Z("2026-03-26T23:30[America/Nuuk]"), freq: "daily", interval: 2, byHour: [0, 23] });
  // an ordinary occurrence on that day is still the start
  const nine = Z("2026-03-06T09:00[America/New_York]");
  assert.equal(String(splitSeries({ start: nine, freq: "daily" }, nine.add({ days: 2 })).after.start), String(nine.add({ days: 2 })));
});

test("splitSeries: by week number around New Year (#54)", () => {
  for (const interval of [1, 2, 3]) {
    checkSplits({ start: D("2024-06-01"), freq: "yearly", interval, byWeekNo: [1, 53, -1], byWeekday: ["MO", "FR", "SU"] }, 20);
  }
});

test("splitSeries: random rules with extra dates (#54)", async () => {
  const zones = ["America/New_York", "Australia/Lord_Howe", "America/Nuuk", "Africa/Casablanca"];
  await fc.assert(
    fc.property(
      fc.record({
        zone: fc.option(fc.constantFrom(...zones)),
        day: fc.nat(700),
        hour: fc.constantFrom(0, 2, 9, 23),
        freq: fc.constantFrom("daily", "weekly", "monthly", "yearly", "hourly"),
        interval: fc.integer({ min: 1, max: 4 }),
        byWeekday: fc.option(fc.uniqueArray(fc.constantFrom("MO", "WE", "SA", "SU"), { minLength: 1 }), { nil: undefined }),
        byHour: fc.option(fc.uniqueArray(fc.constantFrom(0, 2, 3, 23), { minLength: 1 }), { nil: undefined }),
        dstGap: fc.constantFrom("fire", "skip"),
        dstOverlap: fc.constantFrom("first", "second"),
        extra: fc.array(fc.nat(24 * 60), { maxLength: 4 }),
        drop: fc.array(fc.nat(8), { maxLength: 3 }),
        count: fc.option(fc.integer({ min: 1, max: 12 }), { nil: undefined }),
      }),
      ({ zone, day, hour, extra, drop, count, ...parts }) => {
        const wall = D("2026-01-01").add({ days: day }).toPlainDateTime({ hour, minute: 30 });
        const start = zone ? wall.toZonedDateTime(zone) : wall;
        if (parts.freq === "hourly") parts.byHour = undefined; // most such rules never match
        const rule = { ...parts, start, include: extra.map((hours) => start.add({ hours })) } as RecurRule;
        const some = recur(rule).take(9).toArray();
        rule.exclude = drop.flatMap((i) => some[i] ?? []);
        if (count !== undefined) rule.count = count;
        checkSplits(rule, 5);
      },
    ),
    { numRuns: 1500 },
  );
});

test("splitSeries: at an extra date after `until`, the second half starts there (#54)", () => {
  const rule = { start: D("2026-01-01"), freq: "daily" as const, interval: 2, until: D("2026-01-05"), include: [D("2026-02-01")] };
  const { before, after } = splitSeries(rule, D("2026-02-01"));
  assert.deepEqual(strs(recur(before)), ["2026-01-01", "2026-01-03", "2026-01-05"]);
  assert.deepEqual(strs(recur(after)), ["2026-02-01"]);
  assert.equal(after.exclude, undefined);
  // with a later end, no date from before the cut comes back
  assert.deepEqual(strs(recur({ ...after, until: D("2026-02-06") })), ["2026-02-01", "2026-02-03", "2026-02-05"]);
  // a filter and an interval that never meet from there: it keeps the earlier start
  checkSplits({ start: D("2026-01-15"), freq: "monthly", interval: 12, byMonth: [1], until: D("2026-03-01"), include: [D("2026-04-10")] });
  // another time zone, and a start without a date
  const start = Z("2026-01-05T09:00[America/New_York]");
  checkSplits({ start, freq: "daily", until: start.add({ days: 2 }), include: [Z("2026-01-20T21:00[Europe/Paris]")] });
  const T = (s: string) => Temporal.PlainTime.from(s);
  const hours: RecurRule = { start: T("09:00"), freq: "hourly", until: T("11:00"), include: [T("15:30")] };
  assert.deepEqual(strs(recur(splitSeries(hours, T("15:30")).after)), ["15:30:00"]);
});
