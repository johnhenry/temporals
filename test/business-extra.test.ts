import { test } from "node:test";
import assert from "node:assert/strict";
import "temporal-polyfill/global";
import { Temporal } from "temporal-polyfill";
import { Interval, IntervalSet } from "../src/index.js";
import {
  BusinessCalendar,
  Holidays,
  easterHoliday,
  usFederalHolidays,
  ukBankHolidays,
  canadaFederalHolidays,
  WorkingHours,
  businessDuration,
  meetingSlots,
  minimizeFragmentation,
  preferMornings,
  timezoneFairness,
  type HolidayRule,
  type MeetingSlot,
} from "../src/business.js";

const D = (s: string) => Temporal.PlainDate.from(s);
const Z = (s: string) => Temporal.ZonedDateTime.from(`${s}[America/New_York]`);

test("easterHoliday: Easter, Good Friday, Easter Monday (2026)", () => {
  assert.equal(easterHoliday()(2026)!.toString(), "2026-04-05"); // Easter Sunday
  assert.equal(easterHoliday(-2)(2026)!.toString(), "2026-04-03"); // Good Friday
  assert.equal(easterHoliday(1)(2026)!.toString(), "2026-04-06"); // Easter Monday
});

test("usFederalHolidays: standard set with weekend observance", () => {
  const h = usFederalHolidays();
  assert.equal(h.has(D("2026-11-26")), true); // Thanksgiving
  assert.equal(h.has(D("2026-01-19")), true); // MLK
  assert.equal(h.has(D("2026-07-03")), true); // July 4 is a Saturday → observed Friday
  assert.equal(h.has(D("2026-07-04")), false); // actual day not the observed one
  assert.equal(h.inYear(2026).length, 11);
});

test("nthBusinessDay: payroll-style month positions", () => {
  const cal = new BusinessCalendar({ holidays: usFederalHolidays() });
  assert.equal(cal.nthBusinessDay(2026, 1, 3)!.toString(), "2026-01-06"); // Jan 1 holiday, then Jan 2, 5, 6
  assert.equal(cal.nthBusinessDay(2026, 1, -1)!.toString(), "2026-01-30"); // last business day
});

test("WorkingHours: overnight (cross-midnight) windows", () => {
  const wh = new WorkingHours({ windows: [["22:00", "06:00"]] });
  assert.equal(wh.isOpen(Z("2026-01-05T23:00")), true);
  assert.equal(wh.isOpen(Z("2026-01-06T02:00")), true); // window started the prior evening
  assert.equal(wh.isOpen(Z("2026-01-06T12:00")), false);
  assert.equal(businessDuration(Z("2026-01-05T23:00"), Z("2026-01-06T02:00"), wh).hours, 3);
});

test("meetingSlots: mutual availability across participants", () => {
  const hours = new WorkingHours({ windows: [["09:00", "17:00"]] });
  const within = new Interval(Z("2026-01-05T00:00"), Z("2026-01-06T00:00")); // a Monday
  const a = { hours, busy: IntervalSet.from([new Interval(Z("2026-01-05T10:00"), Z("2026-01-05T12:00"))]) };
  const b = { hours, busy: IntervalSet.from([new Interval(Z("2026-01-05T14:00"), Z("2026-01-05T15:00"))]) };

  const slots = meetingSlots({ participants: [a, b], within, duration: { minutes: 90 } });
  assert.deepEqual(
    slots.map((s) => `${s.start.toPlainTime().toString().slice(0, 5)}-${s.end.toPlainTime().toString().slice(0, 5)}`),
    ["12:00-14:00", "15:00-17:00"], // 09:00-10:00 (1h) too short for 90m
  );
});

