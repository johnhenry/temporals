import { test } from "node:test";
import assert from "node:assert/strict";
import "temporal-polyfill/global";
import { Temporal } from "temporal-polyfill";
import { humanizeDuration, formatRelative, fromNow, parseDuration } from "../src/humanize.js";

const Dur = (d: object) => Temporal.Duration.from(d);
const D = (s: string) => Temporal.PlainDate.from(s);
const DT = (s: string) => Temporal.PlainDateTime.from(s);

test("humanizeDuration: long, short, and max forms", () => {
  assert.equal(humanizeDuration(Dur({ hours: 2, minutes: 3 })), "2 hours, 3 minutes");
  assert.equal(humanizeDuration(Dur({ days: 1 })), "1 day");
  assert.equal(humanizeDuration(Dur({ hours: 2, minutes: 3 }), { short: true }), "2h 3m");
  assert.equal(
    humanizeDuration(Dur({ hours: 2, minutes: 3, seconds: 4 }), { max: 2 }),
    "2 hours, 3 minutes",
  );
  assert.equal(humanizeDuration(Dur({ seconds: 0 })), "0 seconds");
});

test("parseDuration: shorthand to Temporal.Duration", () => {
  const d = parseDuration("1h30m");
  assert.equal(d.hours, 1);
  assert.equal(d.minutes, 30);
  assert.equal(parseDuration("2d").days, 2);
  assert.equal(parseDuration("1h 30m 15s").seconds, 15);
  assert.throws(() => parseDuration("nonsense"), /could not parse/);
});

test("formatRelative: future and past", () => {
  assert.equal(formatRelative(D("2026-01-01"), D("2026-01-06")), "in 5 days");
  assert.equal(formatRelative(D("2026-01-06"), D("2026-01-01")), "5 days ago");
  assert.equal(formatRelative(DT("2026-01-01T10:00"), DT("2026-01-01T12:00")), "in 2 hours");
});

test("fromNow returns a string", () => {
  assert.equal(typeof fromNow(D("2030-01-01")), "string");
});

test("humanizeDuration: locale option localizes when Intl.DurationFormat exists, else falls back", () => {
  const out = humanizeDuration(Dur({ hours: 2, minutes: 3 }), { locale: "fr" });
  const hasDF = typeof (Intl as unknown as { DurationFormat?: unknown }).DurationFormat === "function";
  if (hasDF) {
    assert.ok(out.length > 0); // localized (e.g. "2 heures, 3 minutes")
  } else {
    assert.equal(out, "2 hours, 3 minutes"); // graceful English fallback
  }
});

const Z = (s: string) => Temporal.ZonedDateTime.from(s);

test("formatRelative: 'tomorrow' only for the next calendar day", () => {
  const now = Z("2026-03-10T10:00:00-07:00[America/Los_Angeles]");
  assert.equal(formatRelative(now, now.add({ hours: 47 })), "in 2 days");
  assert.equal(formatRelative(now, now.add({ hours: 24 })), "tomorrow");
  assert.equal(formatRelative(now, now.add({ hours: 47 }), { numeric: "always" }), "in 2 days");
  // 47 h spanning two dates, from late evening
  const late = Z("2026-03-10T23:00:00-07:00[America/Los_Angeles]");
  assert.equal(formatRelative(late, late.add({ hours: 47 })), "in 2 days");
  assert.equal(formatRelative(late.add({ hours: 47 }), late), "2 days ago");
  assert.equal(formatRelative(now.add({ hours: 24 }), now), "yesterday");
  assert.equal(formatRelative(now.add({ hours: 47 }), now), "2 days ago");
});

test("formatRelative: calendar days are counted in the target time zone", () => {
  // 2026-11-01 is the 25-hour fall-back day in Los Angeles.
  const a = Z("2026-10-31T12:00:00-07:00[America/Los_Angeles]");
  assert.equal(formatRelative(a, Z("2026-11-01T12:00:00-08:00[America/Los_Angeles]")), "tomorrow");
  // Same instant gap, wall dates two apart in the target zone
  const from = Z("2026-06-01T20:00:00-07:00[America/Los_Angeles]");
  const to = from.add({ hours: 30 }); // 2026-06-03T02:00 local
  assert.equal(formatRelative(from, to), "in 2 days");
});

test("formatRelative: PlainDateTime uses calendar days too", () => {
  assert.equal(formatRelative(DT("2026-01-01T10:00"), DT("2026-01-03T09:00")), "in 2 days");
  assert.equal(formatRelative(DT("2026-01-01T10:00"), DT("2026-01-02T10:00")), "tomorrow");
  assert.equal(formatRelative(DT("2026-01-01T23:00"), DT("2026-01-02T01:00")), "in 2 hours");
});

