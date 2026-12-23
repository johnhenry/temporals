import { test } from "node:test";
import assert from "node:assert/strict";
import { Temporal } from "temporal-polyfill";
import { startOf, endOf, truncate, quarterOf, fiscalQuarterOf, fiscalYearOf } from "../src/index.js";

const DT = (s: string) => Temporal.PlainDateTime.from(s);
const D = (s: string) => Temporal.PlainDate.from(s);

test("startOf: year / quarter / month / day / hour", () => {
  const t = DT("2026-05-17T13:45:30");
  assert.equal(startOf(t, "year").toString(), "2026-01-01T00:00:00");
  assert.equal(startOf(t, "quarter").toString(), "2026-04-01T00:00:00");
  assert.equal(startOf(t, "month").toString(), "2026-05-01T00:00:00");
  assert.equal(startOf(t, "day").toString(), "2026-05-17T00:00:00");
  assert.equal(startOf(t, "hour").toString(), "2026-05-17T13:00:00");
});

test("startOf: week honours weekStart", () => {
  assert.equal(startOf(D("2026-01-01"), "week").toString(), "2025-12-29"); // Monday
  assert.equal(startOf(D("2026-01-01"), "week", { weekStart: "SU" }).toString(), "2025-12-28");
});

test("endOf: exclusive upper bound (start of next unit)", () => {
  assert.equal(endOf(DT("2026-05-17T13:45:30"), "month").toString(), "2026-06-01T00:00:00");
  assert.equal(endOf(DT("2026-05-17T13:45:30"), "quarter").toString(), "2026-07-01T00:00:00");
});

test("startOf: ZonedDateTime day is DST-aware midnight", () => {
  const z = startOf(Temporal.ZonedDateTime.from("2026-03-08T13:00[America/New_York]"), "day");
  assert.equal(z.toPlainTime().toString(), "00:00:00");
  assert.equal(z.toPlainDate().toString(), "2026-03-08");
});

test("quarter and fiscal helpers", () => {
  assert.equal(quarterOf(D("2026-05-17")), 2);
  // fiscal year starting in October: Apr–Jun is fiscal Q3
  assert.equal(fiscalQuarterOf(D("2026-05-17"), 10), 3);
  assert.equal(fiscalQuarterOf(D("2026-10-01"), 10), 1);
  assert.equal(fiscalYearOf(D("2026-05-17"), 10), 2026);
  assert.equal(fiscalYearOf(D("2026-11-01"), 10), 2027);
});

import { isoWeekOf, dstSavingsNanoseconds } from "../src/index.js";

test("quarterOf / fiscal helpers refuse non-12-month calendars instead of answering wrongly", () => {
  const leapHebrew = Temporal.PlainDate.from({ year: 5784, monthCode: "M05", day: 1, calendar: "hebrew" });
  assert.equal(leapHebrew.monthsInYear, 13);
  assert.throws(() => quarterOf(leapHebrew), RangeError);
  assert.throws(() => fiscalQuarterOf(leapHebrew, 4), RangeError);
  assert.throws(() => fiscalYearOf(leapHebrew, 4), RangeError);
  assert.equal(quarterOf(D("2026-05-17")), 2);
});

test("isoWeekOf: ISO week number and week-year (year boundary)", () => {
  assert.deepEqual(isoWeekOf(D("2026-01-01")), { year: 2026, week: 1 });
  assert.deepEqual(isoWeekOf(D("2027-01-01")), { year: 2026, week: 53 });
  assert.deepEqual(isoWeekOf(D("2024-12-30")), { year: 2025, week: 1 });
  assert.deepEqual(isoWeekOf(DT("2026-05-17T13:45:30")), { year: 2026, week: 20 });
  const hebrew = Temporal.PlainDate.from("2026-05-17").withCalendar("hebrew");
  assert.throws(() => isoWeekOf(hebrew), RangeError);
});

test("dstSavingsNanoseconds: raw DST shift, caller decides what it means", () => {
  const H = 3_600_000_000_000;
  const z = (s: string) => Temporal.ZonedDateTime.from(s);
  assert.equal(dstSavingsNanoseconds(z("2026-07-01T12:00[America/New_York]")), H);
  assert.equal(dstSavingsNanoseconds(z("2026-01-01T12:00[America/New_York]")), 0);
  assert.equal(dstSavingsNanoseconds(z("2026-07-01T12:00[Asia/Tokyo]")), 0);
  // Southern hemisphere
  assert.equal(dstSavingsNanoseconds(z("2026-01-01T12:00[Australia/Sydney]")), H);
  // Negative-DST zone: Dublin summer (IST) is the larger offset, so by this definition it is "savings"
  assert.equal(dstSavingsNanoseconds(z("2026-07-01T12:00[Europe/Dublin]")), H);
});

