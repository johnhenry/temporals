import { test } from "node:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import "temporal-polyfill/global";
import { Temporal } from "temporal-polyfill";
import { Temporal as TemporalFull } from "temporal-polyfill/full";
import {
  formatRecurrenceSet,
  formatRule,
  parseRecurrenceSet,
  recur,
  ruleFromString,
  type RecurRule,
} from "../src/index.js";

const D = (s: string) => Temporal.PlainDate.from(s);
const DT = (s: string) => Temporal.PlainDateTime.from(s);
const NY = (s: string) => Temporal.ZonedDateTime.from(`${s}[America/New_York]`);
const text = (...lines: string[]) => lines.join("\r\n");
const strs = (rule: RecurRule) => recur(rule).toArray().map(String);
const throws = (fn: () => unknown, ...parts: string[]) =>
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof RangeError, `not a RangeError: ${err}`);
    for (const p of parts) assert.ok(err.message.includes(p), `"${err.message}" does not contain "${p}"`);
    return true;
  });

// --- formatRule: UNTIL in the RFC 5545 basic form (#17) ----------------------

test("formatRule: UNTIL is written in the RFC 5545 basic form for every kind", () => {
  const until = (rule: RecurRule) => formatRule(rule).replace(/^FREQ=DAILY;UNTIL=/, "");
  assert.equal(until({ start: D("2026-01-01"), freq: "daily", until: D("2026-01-06") }), "20260106");
  assert.equal(
    until({ start: DT("2026-01-01T09:00"), freq: "daily", until: DT("2026-01-06T09:00") }),
    "20260106T090000",
  );
  assert.equal(
    until({
      start: Temporal.Instant.from("2026-01-01T11:00Z"),
      freq: "daily",
      until: Temporal.Instant.from("2026-01-03T11:00Z"),
    }),
    "20260103T110000Z",
  );
  assert.equal(until({ start: NY("2026-01-01T09:00"), freq: "daily", until: NY("2026-01-06T09:00") }), "20260106T140000Z");
  // Seconds are the finest unit RFC 5545 has.
  assert.equal(
    until({ start: DT("2026-01-01T09:00"), freq: "daily", until: DT("2026-01-06T09:00:01.5") }),
    "20260106T090001",
  );
});

test("formatRule: UNTIL is in the ISO calendar whatever the rule's calendar", () => {
  const start = TemporalFull.PlainDate.from("2026-01-01").withCalendar("hebrew");
  const rule = { start, freq: "daily" as const, until: start.add({ days: 5 }) };
  assert.equal(formatRule(rule), "FREQ=DAILY;UNTIL=20260106");
  assert.deepEqual(strs(ruleFromString(formatRule(rule), start)), strs(rule));
});

test("formatRule: a PlainTime UNTIL has no RFC 5545 form and is unchanged", () => {
  const T = (s: string) => Temporal.PlainTime.from(s);
  assert.equal(formatRule({ start: T("09:00"), freq: "hourly", until: T("12:00") }), "FREQ=HOURLY;UNTIL=12:00:00");
});

test("ruleFromString: reads UNTIL in both the basic and the extended form", () => {
  const cases: [Temporal.PlainDate | Temporal.PlainDateTime | Temporal.ZonedDateTime, string, string][] = [
    [D("2026-01-01"), "20260106", "2026-01-06"],
    [DT("2026-01-01T09:00"), "20260106T090000", "2026-01-06T09:00:00"],
    [NY("2026-01-01T09:00"), "20260106T140000Z", "2026-01-06T14:00:00Z"],
  ];
  for (const [start, basic, extended] of cases) {
    const a = ruleFromString(`FREQ=DAILY;UNTIL=${basic}`, start);
    const b = ruleFromString(`FREQ=DAILY;UNTIL=${extended}`, start);
    assert.equal(String(a.until), String(b.until));
    assert.equal(formatRule(b), `FREQ=DAILY;UNTIL=${basic}`);
    assert.equal(strs(a).length, 6);
  }
});

// --- parseRecurrenceSet / formatRecurrenceSet --------------------------------