test("meetingSlots: enriched output ranks trivially across time zones", () => {
  const hours = new WorkingHours({ windows: [["09:00", "17:00"]] }); // no calendar → every day
  const within = new Interval(Z("2026-01-05T00:00"), Z("2026-01-06T00:00")); // Monday, NY frame
  const ny = { hours, timeZone: "America/New_York" };
  const la = { hours, timeZone: "America/Los_Angeles" };

  const slots = meetingSlots({ participants: [ny, la], within, duration: { hours: 1 } });
  // NY 9–17 ∩ LA 9–17 (= NY 12–20) → common NY 12:00–17:00
  assert.equal(slots.length, 1);
  assert.equal(slots[0]!.start.toPlainTime().toString(), "12:00:00"); // NY frame
  // local starts per participant make ranking trivial
  assert.deepEqual(slots[0]!.localStarts.map((t) => t.toString().slice(0, 5)), ["12:00", "09:00"]);
  assert.equal(slots[0]!.earliestLocalHour, 9); // LA
  assert.equal(slots[0]!.latestLocalHour, 12); // NY
  // e.g. rank by "not too late for anyone": sort ascending by latestLocalHour
  const ranked = [...slots].sort((x, y) => x.latestLocalHour - y.latestLocalHour);
  assert.equal(ranked[0]!.latestLocalHour, 12);
});

test("WorkingHours: explicit DST policy", () => {
  const tz = "America/New_York";
  // spring forward 2026-03-08: 02:00-03:00 does not exist
  const gap = (dst?: "compatible" | "earlier" | "later" | "reject") =>
    new WorkingHours({ windows: [["02:30", "04:00"]], dst });
  const day = (d: string) => [Temporal.ZonedDateTime.from(`${d}T00:00[${tz}]`), Temporal.ZonedDateTime.from(`${d}T23:59[${tz}]`)] as const;
  const [gs, ge] = day("2026-03-08");
  const hours = (wh: WorkingHours, s: Temporal.ZonedDateTime, e: Temporal.ZonedDateTime) =>
    wh.intervalsBetween(s, e).totalDuration().total("minutes");
  assert.equal(hours(gap(), gs, ge), 30); // default = compatible: 03:30-04:00
  assert.equal(hours(gap("compatible"), gs, ge), 30);
  assert.equal(hours(gap("later"), gs, ge), 30);
  assert.equal(hours(gap("earlier"), gs, ge), 90); // 02:30 slides back to 01:30 EST; 01:30-04:00 wall = 90 elapsed min
  assert.throws(() => gap("reject").intervalsBetween(gs, ge), RangeError);
  // fall back 2026-11-01: 01:00-02:00 happens twice
  const over = (dst?: "compatible" | "earlier" | "later" | "reject") =>
    new WorkingHours({ windows: [["01:30", "03:00"]], dst });
  const [os, oe] = day("2026-11-01");
  assert.equal(hours(over(), os, oe), 150); // default: first 01:30 (EDT) -> 03:00 EST
  assert.equal(hours(over("earlier"), os, oe), 150);
  assert.equal(hours(over("later"), os, oe), 90); // second 01:30 (EST) -> 03:00 EST
  assert.throws(() => over("reject").intervalsBetween(os, oe), RangeError);
});

// Dates copied from https://www.gov.uk/bank-holidays.json (england-and-wales), read 2026-12-23.
const UK_ENGLAND_WALES: Record<number, string[]> = {
  2024: ["2024-01-01", "2024-03-29", "2024-04-01", "2024-05-06", "2024-05-27", "2024-08-26", "2024-12-25", "2024-12-26"],
  2025: ["2025-01-01", "2025-04-18", "2025-04-21", "2025-05-05", "2025-05-26", "2025-08-25", "2025-12-25", "2025-12-26"],
  // Boxing Day (Saturday) is observed on Monday 28
  2026: ["2026-01-01", "2026-04-03", "2026-04-06", "2026-05-04", "2026-05-25", "2026-08-31", "2026-12-25", "2026-12-28"],
  // Christmas Day (Saturday) and Boxing Day (Sunday) are observed on Monday 27 and Tuesday 28
  2027: ["2027-01-01", "2027-03-26", "2027-03-29", "2027-05-03", "2027-05-31", "2027-08-30", "2027-12-27", "2027-12-28"],
  // New Year's Day (Saturday) is observed on Monday 3 January
  2028: ["2028-01-03", "2028-04-14", "2028-04-17", "2028-05-01", "2028-05-29", "2028-08-28", "2028-12-25", "2028-12-26"],
};