// --- #21: fiscal-year / fiscal-quarter units -------------------------------

test("startOf/endOf fiscalYear: October start, across the calendar-year boundary", () => {
  const o = { fiscalStartMonth: 10 };
  // Before the start month: the fiscal year began in the previous calendar year.
  assert.equal(startOf(D("2026-05-17"), "fiscalYear", o).toString(), "2025-10-01");
  assert.equal(endOf(D("2026-05-17"), "fiscalYear", o).toString(), "2026-10-01");
  // On/after the start month: it began this calendar year.
  assert.equal(startOf(D("2026-11-30"), "fiscalYear", o).toString(), "2026-10-01");
  assert.equal(endOf(D("2026-11-30"), "fiscalYear", o).toString(), "2027-10-01");
  // Boundaries: the first day is its own start; the last day belongs to the old year.
  assert.equal(startOf(D("2026-10-01"), "fiscalYear", o).toString(), "2026-10-01");
  assert.equal(startOf(D("2026-09-30"), "fiscalYear", o).toString(), "2025-10-01");
  assert.equal(startOf(D("2026-01-01"), "fiscalYear", o).toString(), "2025-10-01");
  assert.equal(startOf(D("2025-12-31"), "fiscalYear", o).toString(), "2025-10-01");
  // Day 31 in a month whose fiscal start month is shorter must not clamp wrongly.
  assert.equal(startOf(D("2026-03-31"), "fiscalYear", { fiscalStartMonth: 2 }).toString(), "2026-02-01");
  assert.equal(startOf(D("2026-01-31"), "fiscalYear", { fiscalStartMonth: 2 }).toString(), "2025-02-01");
});

test("startOf/endOf fiscalYear: January start (default) equals the calendar year", () => {
  for (const s of ["2026-01-01", "2026-05-17", "2026-12-31"]) {
    assert.equal(startOf(D(s), "fiscalYear").toString(), "2026-01-01");
    assert.equal(startOf(D(s), "fiscalYear", { fiscalStartMonth: 1 }).toString(), startOf(D(s), "year").toString());
    assert.equal(endOf(D(s), "fiscalYear", { fiscalStartMonth: 1 }).toString(), "2027-01-01");
  }
});

test("startOf/endOf fiscalQuarter: October and January starts", () => {
  const o = { fiscalStartMonth: 10 };
  // Oct-Dec Q1, Jan-Mar Q2, Apr-Jun Q3, Jul-Sep Q4.
  assert.equal(startOf(D("2026-11-15"), "fiscalQuarter", o).toString(), "2026-10-01");
  assert.equal(endOf(D("2026-11-15"), "fiscalQuarter", o).toString(), "2027-01-01");
  assert.equal(startOf(D("2026-05-31"), "fiscalQuarter", o).toString(), "2026-04-01");
  assert.equal(endOf(D("2026-05-31"), "fiscalQuarter", o).toString(), "2026-07-01");
  // A start month that is not quarter-aligned: Feb start => Feb-Apr, May-Jul, Aug-Oct, Nov-Jan.
  const f = { fiscalStartMonth: 2 };
  assert.equal(startOf(D("2026-01-31"), "fiscalQuarter", f).toString(), "2025-11-01");
  assert.equal(endOf(D("2026-01-31"), "fiscalQuarter", f).toString(), "2026-02-01");
  assert.equal(startOf(D("2026-12-05"), "fiscalQuarter", f).toString(), "2026-11-01");
  assert.equal(endOf(D("2026-12-05"), "fiscalQuarter", f).toString(), "2027-02-01");
  // January start: same as the calendar quarter.
  assert.equal(startOf(D("2026-05-17"), "fiscalQuarter").toString(), startOf(D("2026-05-17"), "quarter").toString());
  assert.equal(endOf(D("2026-05-17"), "fiscalQuarter").toString(), "2026-07-01");
});

