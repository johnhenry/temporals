import { test } from "node:test";
import assert from "node:assert/strict";
import "temporal-polyfill/global";
import { Temporal } from "temporal-polyfill";
import { Temporal as Full } from "temporal-polyfill/full"; // the default build has no data for most calendars
import { toICS, fromICS, icsToSeq } from "../src/ics.js";
import { ruleFromString, formatRule } from "../src/recur.js";

const D = (s: string) => Temporal.PlainDate.from(s);
const Z = (s: string) => Temporal.ZonedDateTime.from(`${s}[America/New_York]`);

test("toICS: serialises an all-day recurring event with EXDATE/RDATE", () => {
  const ics = toICS([
    {
      uid: "x@temporals",
      summary: "Standup",
      start: D("2026-01-01"),
      rrule: "FREQ=WEEKLY;COUNT=4",
      exdate: [D("2026-01-08")],
      rdate: [D("2026-01-03")],
    },
  ]);
  assert.match(ics, /BEGIN:VCALENDAR/);
  assert.match(ics, /DTSTART;VALUE=DATE:20260101/);
  assert.match(ics, /RRULE:FREQ=WEEKLY;COUNT=4/);
  assert.match(ics, /EXDATE;VALUE=DATE:20260108/);
  assert.match(ics, /RDATE;VALUE=DATE:20260103/);
});

test("fromICS: parses events back to Temporal values", () => {
  const ics = toICS([
    { start: D("2026-01-01"), rrule: "FREQ=WEEKLY;COUNT=4", exdate: [D("2026-01-08")], rdate: [D("2026-01-03")] },
  ]);
  const [e] = fromICS(ics);
  assert.equal(e!.start.toString(), "2026-01-01");
  assert.equal(e!.rrule, "FREQ=WEEKLY;COUNT=4");
  assert.deepEqual(e!.exdate!.map(String), ["2026-01-08"]);
  assert.deepEqual(e!.rdate!.map(String), ["2026-01-03"]);
});

test("icsToSeq: an event with RRULE UNTIL but no DTSTART line throws a clear error", () => {
  // Regression: a malformed (but realistic) ICS feed can omit DTSTART on a
  // VEVENT; `fromICS` then leaves `event.start` as `undefined`. Piping that
  // into `icsToSeq` -> `ruleFromString` used to throw a raw, context-free
  // TypeError from deep inside UNTIL parsing instead of a clear error.
  const ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "BEGIN:VEVENT",
    "RRULE:FREQ=WEEKLY;UNTIL=20260601T130000Z",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const [e] = fromICS(ics);
  assert.equal(e!.start, undefined);
  assert.throws(
    () => icsToSeq(e!),
    (err: unknown) => err instanceof RangeError && /UNTIL.*no DTSTART/.test((err as Error).message),
  );
});

test("icsToSeq: RRULE + EXDATE + RDATE expand correctly", () => {
  const [e] = fromICS(
    toICS([
      { start: D("2026-01-01"), rrule: "FREQ=WEEKLY;COUNT=4", exdate: [D("2026-01-08")], rdate: [D("2026-01-03")] },
    ]),
  );
  assert.deepEqual(
    icsToSeq(e!).toArray().map(String),
    ["2026-01-01", "2026-01-03", "2026-01-15", "2026-01-22"],
  );
});

test("ICS round-trips a zoned event (TZID)", () => {
  const ics = toICS([{ start: Z("2026-03-01T09:00"), rrule: "FREQ=DAILY;COUNT=2" }]);
  assert.match(ics, /DTSTART;TZID=America\/New_York:20260301T090000/);
  const [e] = fromICS(ics);
  assert.equal(e!.start.toString(), "2026-03-01T09:00:00-05:00[America/New_York]");
  assert.deepEqual(
    icsToSeq(e!).toArray().map((z) => (z as Temporal.ZonedDateTime).toPlainDate().toString()),
    ["2026-03-01", "2026-03-02"],
  );
});