test("round trip: all-day", () => {
  const x = text(
    "DTSTART;VALUE=DATE:20260101",
    "RRULE:FREQ=WEEKLY;UNTIL=20260122",
    "EXDATE;VALUE=DATE:20260108",
    "RDATE;VALUE=DATE:20260103,20260110",
  );
  const rule = parseRecurrenceSet(x);
  assert.deepEqual(rule.exclude!.map(String), ["2026-01-08"]);
  assert.deepEqual(rule.include!.map(String), ["2026-01-03", "2026-01-10"]);
  assert.deepEqual(strs(rule), ["2026-01-01", "2026-01-03", "2026-01-10", "2026-01-15", "2026-01-22"]);
  assert.equal(formatRecurrenceSet(rule), x);
});

test("round trip: floating", () => {
  const x = text(
    "DTSTART:20260101T090000",
    "RRULE:FREQ=DAILY;UNTIL=20260104T090000",
    "EXDATE:20260102T090000",
    "RDATE:20260103T120000",
  );
  const rule = parseRecurrenceSet(x);
  assert.deepEqual(strs(rule), [
    "2026-01-01T09:00:00",
    "2026-01-03T09:00:00",
    "2026-01-03T12:00:00",
    "2026-01-04T09:00:00",
  ]);
  assert.equal(formatRecurrenceSet(rule), x);
});

test("round trip: TZID, across a DST change", () => {
  const x = text(
    "DTSTART;TZID=America/New_York:20260306T090000",
    "RRULE:FREQ=DAILY;UNTIL=20260309T130000Z",
    "EXDATE;TZID=America/New_York:20260307T090000",
    "RDATE;TZID=America/New_York:20260308T120000",
  );
  const rule = parseRecurrenceSet(x);
  assert.deepEqual(strs(rule), [
    "2026-03-06T09:00:00-05:00[America/New_York]",
    "2026-03-08T09:00:00-04:00[America/New_York]",
    "2026-03-08T12:00:00-04:00[America/New_York]",
    "2026-03-09T09:00:00-04:00[America/New_York]",
  ]);
  assert.equal(formatRecurrenceSet(rule), x);
});

test("round trip: UTC gives a ZonedDateTime in UTC, which recur accepts", () => {
  const x = text(
    "DTSTART:20260101T090000Z",
    "RRULE:FREQ=DAILY;UNTIL=20260104T090000Z",
    "EXDATE:20260102T090000Z",
    "RDATE:20260103T120000Z",
  );
  const rule = parseRecurrenceSet(x);
  assert.deepEqual(strs(rule), [
    "2026-01-01T09:00:00+00:00[UTC]",
    "2026-01-03T09:00:00+00:00[UTC]",
    "2026-01-03T12:00:00+00:00[UTC]",
    "2026-01-04T09:00:00+00:00[UTC]",
  ]);
  assert.equal(formatRecurrenceSet(rule), x);
});

test("parse: a UTC or other-zone EXDATE / RDATE is moved to the start's zone, so it matches", () => {
  const rule = parseRecurrenceSet(
    text(
      "DTSTART;TZID=America/New_York:20260105T090000",
      "RRULE:FREQ=DAILY;COUNT=3",
      "EXDATE:20260106T140000Z",
      "EXDATE;TZID=America/Los_Angeles:20260107T060000",
      "RDATE:20260105T150000Z",
    ),
  );
  assert.deepEqual(strs(rule), [
    "2026-01-05T09:00:00-05:00[America/New_York]",
    "2026-01-05T10:00:00-05:00[America/New_York]",
    "2026-01-08T09:00:00-05:00[America/New_York]",
  ]);
  const again = formatRecurrenceSet(rule);
  assert.match(again, /EXDATE;TZID=America\/New_York:20260106T090000,20260107T090000/);
  assert.equal(formatRecurrenceSet(parseRecurrenceSet(again)), again);
});

test("parse: line order, case, LF, blank lines, explicit DATE-TIME, quoted TZID and folding", () => {
  const rule = parseRecurrenceSet(
    '\nexdate;value=date-time;tzid="America/New_York":20260106T0900\n 00\nRRULE:FREQ=DAILY;COUNT=2\n\ndtstart;TZID="America/New_York":20260105T090000\n',
  );
  assert.equal(
    formatRecurrenceSet(rule),
    text(
      "DTSTART;TZID=America/New_York:20260105T090000",
      "RRULE:FREQ=DAILY;COUNT=2",
      "EXDATE;TZID=America/New_York:20260106T090000",
    ),
  );
});