test("ukBankHolidays: England and Wales matches gov.uk for 2024-2028", () => {
  const h = ukBankHolidays();
  for (const [year, dates] of Object.entries(UK_ENGLAND_WALES)) {
    assert.deepEqual(h.inYear(Number(year)).map(String), dates, `year ${year}`);
  }
  assert.deepEqual(ukBankHolidays("england-wales").inYear(2026).map(String), UK_ENGLAND_WALES[2026]);
});

test("ukBankHolidays: substitute days are holidays, the weekend days they replace are not", () => {
  const h = ukBankHolidays();
  // Christmas on a Saturday (2027): two distinct substitute days, not one shared Monday
  assert.equal(h.has(D("2027-12-25")), false);
  assert.equal(h.has(D("2027-12-26")), false);
  assert.equal(h.has(D("2027-12-27")), true);
  assert.equal(h.has(D("2027-12-28")), true);
  // Christmas on a Sunday (2022): Boxing Day stays on Monday 26, Christmas moves to Tuesday 27
  assert.equal(h.has(D("2022-12-26")), true);
  assert.equal(h.has(D("2022-12-27")), true);
  // New Year's Day 2028 falls on a Saturday: the last working day of 2027 is Friday 31 December
  assert.equal(h.has(D("2028-01-01")), false);
  assert.equal(h.has(D("2028-01-03")), true);
  const cal = new BusinessCalendar({ holidays: h });
  assert.equal(cal.addBusinessDays(D("2027-12-24"), 1).toString(), "2027-12-29");
  assert.equal(cal.addBusinessDays(D("2027-12-31"), 1).toString(), "2028-01-04");
});

// Same source and date as above (scotland). The one date left out is the one-off
// World Cup bank holiday of 15 June 2026: the sets are rule-only.
const UK_SCOTLAND: Record<number, string[]> = {
  2024: ["2024-01-01", "2024-01-02", "2024-03-29", "2024-05-06", "2024-05-27", "2024-08-05", "2024-12-02", "2024-12-25", "2024-12-26"],
  2025: ["2025-01-01", "2025-01-02", "2025-04-18", "2025-05-05", "2025-05-26", "2025-08-04", "2025-12-01", "2025-12-25", "2025-12-26"],
  2026: ["2026-01-01", "2026-01-02", "2026-04-03", "2026-05-04", "2026-05-25", "2026-08-03", "2026-11-30", "2026-12-25", "2026-12-28"],
  // 2 January (Saturday) is observed on Monday 4
  2027: ["2027-01-01", "2027-01-04", "2027-03-26", "2027-05-03", "2027-05-31", "2027-08-02", "2027-11-30", "2027-12-27", "2027-12-28"],
  // 1 and 2 January (Saturday, Sunday) are observed on Monday 3 and Tuesday 4
  2028: ["2028-01-03", "2028-01-04", "2028-04-14", "2028-05-01", "2028-05-29", "2028-08-07", "2028-11-30", "2028-12-25", "2028-12-26"],
};