test("toICS: UNTIL on a zoned rule is emitted in RFC 5545 UTC form", () => {
  // Regression for https://github.com/johnhenry/temporals/issues/5.
  const start = Z("2026-01-01T09:00");
  const until = Z("2026-06-01T09:00");
  const ics = toICS([{ start, rrule: { start, freq: "weekly", until } }]);
  assert.match(ics, /RRULE:FREQ=WEEKLY;UNTIL=\d{8}T\d{6}Z/);
  assert.doesNotMatch(ics, /UNTIL=[^\r\n]*\[/); // no [Time_Zone_ID] annotation on UNTIL
});

test("ICS round-trips a real external-tool-shaped UNTIL (bare UTC, no TZID brackets)", () => {
  // Simulates a .ics file produced by Google Calendar/Outlook/Apple Calendar:
  // DTSTART carries TZID, and RRULE's UNTIL is a bare UTC date-time.
  const externalIcs = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//temporals//EN",
    "CALSCALE:GREGORIAN",
    "BEGIN:VEVENT",
    "UID:x@example",
    "DTSTART;TZID=America/New_York:20260101T090000",
    "RRULE:FREQ=WEEKLY;UNTIL=20260601T130000Z",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");

  const [e] = fromICS(externalIcs);
  const rule = ruleFromString(e!.rrule as string, e!.start);
  const until = rule.until as unknown as Temporal.ZonedDateTime;
  assert.equal(until.toInstant().toString(), "2026-06-01T13:00:00Z");

  // DTSTART is a Thursday, so the last occurrence at/before the June 1
  // (Monday) UNTIL is the preceding Thursday, May 28.
  const out = icsToSeq({ ...e!, rrule: rule })
    .toArray()
    .map((z) => (z as Temporal.ZonedDateTime).toPlainDate().toString());
  assert.equal(out[0], "2026-01-01");
  assert.equal(out[out.length - 1], "2026-05-28");

  // Re-serialising stays RFC 5545 conformant and round-trips to the same text.
  assert.equal(formatRule(rule), "FREQ=WEEKLY;UNTIL=20260601T130000Z");
});

test("fromICS: collects every EXDATE / RDATE line, not only the last", () => {
  const ics = [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "DTSTART;VALUE=DATE:20260101",
    "RRULE:FREQ=DAILY;COUNT=3",
    "EXDATE;VALUE=DATE:20260102",
    "EXDATE;VALUE=DATE:20260103",
    "RDATE;VALUE=DATE:20260110",
    "RDATE;VALUE=DATE:20260111,20260112",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const [e] = fromICS(ics);
  assert.deepEqual(e!.exdate!.map(String), ["2026-01-02", "2026-01-03"]);
  assert.deepEqual(e!.rdate!.map(String), ["2026-01-10", "2026-01-11", "2026-01-12"]);
  const days = icsToSeq(e!).toArray().map(String);
  assert.ok(!days.includes("2026-01-02"));
  assert.ok(!days.includes("2026-01-03"));
});

test("fromICS: a nested VALARM does not overwrite the event's own properties", () => {
  const ics = [
    "BEGIN:VCALENDAR",
    "BEGIN:VEVENT",
    "UID:real",
    "SUMMARY:Meeting",
    "DTSTART;VALUE=DATE:20260101",
    "BEGIN:VALARM",
    "UID:alarm",
    "SUMMARY:Alarm mail",
    "DTSTART;VALUE=DATE:20200101",
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const events = fromICS(ics);
  assert.equal(events.length, 1);
  assert.equal(events[0]!.uid, "real");
  assert.equal(events[0]!.summary, "Meeting");
  assert.equal(events[0]!.start.toString(), "2026-01-01");
});

test("toICS / fromICS: TEXT values are escaped and unescaped", () => {
  const summary = "a, b; c\\d\nRRULE:FREQ=DAILY";
  const ics = toICS([{ uid: "u;1,2", summary, start: D("2026-01-01") }]);
  const lines = ics.split("\r\n");
  assert.ok(lines.includes("SUMMARY:a\\, b\\; c\\\\d\\nRRULE:FREQ=DAILY"));
  assert.ok(lines.includes("UID:u\\;1\\,2"));
  // The text stays inside its own property: no line of its own for the rule.
  assert.equal(lines.filter((l) => l.startsWith("RRULE")).length, 0);
  const [e] = fromICS(ics);
  assert.equal(e!.summary, summary);
  assert.equal(e!.uid, "u;1,2");
  assert.equal(e!.rrule, undefined);
});

test("fromICS: unescapes TEXT written by other producers", () => {
  const ics = ["BEGIN:VEVENT", "SUMMARY:Lunch\\, then\\Nwalk", "DTSTART;VALUE=DATE:20260101", "END:VEVENT"].join("\r\n");
  assert.equal(fromICS(ics)[0]!.summary, "Lunch, then\nwalk");
});

test("toICS: an RRULE string with a line break is rejected", () => {
  assert.throws(
    () => toICS([{ start: D("2026-01-01"), rrule: "FREQ=DAILY\r\nSUMMARY:x" }]),
    (err: unknown) => err instanceof RangeError && /line break/.test((err as Error).message),
  );
});

test("toICS: folds content lines longer than 75 octets and fromICS unfolds them", () => {
  const summary = `${"é".repeat(60)} ${"x".repeat(100)}`;
  const exdate = Array.from({ length: 20 }, (_, i) => D("2026-02-01").add({ days: i }));
  const ics = toICS([{ uid: "fold", summary, start: D("2026-01-01"), rrule: "FREQ=DAILY;COUNT=60", exdate }]);
  for (const line of ics.split("\r\n")) {
    assert.ok(Buffer.byteLength(line, "utf8") <= 75, `line too long: ${line}`);
  }
  const [e] = fromICS(ics);
  assert.equal(e!.summary, summary);
  assert.deepEqual(e!.exdate!.map(String), exdate.map(String));
});

test("toICS: every VEVENT carries a UID and a DTSTAMP", () => {
  const ics = toICS([{ start: D("2026-01-01") }, { start: D("2026-01-02") }, { uid: "mine", start: D("2026-01-03") }]);
  const lines = ics.split("\r\n");
  const uids = lines.filter((l) => l.startsWith("UID:"));
  assert.equal(uids.length, 3);
  assert.equal(new Set(uids).size, 3);
  assert.equal(uids[2], "UID:mine");
  const stamps = lines.filter((l) => l.startsWith("DTSTAMP:"));
  assert.equal(stamps.length, 3);
  for (const s of stamps) assert.match(s, /^DTSTAMP:\d{8}T\d{6}Z$/);
});

test("toICS: UNTIL on an all-day or floating rule is in the RFC 5545 basic form (#17)", () => {
  const start = D("2026-01-01");
  const allDay = toICS([{ start, rrule: { start, freq: "daily", until: D("2026-01-06") } }]);
  assert.match(allDay, /RRULE:FREQ=DAILY;UNTIL=20260106\r\n/);
  assert.equal(icsToSeq(fromICS(allDay)[0]!).toArray().length, 6);
  const at = Temporal.PlainDateTime.from("2026-01-01T09:00");
  const floating = toICS([{ start: at, rrule: { start: at, freq: "daily", until: at.add({ days: 2 }) } }]);
  assert.match(floating, /RRULE:FREQ=DAILY;UNTIL=20260103T090000\r\n/);
  assert.equal(icsToSeq(fromICS(floating)[0]!).toArray().length, 3);
});

test("toICS: a list that mixes kinds or zones gets one line per VALUE / TZID", () => {
  const la = Temporal.ZonedDateTime.from("2026-01-03T09:00[America/Los_Angeles]");
  const exdate = [Z("2026-01-02T09:00"), la, D("2026-01-04"), Z("2026-01-05T09:00")];
  const ics = toICS([{ start: Z("2026-01-01T09:00"), rrule: "FREQ=DAILY;COUNT=9", exdate }]);
  assert.deepEqual(ics.split("\r\n").filter((l) => l.startsWith("EXDATE")), [
    "EXDATE;TZID=America/New_York:20260102T090000,20260105T090000",
    "EXDATE;TZID=America/Los_Angeles:20260103T090000",
    "EXDATE;VALUE=DATE:20260104",
  ]);
  assert.deepEqual(
    fromICS(ics)[0]!.exdate!.map(String).sort(),
    exdate.map(String).sort(),
  );
});

test("fromICS / toICS: a quoted TZID, and an offset zone that needs the quotes", () => {
  const ics = ["BEGIN:VEVENT", 'DTSTART;TZID="America/New_York":20260101T090000', "END:VEVENT"].join("\r\n");
  assert.equal(fromICS(ics)[0]!.start.toString(), "2026-01-01T09:00:00-05:00[America/New_York]");
  const start = Temporal.ZonedDateTime.from("2026-01-01T09:00+05:30[+05:30]");
  assert.equal(fromICS(toICS([{ start }]))[0]!.start.toString(), start.toString());
});

const file = (...lines: string[]) => ["BEGIN:VCALENDAR", ...lines, "END:VCALENDAR"].join("\r\n");
const daily = ["DTSTART;TZID=America/New_York:20260105T090000", "RRULE:FREQ=DAILY;COUNT=3"];
const days = (seq: { toArray(): { toString(): string }[] }) => seq.toArray().map((d) => d.toString().slice(0, 10));

test("icsToSeq: an EXDATE in UTC or another time zone drops the occurrence at that moment (#51)", () => {
  for (const exdate of [
    "EXDATE:20260106T140000Z",
    "EXDATE;TZID=Europe/Paris:20260106T150000",
    "EXDATE;TZID=America/New_York:20260106T090000",
    "EXDATE:20260104T140000Z,20260106T140000Z", // the first is no occurrence
  ]) {
    const [event] = fromICS(file("BEGIN:VEVENT", ...daily, exdate, "END:VEVENT"));
    assert.deepEqual(days(icsToSeq(event!)), ["2026-01-05", "2026-01-07", "2026-01-08"], exdate);
  }
  // The same wall time elsewhere, or a moment that is no occurrence, drops nothing.
  for (const exdate of ["EXDATE;TZID=Europe/Paris:20260106T090000", "EXDATE:20260106T140001Z"]) {
    const [event] = fromICS(file("BEGIN:VEVENT", ...daily, exdate, "END:VEVENT"));
    assert.deepEqual(days(icsToSeq(event!)), ["2026-01-05", "2026-01-06", "2026-01-07"], exdate);
  }
});

test("fromICS: a component that is never closed ends with its event (#51)", () => {
  const event = (day: string, ...inner: string[]) => ["BEGIN:VEVENT", `UID:${day}`, `DTSTART;VALUE=DATE:202601${day}`, ...inner, "END:VEVENT"];
  const uids = (...lines: string[]) => fromICS(file(...lines)).map((e) => `${e.uid} ${e.start}`);
  const all = ["01 2026-01-01", "02 2026-01-02", "03 2026-01-03"];
  assert.deepEqual(uids(...event("01", "BEGIN:VALARM", "ACTION:AUDIO"), ...event("02"), ...event("03")), all);
  assert.deepEqual(uids(...event("01"), ...event("02", "BEGIN:VALARM", "BEGIN:VALARM", "END:VALARM"), ...event("03")), all);
  assert.deepEqual(uids(...event("01", "END:VALARM"), ...event("02"), ...event("03")), all);
  // An event without an end is left out, with or without an open alarm in it, and takes no other along.
  for (const inner of [[], ["BEGIN:VALARM"]]) {
    assert.deepEqual(uids(...event("01"), ...event("02", ...inner).slice(0, -1), ...event("03")), [all[0], all[2]]);
  }
  assert.deepEqual(uids(...event("01"), ...event("02").slice(0, -1)), [all[0]]);
});

test("toICS: dates in another calendar are written in the ISO calendar (#50)", () => {
  const start = Full.PlainDate.from("2026-01-01");
  const at = Full.PlainDateTime.from("2026-01-01T09:30");
  for (const calendar of ["hebrew", "buddhist", "islamic-civil", "gregory"]) {
    const event = { uid: "x", start: start.withCalendar(calendar), end: start.add({ days: 1 }).withCalendar(calendar) };
    const text = toICS([event]);
    assert.match(text, /DTSTART;VALUE=DATE:20260101\r\n/);
    assert.match(text, /DTEND;VALUE=DATE:20260102\r\n/);
    assert.match(toICS([{ start: at.withCalendar(calendar) }]), /DTSTART:20260101T093000\r\n/);
    assert.match(toICS([{ start: Full.ZonedDateTime.from("2026-01-01T09:30[America/New_York]").withCalendar(calendar) }]), /DTSTART;TZID=America\/New_York:20260101T093000\r\n/);
    assert.match(
      toICS([{ ...event, rrule: "FREQ=WEEKLY;COUNT=3", exdate: [start.add({ days: 7 }).withCalendar(calendar)] }]),
      /RRULE:FREQ=WEEKLY;COUNT=3\r\nEXDATE;VALUE=DATE:20260108\r\n/,
    );
  }
  // A rule by month says the same in a file only when the calendar has the same months.
  const monthly = (calendar: string) => ({ start: start.withCalendar(calendar), rrule: "FREQ=MONTHLY;COUNT=3" });
  for (const calendar of ["gregory", "buddhist"]) {
    const event = monthly(calendar);
    const [back] = fromICS(toICS([event]));
    assert.deepEqual(days(icsToSeq(back!)), days(icsToSeq(event)), calendar);
  }
  assert.throws(() => toICS([monthly("hebrew")]), { name: "RangeError", message: /"hebrew" calendar.*Gregorian months/ });
  const hebrew = start.withCalendar("hebrew");
  assert.throws(() => toICS([{ start: hebrew, rrule: { start: hebrew, freq: "daily", byMonth: [4] } }]), RangeError);
});

test("icsToSeq: an RDATE in UTC is an occurrence, and no moment comes twice (#52)", () => {
  const zoned = (...lines: string[]) => icsToSeq(fromICS(file("BEGIN:VEVENT", ...daily, ...lines, "END:VEVENT"))[0]!).toArray().map(String);
  const at = (day: string, time: string) => `2026-01-${day}T${time}:00-05:00[America/New_York]`;
  assert.deepEqual(zoned("RDATE:20260106T200000Z"), [at("05", "09:00"), at("06", "09:00"), at("06", "15:00")]);
  const plain = [at("05", "09:00"), at("06", "09:00"), at("07", "09:00")];
  for (const rdate of ["RDATE:20260106T140000Z", "RDATE;TZID=Europe/Paris:20260106T150000", "RDATE;TZID=America/New_York:20260106T090000"]) {
    assert.deepEqual(zoned(rdate), plain, rdate);
  }
  assert.deepEqual(zoned("RDATE:20260106T200000Z", "RDATE;TZID=Europe/Paris:20260106T210000", "EXDATE;TZID=Asia/Tokyo:20260107T050000"), plain);
  assert.deepEqual(zoned("RDATE:20260101T140000Z"), plain, "before the start");
  // in another zone and at a moment of its own, it keeps its zone
  assert.equal(zoned("RDATE;TZID=Europe/Paris:20260106T210000")[2], "2026-01-06T21:00:00+01:00[Europe/Paris]");
});

test("toICS: EXDATE and RDATE in the second of two repeated hours keep their moment (#54)", () => {
  const start = Temporal.ZonedDateTime.from("2026-10-30T01:30[America/New_York]");
  const first = start.with({ day: 1, month: 11 });
  const second = first.add({ hours: 1 });
  assert.equal(second.hour, first.hour);
  const rrule = "FREQ=DAILY;COUNT=4";
  const extra = toICS([{ uid: "a", start, rrule, rdate: [first, second] }]);
  assert.match(extra, /RDATE;TZID=America\/New_York:20261101T013000\r\nRDATE:20261101T063000Z/);
  assert.deepEqual(icsToSeq(fromICS(extra)[0]!).toArray().map(String), [start, start.add({ days: 1 }), first, second].map(String));
  const dropped = toICS([{ uid: "a", start, rrule, exdate: [second] }]);
  assert.match(dropped, /EXDATE:20261101T063000Z/);
  assert.equal(icsToSeq(fromICS(dropped)[0]!).toArray().map(String)[2], String(first));
});

test("icsToSeq: an RDATE in UTC for a start without a time zone says what is wrong (#54)", () => {
  for (const [dtstart, start] of [["DTSTART;VALUE=DATE:20260301", "2026-03-01"], ["DTSTART:20260301T090000", "2026-03-01T09:00:00"]]) {
    const [event] = fromICS(file("BEGIN:VEVENT", dtstart!, "RRULE:FREQ=DAILY;COUNT=3", "RDATE:20260306T200000Z", "END:VEVENT"));
    assert.throws(() => icsToSeq(event!), { name: "RangeError", message: new RegExp(`RDATE\\) in UTC needs a start with a time zone; the start is ${start},`) });
  }
});