test("parse: a line it cannot use throws a RangeError naming the line", () => {
  const start = "DTSTART:20260101T090000";
  const rule = "RRULE:FREQ=DAILY;COUNT=2";
  const bad = (line: string, ...rest: string[]) => throws(() => parseRecurrenceSet(text(...rest, line)), line);
  bad("SUMMARY:Lunch", start, rule);
  bad("EXRULE:FREQ=DAILY", start, rule);
  bad("FREQ=DAILY", start, rule);
  bad("DTSTART:20260102T090000", start, rule);
  bad("RRULE:FREQ=WEEKLY", start, rule);
  bad("RRULE:FREQ=NEVER", start);
  bad("EXDATE:2026-01-02T09:00:00", start, rule);
  bad("EXDATE:", start, rule);
  bad("EXDATE:20261301T090000", start, rule);
  bad("RDATE;VALUE=PERIOD:20260101T090000/PT1H", start, rule);
  bad("DTSTART:20260101", rule);
  bad("DTSTART;TZID=Nowhere/Land:20260101T090000", rule);
  bad("DTSTART;TZID=America/New_York:20260101T090000Z", rule);
  // a value type that differs from DTSTART's
  bad("EXDATE;VALUE=DATE:20260102", start, rule);
  bad("RDATE:20260102T090000Z", start, rule);
  bad("EXDATE;TZID=America/New_York:20260102T090000", start, rule);
  bad("EXDATE:20260102T090000", "DTSTART:20260101T090000Z", rule);
});

test("parse: a missing DTSTART or RRULE throws", () => {
  throws(
    () => parseRecurrenceSet("RRULE:FREQ=DAILY;UNTIL=20260106T090000Z"),
    "no DTSTART",
    '"RRULE:FREQ=DAILY;UNTIL=20260106T090000Z"',
  );
  throws(() => parseRecurrenceSet("DTSTART;VALUE=DATE:20260101"), "no RRULE");
  throws(() => parseRecurrenceSet(""), "no RRULE");
});

test("parse: UNTIL must have the form that goes with DTSTART", () => {
  const starts = {
    date: "DTSTART;VALUE=DATE:20260101",
    floating: "DTSTART:20260101T090000",
    utc: "DTSTART:20260101T090000Z",
    zoned: "DTSTART;TZID=America/New_York:20260101T090000",
  };
  const ok = { date: "20260106", floating: "20260106T090000", utc: "20260106T140000Z", zoned: "20260106T140000Z" };
  for (const [kind, start] of Object.entries(starts)) {
    for (const [other, until] of Object.entries(ok)) {
      const rrule = `RRULE:FREQ=DAILY;UNTIL=${until}`;
      const parse = () => parseRecurrenceSet(text(start, rrule));
      if (until.length === ok[kind as keyof typeof ok].length) assert.equal(strs(parse()).length, 6, `${kind} ${other}`);
      else throws(parse, rrule, "UNTIL");
    }
  }
});

test("format: EXDATE and RDATE in the second of two repeated hours are written in UTC (#54)", () => {
  const second = Temporal.ZonedDateTime.from("2026-11-01T01:30-05:00[America/New_York]");
  const start = NY("2026-10-31T01:30");
  for (const name of ["exclude", "include"] as const) {
    const text = formatRecurrenceSet({ freq: "daily", count: 3, start, [name]: [second] });
    assert.match(text, /DATE:20261101T063000Z/);
    assert.deepEqual(parseRecurrenceSet(text)[name]!.map(String), [String(second)]);
  }
});

test("format: refuses what the text cannot carry exactly", () => {
  const daily = { freq: "daily" as const, count: 2 };
  const bad = (rule: RecurRule, ...parts: string[]) => throws(() => formatRecurrenceSet(rule), ...parts);
  bad({ ...daily, start: DT("2026-01-01T09:00:00.5") }, "DTSTART 2026-01-01T09:00:00.5");
  bad({ ...daily, start: TemporalFull.PlainDate.from("2026-01-01").withCalendar("hebrew") }, "DTSTART");
  bad({ ...daily, start: D("+012026-01-01") }, "DTSTART");
  // the second 01:30 on the fall-back day
  const second = Temporal.ZonedDateTime.from("2026-11-01T01:30-05:00[America/New_York]");
  bad({ ...daily, start: second }, "DTSTART 2026-11-01T01:30:00-05:00");
  bad({ ...daily, start: D("2026-01-01"), include: [DT("2026-01-01T09:00")] }, "RDATE 2026-01-01T09:00:00", "differs");
  bad({ freq: "daily", start: DT("2026-01-01T09:00"), until: D("2026-01-02") }, "UNTIL 2026-01-02");
});

