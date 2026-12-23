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
  WorkingHours,
  businessDuration,
  meetingSlots,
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

test("ukBankHolidays: a region that is not supported throws RangeError", () => {
  assert.throws(() => ukBankHolidays("scotland" as never), RangeError);
});