// Same source and date as above (northern-ireland).
const UK_NORTHERN_IRELAND: Record<number, string[]> = {
  2024: ["2024-01-01", "2024-03-18", "2024-03-29", "2024-04-01", "2024-05-06", "2024-05-27", "2024-07-12", "2024-08-26", "2024-12-25", "2024-12-26"],
  2025: ["2025-01-01", "2025-03-17", "2025-04-18", "2025-04-21", "2025-05-05", "2025-05-26", "2025-07-14", "2025-08-25", "2025-12-25", "2025-12-26"],
  2026: ["2026-01-01", "2026-03-17", "2026-04-03", "2026-04-06", "2026-05-04", "2026-05-25", "2026-07-13", "2026-08-31", "2026-12-25", "2026-12-28"],
  2027: ["2027-01-01", "2027-03-17", "2027-03-26", "2027-03-29", "2027-05-03", "2027-05-31", "2027-07-12", "2027-08-30", "2027-12-27", "2027-12-28"],
  2028: ["2028-01-03", "2028-03-17", "2028-04-14", "2028-04-17", "2028-05-01", "2028-05-29", "2028-07-12", "2028-08-28", "2028-12-25", "2028-12-26"],
};

test("ukBankHolidays: Scotland and Northern Ireland match gov.uk for 2024-2028", () => {
  for (const [region, table] of [["scotland", UK_SCOTLAND], ["northern-ireland", UK_NORTHERN_IRELAND]] as const) {
    const h = ukBankHolidays(region);
    for (const [year, dates] of Object.entries(table)) {
      assert.deepEqual(h.inYear(Number(year)).map(String), dates, `${region} ${year}`);
    }
  }
});

test("ukBankHolidays: Scotland's 1 and 2 January, with 1 January on a Sunday (gov.uk 2023)", () => {
  assert.deepEqual(ukBankHolidays("scotland").inYear(2023).map(String).slice(0, 2), ["2023-01-02", "2023-01-03"]);
});

test("ukBankHolidays: a one-off day is added with a HolidayRule (the README's example)", () => {
  const scotland = ukBankHolidays("scotland");
  assert.equal(scotland.has(D("2026-06-15")), false); // rule-only: the gap is documented
  const worldCup: HolidayRule = (year) => (year === 2026 ? D("2026-06-15") : null);
  const holidays = Holidays.of(
    ...Array.from({ length: 12 }, (_, i): HolidayRule => (year) => scotland.inYear(year)[i] ?? null),
    worldCup,
  );
  assert.deepEqual(holidays.inYear(2026).map(String), [...UK_SCOTLAND[2026]!, "2026-06-15"].sort());
  assert.deepEqual(holidays.inYear(2027).map(String), UK_SCOTLAND[2027]);
});

test("ukBankHolidays: a region that is not supported throws RangeError", () => {
  assert.throws(() => ukBankHolidays("wales" as never), RangeError);
});

// The 10 holidays are those of
// https://www.canada.ca/en/services/jobs/workplace/federal-labour-standards/vacations-holidays.html
// 2026 and 2027 are the closure dates for federal holidays published by Payments Canada,
// https://www.payments.ca/system-closure-schedule; the unmoved 2026 dates also match
// https://www.canada.ca/en/revenue-agency/services/tax/public-holidays.html (all read 2026-12-23).
const CANADA_PUBLISHED: Record<number, string[]> = {
  // Boxing Day (Saturday) is observed on Monday 28
  2026: ["2026-01-01", "2026-04-03", "2026-05-18", "2026-07-01", "2026-09-07", "2026-09-30", "2026-10-12", "2026-11-11", "2026-12-25", "2026-12-28"],
  // Christmas Day (Saturday) and Boxing Day (Sunday) are observed on Monday 27 and Tuesday 28
  2027: ["2027-01-01", "2027-03-26", "2027-05-24", "2027-07-01", "2027-09-06", "2027-09-30", "2027-10-11", "2027-11-11", "2027-12-27", "2027-12-28"],
};

