import { test } from "node:test";
import assert from "node:assert/strict";
import "temporal-polyfill/global";
import { Temporal } from "temporal-polyfill";
import { readFileSync } from "node:fs";
import { Schedule, configureTemporal, ruleFromString, type ScheduleJSON } from "../src/index.js";
import { cronSchedule, scheduleFromJSON } from "../src/cron-entry.js";

configureTemporal(Temporal);

const TZ = "America/New_York";
const Z = (s: string) => Temporal.ZonedDateTime.from(`${s}[${TZ}]`);
const D = (s: string) => Temporal.PlainDate.from(s);

test("cronSchedule: next / nextN are strictly after `from`", () => {
  const s = cronSchedule("0 9 * * *", { timeZone: TZ });
  assert.equal(s.next(Z("2026-01-01T09:00"))!.toPlainDateTime().toString(), "2026-01-02T09:00:00");
  assert.deepEqual(
    s.nextN(Z("2026-01-01T00:00"), 2).map((z) => z.toPlainDate().toString()),
    ["2026-01-01", "2026-01-02"],
  );
});

test("Schedule.rule: unifies RRULE under the same interface", () => {
  const s = Schedule.rule({
    start: D("2026-01-01"),
    freq: "monthly",
    byWeekday: [{ weekday: "TU", nth: 2 }],
  });
  assert.deepEqual(
    s.nextN(D("2026-01-15"), 2).map(String),
    ["2026-02-10", "2026-03-10"],
  );
  assert.equal(s.next(D("2026-01-01"))!.toString(), "2026-01-13");
});

test("Schedule.range: unifies a stepped range", () => {
  const s = Schedule.range({ start: D("2026-01-01"), step: { days: 7 } });
  assert.deepEqual(
    s.between(D("2026-01-01"), D("2026-01-29")).map(String),
    ["2026-01-01", "2026-01-08", "2026-01-15", "2026-01-22"],
  );
});

test("Schedule.between: half-open by default, inclusive on request", () => {
  const s = Schedule.rule({ start: D("2026-01-01"), freq: "daily" });
  assert.equal(s.between(D("2026-01-01"), D("2026-01-04")).length, 3);
  assert.equal(s.between(D("2026-01-01"), D("2026-01-04"), { inclusiveEnd: true }).length, 4);
});

test("Schedule.of: custom occurrences function", () => {
  const s = Schedule.of<Temporal.PlainDate>((from) =>
    Schedule.range({ start: D("2026-01-01"), step: { days: 1 } }).occurrences(from),
  );
  assert.equal(s.nextN(D("2026-06-01"), 1)[0]!.toString(), "2026-06-02");
});

// --- toJSON / fromJSON (#20) ---

/** Through real JSON text, as a stored schedule would go. */
const viaText = (s: { toJSON(): ScheduleJSON }): ScheduleJSON => JSON.parse(JSON.stringify(s));

test("Schedule JSON: a rule round-trips, with exclude and include", () => {
  const rule = {
    ...ruleFromString("FREQ=MONTHLY;BYDAY=2TU,-1FR;COUNT=8;WKST=SU", D("2026-01-01")),
    exclude: [D("2026-02-10")],
    include: [D("2026-02-14")],
    until: D("2027-01-01"),
  };
  const s = Schedule.rule(rule);
  const json = viaText(s);
  assert.deepEqual(json, {
    version: 1,
    type: "rule",
    rule: {
      freq: "monthly",
      count: 8,
      byWeekday: [{ weekday: "TU", nth: 2 }, { weekday: "FR", nth: -1 }],
      weekStart: "SU",
      start: { kind: "PlainDate", value: "2026-01-01" },
      until: { kind: "PlainDate", value: "2027-01-01" },
      include: [{ kind: "PlainDate", value: "2026-02-14" }],
      exclude: [{ kind: "PlainDate", value: "2026-02-10" }],
    },
  });
  const back = Schedule.fromJSON<Temporal.PlainDate>(json);
  const from = D("2026-01-15");
  const expected = s.nextN(from, 20).map(String);
  assert.ok(expected.includes("2026-02-14") && !expected.includes("2026-02-10"));
  assert.deepEqual(back.nextN(from, 20).map(String), expected);
  assert.deepEqual(viaText(back), json);
});

