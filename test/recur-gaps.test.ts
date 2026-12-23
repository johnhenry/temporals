import { test } from "node:test";
import assert from "node:assert/strict";
import { Temporal } from "temporal-polyfill";
import { Temporal as TemporalFull } from "temporal-polyfill/full";
import { recur, recurFromString, ruleFromString } from "../src/index.js";

const D = (s: string) => Temporal.PlainDate.from(s);
const Z = (s: string) => Temporal.ZonedDateTime.from(`${s}[America/New_York]`);
const strs = (it: Iterable<{ toString(): string }>) => [...it].map((x) => x.toString());

test("EXDATE: exclude removes matching occurrences (count is post-exclusion)", () => {
  const out = recur({
    start: D("2026-01-01"),
    freq: "daily",
    count: 4,
    exclude: [D("2026-01-02"), D("2026-01-03")],
  }).toArray();
  // count counts returned occurrences: Jan 2 & 3 skipped, 4 real ones returned
  assert.deepEqual(out.map(String), ["2026-01-01", "2026-01-04", "2026-01-05", "2026-01-06"]);
});

test("RDATE: include merges extra dates in sorted order (deduped)", () => {
  const out = recur({
    start: D("2026-01-01"),
    freq: "weekly", // Thursdays
    count: 4,
    include: [D("2026-01-03"), D("2026-01-08")],
  }).toArray();
  // rule: Jan 1, 8, 15, 22 (Thursdays); + RDATE Jan 3, Jan 8(dup) → merged
  assert.deepEqual(out.map(String), ["2026-01-01", "2026-01-03", "2026-01-08", "2026-01-15"]);
});

test("EXDATE + RDATE together", () => {
  const out = recur({
    start: D("2026-01-01"),
    freq: "daily",
    count: 3,
    include: [D("2026-06-15")],
    exclude: [D("2026-01-02")],
  }).toArray();
  assert.deepEqual(out.map(String), ["2026-01-01", "2026-01-03", "2026-01-04"]);
});

test("DST parity: zoned daily across a spring-forward gap (fire vs skip)", () => {
  const start = Z("2026-03-07T02:30");
  const fire = recur({ start, freq: "daily", count: 3 }).toArray();
  assert.deepEqual(fire.map((z) => z.toPlainTime().toString()), ["02:30:00", "03:30:00", "02:30:00"]);

  const skip = recur({ start, freq: "daily", count: 3, dstGap: "skip" }).toArray();
  assert.deepEqual(skip.map((z) => z.toPlainDate().toString()), ["2026-03-07", "2026-03-09", "2026-03-10"]);
});

test("DST parity: zoned overlap first vs second offset", () => {
  const start = Z("2026-11-01T01:30");
  assert.equal(recur({ start, freq: "daily", count: 1 })[Symbol.iterator]().next().value!.offset, "-04:00");
  assert.equal(
    recur({ start, freq: "daily", count: 1, dstOverlap: "second" }).toArray()[0]!.offset,
    "-05:00",
  );
});

test("calendar-safe: Hebrew monthly steps through a 13-month leap year", () => {
  const start = TemporalFull.PlainDate.from("2023-09-16").withCalendar("hebrew").with({ day: 1 });
  const out = strs(recur({ start, freq: "monthly", count: 14 }));
  assert.deepEqual(out, [
    "2023-09-16[u-ca=hebrew]", "2023-10-16[u-ca=hebrew]", "2023-11-14[u-ca=hebrew]",
    "2023-12-13[u-ca=hebrew]", "2024-01-11[u-ca=hebrew]", "2024-02-10[u-ca=hebrew]",
    "2024-03-11[u-ca=hebrew]", "2024-04-09[u-ca=hebrew]", "2024-05-09[u-ca=hebrew]",
    "2024-06-07[u-ca=hebrew]", "2024-07-07[u-ca=hebrew]", "2024-08-05[u-ca=hebrew]",
    "2024-09-04[u-ca=hebrew]", "2024-10-03[u-ca=hebrew]",
  ]);
  // month numbers reach 13 (would break under year*12 math)
  assert.equal(TemporalFull.PlainDate.from(out[12]!).month, 13);
});

test("impossible rules now throw instead of silently stopping", () => {
  assert.throws(
    () => recur({ start: D("2026-01-01"), freq: "monthly", byMonth: [2], byMonthDay: [31] }).first(),
    /no occurrences/,
  );
});

// --- RRULE strings: numeric values must be integers -------------------------

test("ruleFromString: rejects non-integer COUNT / INTERVAL / BY* values", () => {
  const bad = (s: string) =>
    assert.throws(
      () => ruleFromString(s, D("2026-01-01")),
      (err: unknown) => err instanceof RangeError && /temporals: invalid/.test((err as Error).message),
      s,
    );
  bad("FREQ=DAILY;COUNT=abc");
  bad("FREQ=DAILY;COUNT=");
  bad("FREQ=DAILY;COUNT=1.5");
  bad("FREQ=DAILY;COUNT=-2");
  bad("FREQ=DAILY;INTERVAL=two");
  bad("FREQ=MONTHLY;BYMONTHDAY=1,x");
  bad("FREQ=YEARLY;BYMONTH=");
  bad("FREQ=DAILY;BYHOUR=9.5");
  // Valid forms still parse, including COUNT=0 (what formatRule writes for an empty half).
  assert.equal(ruleFromString("FREQ=DAILY;COUNT=0", D("2026-01-01")).count, 0);
  assert.deepEqual(ruleFromString("FREQ=MONTHLY;BYMONTHDAY=-1, +15", D("2026-01-01")).byMonthDay, [-1, 15]);
});