// Worked out from the published rules (for Victoria Day, Thanksgiving and weekends:
// https://www.canada.ca/en/library-archives/services/public/visit/holiday-closures.html),
// not copied from a list of dates: the pages above no longer show 2024 and 2025, and do
// not show 2028 yet.
const CANADA_BY_RULE: Record<number, string[]> = {
  2024: ["2024-01-01", "2024-03-29", "2024-05-20", "2024-07-01", "2024-09-02", "2024-09-30", "2024-10-14", "2024-11-11", "2024-12-25", "2024-12-26"],
  2025: ["2025-01-01", "2025-04-18", "2025-05-19", "2025-07-01", "2025-09-01", "2025-09-30", "2025-10-13", "2025-11-11", "2025-12-25", "2025-12-26"],
  // 1 January, 1 July, 30 September and 11 November are all Saturdays
  2028: ["2028-01-03", "2028-04-14", "2028-05-22", "2028-07-03", "2028-09-04", "2028-10-02", "2028-10-09", "2028-11-13", "2028-12-25", "2028-12-26"],
};

test("canadaFederalHolidays: matches the published dates for 2026 and 2027, and the rules for 2024-2028", () => {
  const h = canadaFederalHolidays();
  for (const [year, dates] of Object.entries({ ...CANADA_PUBLISHED, ...CANADA_BY_RULE })) {
    assert.deepEqual(h.inYear(Number(year)).map(String), dates, `year ${year}`);
  }
});

test("canadaFederalHolidays: Victoria Day is the Monday before 25 May, whichever Monday that is", () => {
  const h = canadaFederalHolidays();
  for (let year = 1990; year < 2100; year++) {
    const may = h.inYear(year).filter((d) => d.month === 5);
    assert.equal(may.length, 1);
    assert.equal(may[0]!.dayOfWeek, 1);
    assert.ok(may[0]!.day >= 18 && may[0]!.day <= 24, String(may[0]));
  }
  assert.equal(h.has(D("2026-05-25")), false); // 25 May itself is a Monday: a week earlier
  assert.equal(h.has(D("2027-05-24")), true); // the fourth Monday
});

test("canadaFederalHolidays: always 10 distinct working days, the substitute after the weekend", () => {
  const h = canadaFederalHolidays();
  for (let year = 1990; year < 2100; year++) {
    const dates = h.inYear(year);
    assert.equal(dates.length, 10, `year ${year}`);
    assert.ok(dates.every((d) => d.year === year && d.dayOfWeek <= 5), `year ${year}`);
  }
  // Christmas on a Sunday (2022): Boxing Day stays on Monday 26, Christmas moves to Tuesday 27
  assert.equal(h.has(D("2022-12-25")), false);
  assert.equal(h.has(D("2022-12-26")), true);
  assert.equal(h.has(D("2022-12-27")), true);
  const cal = new BusinessCalendar({ holidays: h });
  assert.equal(cal.addBusinessDays(D("2027-12-24"), 1).toString(), "2027-12-29");
  assert.equal(cal.isBusinessDay(D("2026-04-06")), true); // Easter Monday is not in the set
});

// --- meetingSlots: step and scorers (#19) ---

const nineToFive = new WorkingHours({ windows: [["09:00", "17:00"]] });
const monday = new Interval(Z("2026-01-05T00:00"), Z("2026-01-06T00:00"));
const busy = (from: string, to: string) =>
  IntervalSet.from([new Interval(Z(`2026-01-05T${from}`), Z(`2026-01-05T${to}`))]);
const starts = (slots: MeetingSlot[]) => slots.map((s) => s.start.toPlainTime().toString().slice(0, 5));