test("Schedule JSON: a zoned rule keeps its DST policy and the repeated hour's offset", () => {
  const s = Schedule.rule({
    start: Temporal.ZonedDateTime.from("2026-11-01T01:30:00-05:00[America/New_York]"), // the second 01:30
    freq: "daily",
    dstGap: "skip",
    dstOverlap: "second",
  });
  const back = Schedule.fromJSON<Temporal.ZonedDateTime>(viaText(s));
  const from = Z("2026-10-31T00:00");
  assert.equal(back.nextN(from, 1)[0]!.toString(), "2026-11-01T01:30:00-05:00[America/New_York]");
  assert.deepEqual(back.nextN(from, 200).map(String), s.nextN(from, 200).map(String));
});

test("Schedule JSON: a stored offset the zone no longer uses keeps the wall time", () => {
  const json = viaText(Schedule.rule({ start: Z("2026-01-05T09:00"), freq: "daily" })) as { rule: { start: { value: string } } };
  json.rule.start.value = json.rule.start.value.replace("-05:00", "-06:00");
  const back = Schedule.fromJSON<Temporal.ZonedDateTime>(json as unknown as ScheduleJSON);
  assert.equal(back.next(Z("2026-01-05T00:00"))!.toString(), "2026-01-05T09:00:00-05:00[America/New_York]");
});

test("Schedule JSON: ranges round-trip for every point type", () => {
  const cases = [
    { start: D("2026-01-31"), step: { months: 1 }, count: 5 },
    { start: Temporal.PlainDateTime.from("2026-01-01T09:00"), step: { hours: 36 }, end: Temporal.PlainDateTime.from("2026-01-10T09:00"), inclusive: true },
    { start: Z("2026-03-07T02:30"), step: Temporal.Duration.from({ days: 1 }), count: 4, overflow: "reject" as const },
    { start: Temporal.PlainYearMonth.from("2026-01"), step: { months: 5 }, count: 4 },
    { start: Temporal.PlainTime.from("09:00"), step: { minutes: 90 }, count: 4 },
    { start: Temporal.Instant.from("2026-01-01T00:00Z"), step: { milliseconds: 1500 }, count: 4 },
  ];
  for (const c of cases) {
    const options = c as unknown as Parameters<typeof Schedule.range<Temporal.PlainDate>>[0];
    const s = Schedule.range(options);
    const json = viaText(s);
    const back = Schedule.fromJSON<Temporal.PlainDate>(json);
    const list = (x: typeof s) => x.occurrences(options.start).toArray().map(String);
    assert.ok(list(s).length >= 4);
    assert.deepEqual(list(back), list(s));
    assert.deepEqual(viaText(back), json);
  }
  assert.deepEqual(viaText(Schedule.range({ start: D("2026-01-01"), step: { days: 7 } })), {
    version: 1,
    type: "range",
    options: { start: { kind: "PlainDate", value: "2026-01-01" }, step: { kind: "Duration", value: "P7D" } },
  });
});

test("Schedule JSON: a zoned cron round-trips across both DST changes", () => {
  for (const policy of [{}, { dstGap: "skip", dstOverlap: "second" }] as const) {
    const s = cronSchedule("30 1,2 * * *", { timeZone: TZ, ...policy });
    const json = viaText(s);
    assert.deepEqual(json, { version: 1, type: "cron", expression: "30 1,2 * * *", options: { timeZone: TZ, ...policy } });
    const back = scheduleFromJSON(json);
    for (const from of [Z("2026-03-07T00:00"), Z("2026-10-31T00:00")]) {
      assert.deepEqual(back.nextN(from, 6).map(String), s.nextN(from, 6).map(String));
    }
  }
  const secs = cronSchedule("*/20 * * * * *", { timeZone: "UTC", seconds: true });
  const from = Temporal.ZonedDateTime.from("2026-01-01T00:00[UTC]");
  assert.deepEqual(scheduleFromJSON(viaText(secs)).nextN(from, 4).map(String), secs.nextN(from, 4).map(String));
});

