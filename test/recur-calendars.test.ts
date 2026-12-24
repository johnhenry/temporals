// recur() on non-ISO calendars (#16). Uses temporal-polyfill/full: the default
// build has no data for most of these calendars.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Temporal } from "temporal-polyfill/full";
import { recur, recurFromString, type RecurRule } from "../src/index.js";

const D = (iso: string, calendar: string) => Temporal.PlainDate.from(iso).withCalendar(calendar);
const rangeError = (re: RegExp) => (err: unknown) => err instanceof RangeError && re.test((err as Error).message);
const yearDays = (rule: RecurRule<Temporal.PlainDate>) =>
  recur(rule)
    .toArray()
    .map((d) => `${d.year} ${d.dayOfYear}/${d.daysInYear}`);

for (const calendar of ["hebrew", "persian", "islamic-umalqura", "chinese", "gregory"]) {
  test(`byWeekNo: a ${calendar} start throws up front, naming the calendar`, () => {
    const start = D("2026-01-01", calendar);
    const re = new RegExp(`BYWEEKNO.*"${calendar}" calendar`);
    assert.throws(() => recur({ start, freq: "yearly", byWeekNo: [10], byWeekday: ["MO"] }), rangeError(re));
    assert.throws(() => recurFromString("FREQ=YEARLY;BYWEEKNO=-1", start.toPlainDateTime("09:00")), rangeError(re));
    // An empty list means "not set".
    assert.equal(recur({ start, freq: "yearly", byWeekNo: [], count: 1 }).toArray().length, 1);
  });
}

test("byWeekNo: an ISO start is unchanged", () => {
  const out = recur({ start: D("2026-01-01", "iso8601"), freq: "yearly", byWeekNo: [10, -1], byWeekday: ["MO"], count: 3 });
  assert.deepEqual(out.toArray().map(String), ["2026-03-02", "2026-12-28", "2027-03-08"]);
});

test("a yearly or monthly rule that starts in a Chinese or Dangi leap month throws", () => {
  for (const calendar of ["chinese", "dangi"]) {
    const start = D("2025-08-01", calendar);
    assert.equal(start.monthCode, "M06L");
    for (const freq of ["yearly", "monthly"] as const) {
      const re = new RegExp(`${freq} .*leap month \\(M06L, "${calendar}" calendar\\) is unsupported`);
      assert.throws(() => recur({ start, freq, count: 2 }), rangeError(re));
      assert.throws(() => recur({ start: start.toZonedDateTime("Asia/Seoul"), freq, count: 2 }), rangeError(re));
    }
    // Weekly and daily rules don't step in months.
    assert.deepEqual(
      recur({ start, freq: "weekly", count: 2 }).toArray().map((d) => d.withCalendar("iso8601").toString()),
      ["2025-08-01", "2025-08-08"],
    );
    assert.equal(recur({ start, freq: "daily", count: 40 }).toArray().length, 40);
  }
});

test("Chinese rules that start in an ordinary month keep working, through a leap month too", () => {
  const start = D("2025-06-25", "chinese"); // M06-1, the month before M06L
  assert.deepEqual(
    recur({ start, freq: "monthly", count: 3 }).toArray().map((d) => `${d.monthCode}-${d.day}`),
    ["M06-1", "M06L-1", "M07-1"],
  );
  assert.deepEqual(
    recur({ start, freq: "yearly", count: 3 }).toArray().map((d) => `${d.year} ${d.monthCode}-${d.day}`),
    ["2025 M06-1", "2026 M06-1", "2027 M06-1"],
  );
});

test("a Hebrew start in Adar I (M05L) is not affected by the leap-month check", () => {
  const start = D("2024-02-10", "hebrew");
  assert.equal(start.monthCode, "M05L");
  assert.deepEqual(
    recur({ start, freq: "monthly", count: 2 }).toArray().map((d) => d.monthCode),
    ["M05L", "M06"],
  );
});

test("byYearDay follows the Hebrew year length (353 to 385 days)", () => {
  const start = D("2023-09-16", "hebrew"); // 1 Tishri 5784
  assert.deepEqual(yearDays({ start, freq: "yearly", byYearDay: [-1], count: 4 }), [
    "5784 383/383",
    "5785 355/355",
    "5786 354/354",
    "5787 385/385",
  ]);
  // Day 385 exists only in the longest leap years.
  assert.deepEqual(yearDays({ start, freq: "yearly", byYearDay: [385], count: 1 }), ["5787 385/385"]);
});

test("byYearDay 366 falls only in Persian leap years", () => {
  assert.deepEqual(yearDays({ start: D("2024-03-20", "persian"), freq: "yearly", byYearDay: [366], count: 2 }), [
    "1403 366/366",
    "1408 366/366",
  ]);
});

test("byYearDay -1 is day 354 or 355 of an Islamic year, for yearly and daily rules", () => {
  const start = D("2024-07-08", "islamic-umalqura");
  const expected = recur({ start, freq: "yearly", byYearDay: [-1], count: 4 }).toArray();
  for (const d of expected) assert.equal(d.dayOfYear, d.daysInYear);
  assert.deepEqual(new Set(expected.map((d) => d.daysInYear)), new Set([354, 355]));
  assert.deepEqual(
    recur({ start, freq: "daily", byYearDay: [-1], count: 4 }).toArray().map(String),
    expected.map(String),
  );
});
