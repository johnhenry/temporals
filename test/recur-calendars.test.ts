// recur() on non-ISO calendars (#16). Uses temporal-polyfill/full: the default
// build has no data for most of these calendars.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Temporal } from "temporal-polyfill/full";
import { formatRule, recur, recurFromString, ruleFromString, splitSeries, type RecurRule } from "../src/index.js";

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

test("a monthly Hebrew rule that starts in Adar I (M05L) is not affected by the leap-month check", () => {
  const start = D("2024-02-10", "hebrew");
  assert.equal(start.monthCode, "M05L");
  assert.deepEqual(
    recur({ start, freq: "monthly", count: 2 }).toArray().map((d) => d.monthCode),
    ["M05L", "M06"],
  );
});

test("a yearly rule that starts in Hebrew Adar I (M05L) throws", () => {
  const start = D("2024-02-10", "hebrew");
  const re = /yearly .*leap month \(M05L, "hebrew" calendar\) is unsupported/;
  assert.throws(() => recur({ start, freq: "yearly", count: 2 }), rangeError(re));
  assert.throws(() => recur({ start: start.toZonedDateTime("Asia/Jerusalem"), freq: "yearly", count: 2 }), rangeError(re));
  assert.equal(recur({ start, freq: "weekly", count: 6 }).toArray().at(-1)!.monthCode, "M06");
  assert.equal(recur({ start, freq: "daily", count: 40 }).toArray().length, 40);
});