test("scheduleFromJSON: also rebuilds rules and ranges", () => {
  const from = D("2026-01-01");
  for (const s of [Schedule.rule({ start: from, freq: "weekly" }), Schedule.range({ start: from, step: { days: 3 } })]) {
    assert.deepEqual(scheduleFromJSON<Temporal.PlainDate>(viaText(s)).nextN(from, 3).map(String), s.nextN(from, 3).map(String));
  }
});

test("Schedule.fromJSON: cron throws a RangeError naming the subpath", () => {
  const json = viaText(cronSchedule("@daily", { timeZone: TZ }));
  assert.throws(() => Schedule.fromJSON(json), (e: unknown) => e instanceof RangeError && /@johnhenry\/temporals\/cron/.test(e.message));
});

test("Schedule.toJSON: a custom schedule throws a TypeError", () => {
  const s = Schedule.of<Temporal.PlainDate>((from) => Schedule.range({ start: from, step: { days: 1 } }).occurrences(from));
  assert.throws(() => s.toJSON(), (e: unknown) => e instanceof TypeError && /Schedule\.of/.test(e.message));
});

test("Schedule JSON: an unbounded count is left out (JSON has no Infinity)", () => {
  const json = viaText(Schedule.rule({ start: D("2026-01-01"), freq: "daily", count: Infinity }));
  assert.equal("count" in (json as { rule: object }).rule, false);
  assert.equal(Schedule.fromJSON<Temporal.PlainDate>(json).nextN(D("2026-01-01"), 3).length, 3);
});

test("fromJSON: input it does not understand throws instead of being guessed at", () => {
  const start = { kind: "PlainDate", value: "2026-01-01" };
  const bad: [unknown, RegExp][] = [
    [null, /must be an object/],
    ['{"version":1}', /JSON\.parse/],
    [{ version: 2, type: "rule", rule: { start, freq: "daily" } }, /version 2/],
    [{ type: "rule", rule: { start, freq: "daily" } }, /version undefined/],
    [{ version: 1, type: "lunar" }, /type "lunar"/],
    [{ version: 1, type: "rule" }, /"rule" must be an object/],
    [{ version: 1, type: "rule", rule: { start, freq: "daily", byMoon: [1] } }, /unknown field "byMoon"/],
    [{ version: 1, type: "rule", rule: { start: "2026-01-01", freq: "daily" } }, /"start" must be/],
    [{ version: 1, type: "rule", rule: { start: { kind: "PlainMonthDay", value: "01-01" }, freq: "daily" } }, /"start" must be/],
    [{ version: 1, type: "rule", rule: { start, freq: "daily", exclude: start } }, /"exclude" must be an array/],
    [{ version: 1, type: "range", options: { start, step: start } }, /"step" must be/],
  ];
  for (const [json, message] of bad) {
    assert.throws(() => Schedule.fromJSON(json as ScheduleJSON), message);
    assert.throws(() => scheduleFromJSON(json as ScheduleJSON), message);
  }
  assert.throws(() => scheduleFromJSON({ version: 1, type: "cron", expression: "@daily", options: {} } as never), /timeZone/);
  assert.throws(() => scheduleFromJSON({ version: 1, type: "cron", expression: "@daily", options: { timeZone: TZ, x: 1 } } as never), /unknown field "x"/);
});

test("the core's schedule modules do not import the cron parser", () => {
  for (const f of ["index", "schedule", "schedule-json"]) {
    const src = readFileSync(new URL(`../src/${f}.ts`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /from "\.\/cron/);
  }
});