test("fiscal units agree with fiscalYearOf / fiscalQuarterOf for every month and start month", () => {
  for (let fsm = 1; fsm <= 12; fsm++) {
    const o = { fiscalStartMonth: fsm };
    for (let m = 1; m <= 12; m++) {
      const p = Temporal.PlainDate.from({ year: 2026, month: m, day: 28 });
      const ys = startOf(p, "fiscalYear", o);
      const ye = endOf(p, "fiscalYear", o);
      assert.equal(ys.month, fsm);
      assert.equal(ys.day, 1);
      assert.ok(Temporal.PlainDate.compare(ys, p) <= 0 && Temporal.PlainDate.compare(p, ye) < 0);
      assert.equal(ys.until(ye, { largestUnit: "months" }).months, 12);
      assert.equal(fiscalYearOf(ys, fsm), fiscalYearOf(p, fsm));
      assert.equal(fiscalYearOf(ye.subtract({ days: 1 }), fsm), fiscalYearOf(p, fsm));
      assert.equal(fiscalYearOf(ye, fsm), fiscalYearOf(p, fsm) + 1);
      const qs = startOf(p, "fiscalQuarter", o);
      const qe = endOf(p, "fiscalQuarter", o);
      assert.ok(Temporal.PlainDate.compare(qs, p) <= 0 && Temporal.PlainDate.compare(p, qe) < 0);
      assert.equal(qs.until(qe, { largestUnit: "months" }).months, 3);
      assert.equal(fiscalQuarterOf(qs, fsm), fiscalQuarterOf(p, fsm));
      assert.equal(fiscalQuarterOf(qe.subtract({ days: 1 }), fsm), fiscalQuarterOf(p, fsm));
      assert.equal(fiscalQuarterOf(qs.subtract({ days: 1 }), fsm), ((fiscalQuarterOf(p, fsm) + 2) % 4) + 1);
    }
  }
});

test("fiscal units: PlainDateTime and PlainYearMonth; truncate is the same function", () => {
  const o = { fiscalStartMonth: 10 };
  assert.equal(startOf(DT("2026-05-17T13:45:30.123"), "fiscalYear", o).toString(), "2025-10-01T00:00:00");
  assert.equal(endOf(DT("2026-05-17T13:45:30.123"), "fiscalYear", o).toString(), "2026-10-01T00:00:00");
  assert.equal(startOf(DT("2026-12-31T23:59:59"), "fiscalQuarter", o).toString(), "2026-10-01T00:00:00");
  assert.equal(endOf(DT("2026-12-31T23:59:59"), "fiscalQuarter", o).toString(), "2027-01-01T00:00:00");
  assert.equal(truncate(DT("2026-05-17T13:45:30"), "fiscalYear", o).toString(), "2025-10-01T00:00:00");
  const ym = Temporal.PlainYearMonth.from("2026-05");
  assert.equal(startOf(ym, "fiscalYear", o).toString(), "2025-10");
  assert.equal(endOf(ym, "fiscalYear", o).toString(), "2026-10");
  assert.equal(startOf(ym, "fiscalQuarter", o).toString(), "2026-04");
});

test("fiscal units: ZonedDateTime boundaries are DST-aware midnights", () => {
  // Fiscal year starting in November: 2026-11-01 is the US fall-back day, so the
  // first day of the fiscal year is 25 hours long and starts at 00:00 EDT (-04:00).
  const ny = Temporal.ZonedDateTime.from("2027-03-14T12:00[America/New_York]");
  const ys = startOf(ny, "fiscalYear", { fiscalStartMonth: 11 });
  assert.equal(ys.toString(), "2026-11-01T00:00:00-04:00[America/New_York]");
  assert.equal(endOf(ny, "fiscalYear", { fiscalStartMonth: 11 }).toString(), "2027-11-01T00:00:00-04:00[America/New_York]");
  assert.equal(startOf(ny, "fiscalQuarter", { fiscalStartMonth: 11 }).toString(), "2027-02-01T00:00:00-05:00[America/New_York]");
  assert.equal(endOf(ny, "fiscalQuarter", { fiscalStartMonth: 11 }).toString(), "2027-05-01T00:00:00-04:00[America/New_York]");
});

test("fiscal units: invalid fiscalStartMonth, time-only points and non-12-month years throw", () => {
  for (const bad of [0, 13, 1.5, Number.NaN, -1]) {
    assert.throws(() => startOf(D("2026-05-17"), "fiscalYear", { fiscalStartMonth: bad }), RangeError);
    assert.throws(() => endOf(D("2026-05-17"), "fiscalQuarter", { fiscalStartMonth: bad }), RangeError);
  }
  assert.throws(() => startOf(Temporal.PlainTime.from("10:00"), "fiscalYear", { fiscalStartMonth: 10 }), TypeError);
  assert.throws(() => startOf(Temporal.PlainTime.from("10:00"), "fiscalQuarter"), TypeError);
  // Hebrew 5784 is a leap year with 13 months: the 12-month guard applies.
  const heb = Temporal.PlainDate.from({ calendar: "hebrew", year: 5784, month: 3, day: 1 });
  assert.equal(heb.monthsInYear, 13);
  assert.throws(() => startOf(heb, "fiscalYear", { fiscalStartMonth: 10 }), RangeError);
  assert.throws(() => endOf(heb, "fiscalQuarter", { fiscalStartMonth: 10 }), RangeError);
});

test("startOf/endOf month on a PlainYearMonth returns the month itself instead of throwing", () => {
  const ym = Temporal.PlainYearMonth.from("2026-05");
  assert.equal(startOf(ym, "month").toString(), "2026-05");
  assert.equal(endOf(ym, "month").toString(), "2026-06");
});