test("humanizeDuration: sub-second precision is opt-in", () => {
  const d = Dur({ seconds: 1, milliseconds: 500 });
  // default is unchanged: sub-second units are ignored
  assert.equal(humanizeDuration(d), "1 second");
  assert.equal(humanizeDuration(Dur({ milliseconds: 500 })), "0 seconds");
  assert.equal(humanizeDuration(d, { precision: "millisecond" }), "1 second, 500 milliseconds");
  assert.equal(humanizeDuration(d, { precision: "millisecond", short: true }), "1s 500ms");
  assert.equal(humanizeDuration(Dur({ milliseconds: 1 }), { precision: "millisecond" }), "1 millisecond");
  assert.equal(
    humanizeDuration(Dur({ milliseconds: 2, microseconds: 3, nanoseconds: 4 }), { precision: "nanosecond" }),
    "2 milliseconds, 3 microseconds, 4 nanoseconds",
  );
  assert.equal(
    humanizeDuration(Dur({ milliseconds: 2, microseconds: 3, nanoseconds: 4 }), { precision: "microsecond", short: true }),
    "2ms 3µs",
  );
  assert.equal(humanizeDuration(Dur({ milliseconds: 2, microseconds: 3 }), { precision: "nanosecond", max: 1 }), "2 milliseconds");
  assert.equal(humanizeDuration(Dur({ nanoseconds: 0 }), { precision: "nanosecond" }), "0 seconds");
  assert.equal(humanizeDuration(Dur({ nanoseconds: 0 }), { precision: "millisecond", short: true }), "0s");
});

test("humanizeDuration: a zero duration with a locale does not throw", () => {
  assert.equal(humanizeDuration(Dur({ seconds: 0 }), { locale: "en" }), humanizeDuration(Dur({ seconds: 0 })));
  assert.equal(humanizeDuration(Dur({ seconds: 0 }), { locale: "en", short: true }), "0s");
  // Sub-second only, at the default precision, also renders as zero.
  assert.equal(humanizeDuration(Dur({ milliseconds: 500 }), { locale: "en" }), "0 seconds");
  assert.equal(typeof humanizeDuration(Dur({ seconds: 0 }), { locale: "fr" }), "string");
});

test("parseDuration: rejects input it cannot read in full", () => {
  assert.throws(() => parseDuration("1h30"), /could not parse/);
  assert.throws(() => parseDuration("90 sec, banana"), /could not parse/);
  assert.throws(() => parseDuration("1h banana 30m"), /could not parse/);
  assert.throws(() => parseDuration("5 bananas"), /unknown duration unit/);
  assert.throws(() => parseDuration(""), /could not parse/);
  assert.throws(
    () => parseDuration("1.5h"),
    (err: unknown) => err instanceof RangeError && /whole number/.test((err as Error).message),
  );
});

test("parseDuration: unit words and separators", () => {
  assert.equal(parseDuration("90 seconds").seconds, 90);
  assert.equal(parseDuration("2 hours, 3 minutes").toString(), "PT2H3M");
  assert.equal(parseDuration("1 hour and 30 min").toString(), "PT1H30M");
  assert.equal(parseDuration("10 milliseconds").milliseconds, 10);
  assert.equal(parseDuration("3 months 2 weeks 1 day").toString(), "P3M2W1D");
  assert.equal(parseDuration("1H 30M").toString(), "PT1H30M");
  assert.equal(parseDuration("-5m").minutes, -5);
  assert.equal(parseDuration("1.0h").hours, 1);
});

test("humanizeDuration: a locale without Intl.DurationFormat renders in English", () => {
  const d = Dur({ hours: 2, minutes: 1 });
  const had = Object.getOwnPropertyDescriptor(Intl, "DurationFormat");
  if (had) assert.notEqual(humanizeDuration(d, { locale: "fr" }), "2 hours, 1 minute");
  Object.defineProperty(Intl, "DurationFormat", { value: undefined, configurable: true, writable: true });
  try {
    for (const locale of ["fr", "ja", ["de", "en"]]) {
      assert.equal(humanizeDuration(d, { locale }), "2 hours, 1 minute");
      assert.equal(humanizeDuration(d, { locale, short: true }), "2h 1m");
      assert.equal(humanizeDuration(d, { locale, max: 1 }), "2 hours");
      assert.equal(humanizeDuration(Dur({ seconds: 0 }), { locale }), "0 seconds");
    }
  } finally {
    if (had) Object.defineProperty(Intl, "DurationFormat", had);
    else delete (Intl as { DurationFormat?: unknown }).DurationFormat;
  }
});