// The package runs on native Temporal and on the polyfill, whose calendar data differ.
const native = (globalThis as unknown as { Temporal: typeof Temporal }).Temporal;
for (const [impl, T] of [["polyfill", Temporal], ["native", native]] as const) {
  const on = (iso: string, calendar: string) => T.PlainDate.from(iso).withCalendar(calendar);
  const label = (d: { year: number; monthCode: string; day: number }) => `${d.year} ${d.monthCode}-${d.day}`;
  const labels = (rule: RecurRule<Temporal.PlainDate>) => recur(rule).toArray().map(label);
  const iso = (rule: RecurRule<Temporal.PlainDate>) =>
    recur(rule).toArray().map((d) => d.withCalendar("iso8601").toString());

  test(`yearly without byMonth repeats the named month (${impl})`, () => {
    // Chinese 2025 has a leap month M06L, so M08 is month 9 that year and month 8 in the others.
    assert.deepEqual(labels({ start: on("2025-10-01", "chinese"), freq: "yearly", count: 3 }), [
      "2025 M08-10",
      "2026 M08-10",
      "2027 M08-10",
    ]);
    const start = on("2024-10-01", "chinese");
    assert.deepEqual(labels({ start, freq: "yearly", count: 3 }), ["2024 M08-29", "2025 M08-29", "2026 M08-29"]);
    // Hebrew 5784 is a leap year: M07 (Nisan) is month 8 there and month 7 in 5785 and 5786.
    const nisan = on("2024-05-01", "hebrew");
    assert.deepEqual(labels({ start: nisan, freq: "yearly", count: 3 }), ["5784 M07-23", "5785 M07-23", "5786 M07-23"]);
    assert.deepEqual(iso({ start: nisan, freq: "yearly", count: 3 }), ["2024-05-01", "2025-04-21", "2026-04-10"]);
    // The number is still there for whoever wants it.
    assert.deepEqual(
      labels({ start: nisan, freq: "yearly", byMonth: [nisan.month], count: 3 }),
      ["5784 M07-23", "5785 M08-23", "5786 M08-23"],
    );
  });

  test(`yearly without byMonth matches a day-by-day search (${impl})`, () => {
    for (const calendar of ["hebrew", "chinese", "dangi", "persian", "islamic-umalqura", "coptic", "gregory", "iso8601"]) {
      for (const from of ["2023-09-05", "2024-04-20", "2024-10-30", "2025-10-01"]) {
        const start = on(from, calendar);
        const until = start.add({ days: 5000 });
        const expected: string[] = [];
        for (let d = start; T.PlainDate.compare(d, until) <= 0; d = d.add({ days: 1 })) {
          if (d.monthCode === start.monthCode && d.day === start.day) expected.push(d.toString());
        }
        assert.ok(expected.length > 2);
        assert.deepEqual(recur({ start, freq: "yearly", until }).toArray().map(String), expected, `${calendar} ${from}`);
      }
    }
  });

  test(`yearly by named month: a day the month doesn't have skips the year (${impl})`, () => {
    // Heshvan (M02) has 30 days only in years of 355 or 385 days.
    const start = T.PlainDate.from({ calendar: "hebrew", year: 5785, monthCode: "M02", day: 30 });
    const out = recur({ start, freq: "yearly", count: 4 }).toArray();
    assert.deepEqual(
      out.map((d) => `${label(d)} ${d.daysInYear}`),
      ["5785 M02-30 355", "5787 M02-30 385", "5788 M02-30 355", "5791 M02-30 355"],
    );
  });

  test(`yearly by named month with interval, count, until and a formatRule round trip (${impl})`, () => {
    const start = on("2024-05-01", "hebrew");
    const byInterval: RecurRule<Temporal.PlainDate> = { start, freq: "yearly", interval: 3, count: 3 };
    const expected = ["5784 M07-23", "5787 M07-23", "5790 M07-23"];
    assert.deepEqual(labels(byInterval), expected);
    assert.equal(formatRule(byInterval), "FREQ=YEARLY;INTERVAL=3;COUNT=3");
    assert.deepEqual(labels(ruleFromString(formatRule(byInterval), start)), expected);

    // `until` is inclusive; the text form is an ISO date.
    const last = T.PlainDate.from({ calendar: "hebrew", year: 5786, monthCode: "M07", day: 23 });
    const byUntil: RecurRule<Temporal.PlainDate> = { start, freq: "yearly", until: last };
    assert.deepEqual(labels(byUntil), ["5784 M07-23", "5785 M07-23", "5786 M07-23"]);
    assert.equal(formatRule(byUntil), "FREQ=YEARLY;UNTIL=20260410");
    assert.deepEqual(labels(ruleFromString(formatRule(byUntil), start)), labels(byUntil));
    assert.deepEqual(labels({ start, freq: "yearly", until: last.subtract({ days: 1 }) }), ["5784 M07-23", "5785 M07-23"]);
  });

  test(`monthly from Adar I matches a day-by-day search, and splitSeries can cut there (${impl})`, () => {
    for (const day of [1, 30]) {
      const start = T.PlainDate.from({ calendar: "hebrew", year: 5784, monthCode: "M05L", day });
      const until = start.add({ days: 1200 });
      const expected: string[] = [];
      for (let d = start; T.PlainDate.compare(d, until) <= 0; d = d.add({ days: 1 })) {
        if (d.day === day) expected.push(d.toString());
      }
      assert.ok(expected.length > 15);
      assert.deepEqual(recur({ start, freq: "monthly", until }).toArray().map(String), expected);
    }
    const rule: RecurRule<Temporal.PlainDate> = { start: on("2024-01-11", "hebrew"), freq: "monthly", count: 4 };
    const all = recur(rule).toArray();
    assert.deepEqual(all.map((d) => d.monthCode), ["M05", "M05L", "M06", "M07"]);
    const { before, after } = splitSeries(rule, all[1]!);
    assert.deepEqual([...recur(before), ...recur(after)].map(String), all.map(String));
  });

  test(`yearly by named month keeps date-time starts and splitSeries working (${impl})`, () => {
    const start = on("2025-10-01", "dangi").toZonedDateTime({ timeZone: "Asia/Seoul", plainTime: "09:30" });
    const rule: RecurRule<Temporal.ZonedDateTime> = { start, freq: "yearly", count: 4 };
    const all = recur(rule).toArray();
    assert.deepEqual(all.map((d) => `${d.monthCode}-${d.day} ${d.hour}:${d.minute}`), Array(4).fill("M08-10 9:30"));
    const { before, after } = splitSeries(rule, all[2]!);
    assert.deepEqual([...recur(before), ...recur(after)].map(String), all.map(String));
  });
}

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

test("splitSeries: a cut in a leap month in which the rule cannot start (#54)", () => {
  const check = (rule: RecurRule<Temporal.PlainDate>, n: number) => {
    const all = recur(rule).take(n).toArray();
    const cuts = all.filter((d) => d.monthCode.endsWith("L"));
    assert.ok(cuts.length > 0);
    for (const at of cuts) {
      const i = all.indexOf(at);
      const { before, after } = splitSeries(rule, at);
      assert.deepEqual(recur(before).toArray().map(String), all.slice(0, i).map(String));
      assert.deepEqual(recur(after).take(n - i).toArray().map(String), all.slice(i).map(String));
    }
    return splitSeries(rule, cuts[0]!).after;
  };
  check({ start: D("2025-03-01", "chinese"), freq: "monthly", byMonthDay: [1, 15] }, 24);
  check({ start: D("2025-03-01", "dangi"), freq: "yearly", byMonthDay: [3] }, 24);
  check({ start: D("2023-10-01", "hebrew"), freq: "yearly", byWeekday: ["MO"] }, 40);
  // a monthly rule can start in Adar I, so nothing is before the cut
  const after = check({ start: D("2023-10-01", "hebrew"), freq: "monthly", byMonthDay: [5] }, 12);
  assert.equal(after.exclude, undefined);
});