test("meetingSlots: output without step and scorers is unchanged", () => {
  const opts = {
    participants: [
      { hours: nineToFive, busy: busy("10:00", "12:00") },
      { hours: nineToFive, timeZone: "America/Chicago", busy: busy("14:00", "15:00") },
    ],
    within: monday,
    duration: { minutes: 30 },
  };
  const expected = [
    ["12:00:00", "14:00:00", ["12:00:00", "11:00:00"], 11, 12],
    ["15:00:00", "17:00:00", ["15:00:00", "14:00:00"], 14, 15],
  ];
  const flat = (slots: MeetingSlot[]) =>
    slots.map((s) => [
      s.start.toPlainTime().toString(),
      s.end.toPlainTime().toString(),
      s.localStarts.map(String),
      s.earliestLocalHour,
      s.latestLocalHour,
    ]);
  const slots = meetingSlots(opts);
  assert.deepEqual(flat(slots), expected);
  // No new key appears on the slot either.
  assert.deepEqual(Object.keys(slots[0]!), [
    "interval", "start", "end", "localStarts", "earliestLocalHour", "latestLocalHour",
  ]);
  assert.deepEqual(flat(meetingSlots({ ...opts, limit: 1 })), expected.slice(0, 1));
  assert.deepEqual(flat(meetingSlots({ ...opts, scorers: [] })), expected);
});

test("meetingSlots: step cuts each window into candidates of exactly the duration", () => {
  const slots = meetingSlots({
    participants: [{ hours: nineToFive, busy: busy("10:15", "15:30") }],
    within: monday,
    duration: { minutes: 45 },
    step: { minutes: 15 },
  });
  // 09:00-10:15 and 15:30-17:00; the last start is the one that still ends inside.
  assert.deepEqual(starts(slots), ["09:00", "09:15", "09:30", "15:30", "15:45", "16:00", "16:15"]);
  for (const s of slots) assert.equal(s.interval.toDuration().total("minutes"), 45);
  assert.equal(slots[0]!.window!.end.toPlainTime().toString(), "10:15:00");
  assert.equal(slots[3]!.window!.start.toPlainTime().toString(), "15:30:00");
  assert.deepEqual(slots[1]!.localStarts.map(String), ["09:15:00"]);

  const first = meetingSlots({
    participants: [{ hours: nineToFive }], within: monday, duration: { hours: 1 }, step: { hours: 1 }, limit: 3,
  });
  assert.deepEqual(starts(first), ["09:00", "10:00", "11:00"]);
});

test("meetingSlots: step follows elapsed time across a DST change", () => {
  const slots = meetingSlots({
    participants: [{ hours: new WorkingHours({ windows: [["01:00", "05:00"]] }) }],
    within: new Interval(Z("2026-03-08T00:00"), Z("2026-03-09T00:00")),
    duration: { hours: 1 },
    step: { hours: 1 },
  });
  assert.deepEqual(starts(slots), ["01:00", "03:00", "04:00"]); // 02:00 does not exist
});

test("meetingSlots: a step that is not positive throws", () => {
  const opts = { participants: [{ hours: nineToFive }], within: monday, duration: { hours: 1 } };
  assert.throws(() => meetingSlots({ ...opts, step: { hours: 0 } }), RangeError);
  assert.throws(() => meetingSlots({ ...opts, step: { hours: -1 } }), RangeError);
});

test("meetingSlots: custom scorers rank by descending weighted sum, ties chronological, limit last", () => {
  const opts = { participants: [{ hours: nineToFive }], within: monday, duration: { hours: 1 }, step: { hours: 1 } };
  const near = (hour: number) => (s: MeetingSlot) => -Math.abs(s.start.hour - hour);
  const at14 = meetingSlots({ ...opts, scorers: [{ score: near(14) }] });
  assert.deepEqual(starts(at14), ["14:00", "13:00", "15:00", "12:00", "16:00", "11:00", "10:00", "09:00"]);
  // limit takes the best, not the earliest
  assert.deepEqual(starts(meetingSlots({ ...opts, limit: 2, scorers: [{ score: near(14) }] })), ["14:00", "13:00"]);
  // the heavier scorer wins; weight defaults to 1
  const both = (weight?: number) =>
    starts(meetingSlots({ ...opts, limit: 1, scorers: [{ score: near(14) }, { score: near(10), weight }] }));
  assert.deepEqual(both(3), ["10:00"]);
  assert.deepEqual(both(0.5), ["14:00"]);
  assert.deepEqual(both(), both(1));
  assert.deepEqual(starts(meetingSlots({ ...opts, scorers: [{ score: () => 1 }] })), starts(meetingSlots(opts)));
  assert.throws(() => meetingSlots({ ...opts, scorers: [{ score: () => NaN }] }), RangeError);
});