test("format: an offset time zone is written as a quoted TZID and reads back", () => {
  const start = Temporal.ZonedDateTime.from("2026-01-01T09:00+05:30[+05:30]");
  const out = formatRecurrenceSet({ start, freq: "daily", count: 2 });
  assert.match(out, /^DTSTART;TZID="\+05:30":20260101T090000\r\n/);
  assert.ok(parseRecurrenceSet(out).start.toString() === start.toString());
});

test("format: long lists are folded at 75 octets and read back", () => {
  const start = D("2026-01-01");
  const exclude = Array.from({ length: 20 }, (_, i) => start.add({ days: i + 1 }));
  const out = formatRecurrenceSet({ start, freq: "daily", count: 3, exclude });
  for (const line of out.split("\r\n")) assert.ok(line.length <= 75, line);
  assert.deepEqual(parseRecurrenceSet(out).exclude!.map(String), exclude.map(String));
});

test("property: parse(format(rule)) gives the same occurrences and format is a fixed point", async () => {
  const kinds = {
    date: (n: number) => D("2026-01-01").add({ days: n }),
    floating: (n: number) => DT("2026-01-01T09:30").add({ days: n }),
    utc: (n: number) => Temporal.ZonedDateTime.from("2026-01-01T09:30[UTC]").add({ days: n }),
    zoned: (n: number) => NY("2026-01-01T09:30").add({ days: n }),
  };
  const days = fc.uniqueArray(fc.integer({ min: 0, max: 90 }), { minLength: 1, maxLength: 6 });
  await fc.assert(
    fc.property(
      fc.constantFrom(...(Object.keys(kinds) as (keyof typeof kinds)[])),
      fc.constantFrom("daily" as const, "weekly" as const, "monthly" as const),
      fc.integer({ min: 1, max: 4 }),
      fc.integer({ min: 0, max: 90 }),
      fc.option(days, { nil: undefined }),
      fc.option(days, { nil: undefined }),
      (kind, freq, interval, until, ex, inc) => {
        const at = kinds[kind] as (n: number) => RecurRule["start"];
        const rule: RecurRule = { start: at(0), freq, interval, until: at(until) };
        if (ex) rule.exclude = ex.map(at);
        if (inc) rule.include = inc.map(at);
        const out = formatRecurrenceSet(rule);
        const back = parseRecurrenceSet(out);
        assert.equal(formatRecurrenceSet(back), out);
        assert.deepEqual(strs(back), strs(rule));
      },
    ),
  );
});

// --- UNTIL bounds the rule, not the extra dates (#17) -------------------------

test("an RDATE after UNTIL is still an occurrence", () => {
  const rule = parseRecurrenceSet(
    text("DTSTART;VALUE=DATE:20260101", "RRULE:FREQ=DAILY;UNTIL=20260103", "RDATE;VALUE=DATE:20260110,20260102,20260108"),
  );
  assert.deepEqual(strs(rule), ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-08", "2026-01-10"]);
  // EXDATE still removes one, and a later rule date does not come back with it.
  assert.deepEqual(strs({ ...rule, exclude: [D("2026-01-08")] }), ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-10"]);
  // The same for sub-daily rules, which take another path through recur().
  assert.deepEqual(
    strs({ start: DT("2026-01-01T09:00"), freq: "hourly", until: DT("2026-01-01T10:00"), include: [DT("2026-01-01T15:00")] }),
    ["2026-01-01T09:00:00", "2026-01-01T10:00:00", "2026-01-01T15:00:00"],
  );
});

test("formatRecurrenceSet: an empty byWeekday reads back, and an UNTIL year outside 0-9999 throws", () => {
  const rule: RecurRule = { start: D("2026-01-01"), freq: "daily", count: 2, byWeekday: [] };
  assert.deepEqual(strs(parseRecurrenceSet(formatRecurrenceSet(rule))), strs(rule));
  throws(
    () => formatRecurrenceSet({ start: NY("2026-01-01T09:00"), freq: "yearly", until: NY("9999-12-31T23:59:59") }),
    "UNTIL",
    "0-9999",
  );
});