test("recur: a NaN count throws instead of running unbounded", () => {
  assert.throws(
    () => recur({ start: D("2026-01-01"), freq: "daily", count: Number.NaN }),
    (err: unknown) => err instanceof RangeError && /count/.test((err as Error).message),
  );
});

// --- BY* parts that a frequency cannot apply --------------------------------

test("recur: BY* parts the frequency cannot apply throw instead of being ignored", () => {
  const throws = (rule: Parameters<typeof recur>[0], re: RegExp) =>
    assert.throws(() => recur(rule), (err: unknown) => err instanceof RangeError && re.test((err as Error).message));
  throws({ start: D("2026-01-01"), freq: "weekly", byMonthDay: [15] }, /BYMONTHDAY.*WEEKLY/);
  throws({ start: D("2026-01-01"), freq: "weekly", byYearDay: [100] }, /BYYEARDAY.*WEEKLY/);
  throws({ start: D("2026-01-01"), freq: "monthly", byYearDay: [100] }, /BYYEARDAY.*MONTHLY/);
  assert.throws(() => recurFromString("FREQ=WEEKLY;BYMONTHDAY=15", D("2026-01-01")), /BYMONTHDAY/);
  // Empty lists mean "not set"; combinations that are applied keep working.
  assert.deepEqual(
    strs(recur({ start: D("2026-01-01"), freq: "weekly", byMonthDay: [], byYearDay: [], count: 2 })),
    ["2026-01-01", "2026-01-08"],
  );
  assert.deepEqual(
    strs(recur({ start: D("2026-01-01"), freq: "daily", byYearDay: [100], count: 1 })),
    ["2026-04-10"],
  );
});

// --- #34: YEARLY + numbered BYDAY without BYMONTH counts within the year ----

test("YEARLY + numbered BYDAY without BYMONTH is the nth weekday of the year (#34)", () => {
  const run = (rule: string, start: string) =>
    strs(recurFromString(rule, Temporal.PlainDateTime.from(start)));
  assert.deepEqual(run("FREQ=YEARLY;BYDAY=2FR;COUNT=3", "2025-09-14T07:30:00"), [
    "2026-01-09T07:30:00",
    "2027-01-08T07:30:00",
    "2028-01-14T07:30:00",
  ]);
  assert.deepEqual(run("FREQ=YEARLY;BYDAY=-1FR;COUNT=2", "2025-09-14T07:30:00"), [
    "2025-12-26T07:30:00",
    "2026-12-25T07:30:00",
  ]);
  // RFC 5545 section 3.8.5.3: every 20th Monday of the year.
  assert.deepEqual(run("FREQ=YEARLY;BYDAY=20MO;COUNT=3", "1997-05-19T09:00:00"), [
    "1997-05-19T09:00:00",
    "1998-05-18T09:00:00",
    "1999-05-17T09:00:00",
  ]);
  // 53rd Thursday only exists in some years; -53 likewise.
  assert.deepEqual(strs(recurFromString("FREQ=YEARLY;BYDAY=53TH;COUNT=2", D("2020-01-01"))), [
    "2020-12-31",
    "2026-12-31",
  ]);
  assert.deepEqual(strs(recurFromString("FREQ=YEARLY;BYDAY=-53TH;COUNT=1", D("2020-01-01"))), ["2020-01-02"]);
  // Mixed with an un-numbered weekday, and limited by BYMONTHDAY.
  assert.deepEqual(strs(recurFromString("FREQ=YEARLY;BYDAY=1MO,-1MO;COUNT=4", D("2026-01-01"))), [
    "2026-01-05",
    "2026-12-28",
    "2027-01-04",
    "2027-12-27",
  ]);
  assert.deepEqual(strs(recurFromString("FREQ=YEARLY;BYDAY=1MO;BYMONTHDAY=5;COUNT=2", D("2026-01-01"))), [
    "2026-01-05",
    "2032-01-05",
  ]);
});

test("YEARLY + numbered BYDAY with BYMONTH still counts within each listed month", () => {
  assert.deepEqual(strs(recurFromString("FREQ=YEARLY;BYMONTH=3,11;BYDAY=2SU;COUNT=4", D("2026-01-01"))), [
    "2026-03-08",
    "2026-11-08",
    "2027-03-14",
    "2027-11-14",
  ]);
  // Un-numbered BYDAY in a YEARLY rule is every such weekday, as before.
  assert.deepEqual(strs(recurFromString("FREQ=YEARLY;BYDAY=MO;COUNT=3", D("2026-01-01"))), [
    "2026-01-05",
    "2026-01-12",
    "2026-01-19",
  ]);
});