test("meetingSlots: scorers without step rank the free windows", () => {
  const slots = meetingSlots({
    participants: [{ hours: nineToFive, busy: busy("10:00", "12:00") }],
    within: monday,
    duration: { minutes: 30 },
    scorers: [{ score: (s) => s.start.hour }],
  });
  assert.deepEqual(starts(slots), ["12:00", "09:00"]);
  assert.equal(slots[0]!.window, undefined);
  assert.equal(minimizeFragmentation(slots[0]!), 1);
});

const localSlot = (...times: string[]) =>
  ({ localStarts: times.map((t) => Temporal.PlainTime.from(t)) }) as MeetingSlot;

test("preferMornings: earlier local starts score higher, nights score 0", () => {
  assert.equal(preferMornings(localSlot("05:00")), 1);
  assert.equal(preferMornings(localSlot("14:30")), 0.5);
  assert.equal(preferMornings(localSlot("04:59")), 0);
  assert.equal(preferMornings(localSlot("05:00", "14:30")), 0.75); // mean over participants
  // A 22:00-06:00 shift: the best start is 05:00, not the chronologically first
  const slots = meetingSlots({
    participants: [{ hours: new WorkingHours({ windows: [["22:00", "06:00"]] }) }],
    within: new Interval(Z("2026-01-05T12:00"), Z("2026-01-06T12:00")),
    duration: { hours: 1 },
    step: { hours: 1 },
    scorers: [{ score: preferMornings }],
    limit: 1,
  });
  assert.deepEqual(starts(slots), ["05:00"]);
});

test("timezoneFairness: scores the participant furthest from midday", () => {
  assert.equal(timezoneFairness(localSlot("12:00", "12:00")), 1);
  assert.equal(timezoneFairness(localSlot("12:00", "00:00")), 0);
  assert.equal(timezoneFairness(localSlot("09:00", "12:00")), 0.75);
  assert.equal(timezoneFairness(localSlot("09:00", "12:00")), timezoneFairness(localSlot("12:00", "15:00")));
  // New York and Los Angeles share 12:00-17:00 New York time; 13:30 is 1.5 h off for both
  const slots = meetingSlots({
    participants: [
      { hours: nineToFive, timeZone: "America/New_York" },
      { hours: nineToFive, timeZone: "America/Los_Angeles" },
    ],
    within: monday,
    duration: { minutes: 30 },
    step: { minutes: 30 },
    scorers: [{ score: timezoneFairness }],
    limit: 1,
  });
  assert.deepEqual(slots[0]!.localStarts.map(String), ["13:30:00", "10:30:00"]);
});

test("minimizeFragmentation: prefers the edges of a free window over its middle", () => {
  const slots = meetingSlots({
    participants: [{ hours: nineToFive, busy: busy("12:00", "17:00") }],
    within: monday,
    duration: { hours: 1 },
    step: { minutes: 30 },
    scorers: [{ score: minimizeFragmentation }],
  });
  assert.deepEqual(slots.map(minimizeFragmentation), [1, 1, 0.5, 0.5, 0]);
  assert.deepEqual(starts(slots), ["09:00", "11:00", "09:30", "10:30", "10:00"]);
  // A slot that fills its window leaves nothing to fragment.
  const [full] = meetingSlots({
    participants: [{ hours: nineToFive }], within: monday, duration: { hours: 8 }, step: { hours: 1 },
  });
  assert.equal(minimizeFragmentation(full!), 1);
});
