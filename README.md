# temporals

> Previously published as `temporals` (last release 0.0.2, now deprecated).
> Renamed to `@johnhenry/temporals` and restarted at 0.0.0 on import into
> the @johnhenry family — a new address and era, not a maturity signal.

[![npm version](https://img.shields.io/npm/v/%40johnhenry%2Ftemporals.svg)](https://www.npmjs.com/package/@johnhenry/temporals)
[![CI](https://github.com/johnhenry/temporals/actions/workflows/ci.yml/badge.svg)](https://github.com/johnhenry/temporals/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/%40johnhenry%2Ftemporals.svg)](LICENSE)

Full documentation: [opensource.johnhenry.me/temporals](https://opensource.johnhenry.me/temporals/)

Lazy **sequences**, **ranges**, **intervals**, and **RRULE recurrence** built on
the TC39 [Temporal](https://tc39.es/proposal-temporal/docs/) API.

Temporal ships the *atoms* of date/time — immutable points, durations, and
calendar-aware arithmetic — but no *sequence* layer. `temporals` fills that
gap: feed in parameters, get back a lazy collection of Temporal objects, either
**points** (`PlainDate`, `ZonedDateTime`, …) or **intervals** (`{ start, end }`
spans).

```ts
import { range } from "@johnhenry/temporals";

// The next 10 weekdays, lazily.
range({ start: Temporal.Now.plainDateISO(), step: { days: 1 } })
  .filter((d) => d.dayOfWeek <= 5)
  .take(10)
  .toArray();
```

## Contents

- [Design](#design)
- [Install](#install)
- [Documentation](#documentation)
- [API](#api)
- [Supported point types](#supported-point-types)
- [mallory panes](#mallory-panes)
- [Benchmarks](#benchmarks)
- [Scope & limitations](#scope--limitations)
- [Family](#family)
- [License](#license)

## Design

- **Iterator-first.** Generators return a re-iterable `Seq` with the standard
  iterator-helper surface (`map`/`filter`/`take`/`drop`/`flatMap`/`toArray`/…),
  so composition is native. On runtimes with native iterator helpers (Node 22+,
  modern browsers) those work too; `Seq` provides them portably so behaviour is
  identical on older runtimes.
- **Thin builder.** `seq()` / `recurBuilder()` wrap the core generators for
  discoverability. They hold no logic — every terminal delegates to a generator.
- **Temporal is a peer.** The engines derive everything from the *values* you
  pass in (their constructor, static `compare`, instance `.add`), so nothing is
  bundled. Node 26 has `Temporal` built in. On a runtime without it (an older
  browser, for example), install [`temporal-polyfill`](https://www.npmjs.com/package/temporal-polyfill)
  and `import "temporal-polyfill/global"` once at your entry point.
- **Half-open by default.** Ranges and intervals are `[start, end)` unless you
  opt into inclusive bounds.
- **Calendar-correct.** Stepping in calendar units keeps DST and month lengths
  right; month steps are anchor-relative so they don't drift
  (`Jan 31 → Feb 28 → Mar 31`, not `→ Mar 28`).

## Install

```sh
npm install @johnhenry/temporals
# Only for a runtime without native Temporal (Node 26 has it built in):
npm install temporal-polyfill
```

## Documentation

- **Guided docs** — trap-first guides for the core and every subpath at
  **https://opensource.johnhenry.me/temporals/**.
- **API reference** — generated from JSDoc via TypeDoc; run `npm run docs` to
  build it locally into `docs/`.
- **Examples** — runnable, per-feature programs in [`examples/`](examples)
  (`range`, `recur`, `cron`, `intervals`, `business`, `humanize`, `backoff`,
  `ics`, plus a reference scheduler and the data for a DST animation).
  `npm run examples` runs the top-level ones.
- **This README** is the guided tour below.

## API

### `range(options): Seq<T>`

A stepped sequence of points from `start`.

| option      | meaning                                                        |
| ----------- | ------------------------------------------------------------- |
| `start`     | first point (always included)                                 |
| `step`      | increment (`Temporal.Duration` or `{ days: 1 }`); negative descends |
| `end?`      | bound; upper for positive steps, lower for negative           |
| `count?`    | max number of points                                          |
| `inclusive?`| include a point landing exactly on `end` (default `false`)    |
| `overflow?` | `"constrain"` (default) or `"reject"` for calendar arithmetic |

With neither `end` nor `count`, the sequence is infinite — bound it with
`.take(n)`.

### `chunks(options): Seq<Interval<T>>` — partition

Adjacent, non-overlapping intervals of width `by` covering `[start, end)`. The
final partial chunk is clamped to `end` (pass `partial: false` to drop it).

### `windows(options): Seq<Interval<T>>` — sliding

Overlapping windows of width `size`, advancing each start by `step`. Only
full-width windows by default (`partial: true` emits clamped trailing windows).

### `recur(rule): Seq<T>` — RRULE recurrence

A pragmatic subset of RFC 5545:

```ts
recur({
  start: Temporal.PlainDate.from("2026-01-01"),
  freq: "monthly",
  byWeekday: [{ weekday: "TU", nth: 2 }], // 2nd Tuesday
  count: 12,
}).toArray();
```

Supported: `freq` (yearly/monthly/weekly/daily/hourly/minutely/secondly),
`interval`, `count`, `until`, `byMonth`, `byWeekNo` (yearly), `byYearDay`,
`byMonthDay` (incl. negatives), `byWeekday` (incl. `nth`),
`byHour`/`byMinute`/`bySecond`, `bySetPos`, `weekStart`.

In a `yearly` rule, a numbered weekday counts within the year when `byMonth` is
absent (`{ weekday: "MO", nth: 20 }` is the 20th Monday of the year) and within
each listed month when `byMonth` is set, as in RFC 5545.

Sub-daily frequencies require a time-bearing start (`PlainDateTime`,
`ZonedDateTime`, or `PlainTime`) and treat `by*` rules as filters; `bySetPos` is
not combined with sub-daily frequencies.

Also supported:
- **`include`** (RFC 5545 RDATE) and **`exclude`** (EXDATE) — merge extra dates
  or drop occurrences (`count` counts what's actually returned, so `count: 0` gives none).
  With a `ZonedDateTime` start, `exclude` compares moments: the same moment in another
  time zone, or as an `Instant`, drops the occurrence too. An `include` date at the moment of
  another occurrence is not returned twice.
- **DST policy** for `ZonedDateTime` starts — `dstGap: "fire" | "skip"`,
  `dstOverlap: "first" | "second"` ([what each does](#dst-gaps-and-overlaps)).
- Month/year stepping is **calendar-aware** (correct across Hebrew leap years,
  Islamic, Persian, … — see Scope & limitations).
- Impossible rules **throw** rather than silently stopping, and so do parts a
  frequency cannot apply: `byMonthDay` with `weekly`, `byYearDay` with `weekly`
  or `monthly`, `byWeekNo` with anything but `yearly` or with a non-ISO calendar.
  `ruleFromString` rejects a `COUNT`, `INTERVAL` or `BY*` value that is not an integer.
- **`splitSeries(rule, at)`** → `{ before, after }` for "this and following"
  edits — divides `count`, partitions EXDATE/RDATE, so the two halves reproduce
  the original. Edit `after` to change this-and-following instances. `after` starts at
  `at`, or at an earlier date of the rule when `at` is an extra date (`include`) beside the
  pattern, was moved by a DST gap, or is in a leap month in which the rule cannot start; the
  dates before `at` are then in `after.exclude`. Editing such an `after` (another `byHour`, a
  smaller `interval`, a later `until`, a moved `start`) can bring back a date before `at`,
  which also uses up one of `count`: if `after.start` is before `at`, look at the first dates.

`recur.fromString(...)`, `ruleFromString(...)`, and `formatRule(rule)` provide
RRULE-string interop; the `@johnhenry/temporals/ics` subpath adds `.ics` import/export.
`formatRule` writes `until` in the RFC 5545 basic form (`UNTIL=20260106`,
`UNTIL=20260106T090000`, or UTC `UNTIL=20260103T110000Z` for a zoned start);
`ruleFromString` also reads Temporal's extended form (`UNTIL=2026-01-06`).

#### `parseRecurrenceSet(text)` / `formatRecurrenceSet(rule)`

Read and write the RFC 5545 lines around a rule: `DTSTART`, `RRULE`, `EXDATE` and
`RDATE`, in any order, with `TZID=` and `VALUE=DATE`.

```ts
const rule = parseRecurrenceSet(`DTSTART;TZID=America/New_York:20260105T090000
RRULE:FREQ=WEEKLY;COUNT=4
EXDATE;TZID=America/New_York:20260112T090000`);

rule.exclude;               // EXDATE; RDATE becomes rule.include
recur(rule).toArray();      // ZonedDateTime occurrences
formatRecurrenceSet(rule);  // the same lines, CRLF, folded at 75 octets
```

- A UTC `DTSTART` (`…Z`) gives a `ZonedDateTime` in `UTC`, since `recur` needs a
  calendar date. Zoned and UTC `EXDATE` / `RDATE` values move to the start's zone.
- Any other property, a second `DTSTART` or `RRULE`, an unreadable value, or a value
  (or `UNTIL`) whose type differs from `DTSTART` throws a `RangeError` naming the line.
- `formatRecurrenceSet` throws for what the text can't carry exactly: a non-ISO
  calendar, fractions of a second, a start at the second of two repeated wall-clock times
  (an `EXDATE` or `RDATE` there is written in UTC).
  `dstGap` / `dstOverlap` have no RFC 5545 form and are not written.
- `until` ends the rule, not the extra dates: an `RDATE` after `UNTIL` is still returned.
- `count` counts the occurrences returned, after `EXDATE` and with `RDATE`, as
  everywhere in this library; RFC 5545 applies `COUNT` to the `RRULE` alone.

### `Interval<T>`

The interval value type Temporal lacks:

```ts
const q1 = Interval.from("2026-01-01/2026-04-01");
q1.contains(someDate);
q1.overlaps(other);
q1.intersection(other);   // Interval | null
q1.toDuration();          // Temporal.Duration
q1.points({ days: 1 });   // Seq<T> of points inside
q1.toString();            // "2026-01-01/2026-04-01"
```

### Fluent builders

```ts
seq(start).step({ days: 1 }).until(end).toArray();
seq(start).step({ days: 1 }).until(end).chunks({ weeks: 1 });

recurBuilder(start).monthly().on({ weekday: "FR", nth: -1 }).count(3).toArray();
recurBuilder(start).weekly().every(2).on("MO", "WE").toString(); // -> RRULE string
```

### `@johnhenry/temporals/cron` — Temporal-native cron

Cron lives in a **subpath** (`@johnhenry/temporals/cron`) so the core stays lean. It's a
*matching* schedule ("fire when the wall clock matches"), evaluated in an explicit
time zone with **explicit, correct DST behaviour** — the main advantage over
`Date`-based cron libraries.

```ts
import { cron, cronSchedule, describeCron } from "@johnhenry/temporals/cron";

cron("0 9 * * 1-5", { timeZone: "America/New_York" }).take(3).toArray(); // next 3 weekday 9am fire times
```

Faithful to cron semantics (and different from RRULE): clock-aligned rather than
anchored to a start (`*/15` → `:00 :15 :30 :45`), and the day-of-month /
day-of-week **OR quirk** (when both are restricted, either matches). Full field
syntax — `*`, `?`, ranges, steps, lists, names (`JAN`, `MON`, …); `@daily`/
`@hourly` macros; an optional leading seconds field; and **Quartz day specials**:
`L` / `L-n` / `LW` / `nW` (day-of-month) and `dL` / `d#n` (day-of-week).

Also `parseCron`, `describeCron` (humaniser), and best-effort converters:

- `cronToRule(expr, start) → RecurRule | null` — cron → RRULE (lossy; returns `null` rather than guess; `L`/`#` map to RRULE `nth`/last)
- `ruleToCron(rule) → string | null` — RRULE → cron (5-field standard). Returns `null` for non-representable rules (intervals ≠ 1, sub-daily, bySetPos, byWeekNo, byYearDay, unsupported `nth` values).
- `ruleToCronDetailed(rule) → { cron: string | null, reason?: string }` — like `ruleToCron`, but explains *why* a conversion failed (e.g., "needs byHour", "interval must be 1"). Use this to tell users what to change in their recurrence rule.

#### DST gaps and overlaps

The policy is explicit, here and in `recur`: `dstGap: "fire"` (default, shift forward) or
`"skip"`; `dstOverlap: "first"` (default) or `"second"`. This is what a daily job in the
skipped or repeated hour does under each setting:

![Animation of two days in New York. On 8 March 2026 the clock goes from 01:00 to 03:00: a daily 02:30 job runs at 03:30 with dstGap "fire" and does not run with dstGap "skip". On 1 November 2026 the hour from 01:00 comes twice: a daily 01:30 job runs once, at 01:30-04:00 with dstOverlap "first" and at 01:30-05:00 with dstOverlap "second".](https://opensource.johnhenry.me/temporals/dst.gif)

### `Schedule` — one interface for cron, RRULE, and ranges

A `Schedule` is the unifying answer to "when does this happen?" — pure, never
executes. Cron, `recur`, and `range` all compile to it.

```ts
import { Schedule } from "@johnhenry/temporals";
import { cronSchedule } from "@johnhenry/temporals/cron";

const s = cronSchedule("0 9 * * 1-5", { timeZone: "America/New_York" });
s.next(now);              // next fire strictly after `now`
s.nextN(now, 5);          // next 5
s.between(start, end);    // occurrences in [start, end)

Schedule.rule({ start, freq: "monthly", byWeekday: [{ weekday: "TU", nth: 2 }] });
Schedule.range({ start, step: { days: 1 } });
```

A schedule can be stored as JSON and rebuilt:

```ts
import { scheduleFromJSON } from "@johnhenry/temporals/cron"; // cron, rules and ranges

const text = JSON.stringify(s);            // calls s.toJSON()
scheduleFromJSON(JSON.parse(text)).nextN(now, 5);

Schedule.fromJSON(json);                   // core only: rules and ranges
```

The format is `{ version: 1, type: "rule" | "range" | "cron", … }`, with every
Temporal value as `{ kind: "ZonedDateTime", value: "2026-…" }`. The core doesn't
carry the cron parser, so `Schedule.fromJSON` throws a `RangeError` for a cron
schedule and points at `scheduleFromJSON`. An unknown version, type or field
throws too. `Schedule.of(fn)` wraps a function, so its `toJSON()` throws a
`TypeError`.

See [`examples/scheduler`](examples/scheduler) for a minimal reference scheduler
that runs a `Schedule` (the *when* vs *do it* boundary).

### Calendar rounding & bucketing

```ts
import { startOf, endOf, quarterOf, fiscalQuarterOf } from "@johnhenry/temporals";

startOf(dt, "week", { weekStart: "MO" });   // floor to a unit
endOf(dt, "month");                          // exclusive upper bound (start of next)
quarterOf(date);                             // 1–4
fiscalQuarterOf(date, 10);                   // fiscal year starting in October

// Fiscal buckets: 2026-05-17 with an October start is in [2025-10-01, 2026-10-01)
startOf(date, "fiscalYear", { fiscalStartMonth: 10 });     // 2025-10-01
endOf(date, "fiscalYear", { fiscalStartMonth: 10 });       // 2026-10-01 (exclusive)
startOf(date, "fiscalQuarter", { fiscalStartMonth: 10 });  // 2026-04-01 (fiscal Q3)
```

Units: `year` `fiscalYear` `quarter` `fiscalQuarter` `month` `week` `day` `hour`
`minute` `second`. `endOf` is the exclusive next-unit start, so
`[startOf(p,u), endOf(p,u))` is the bucket. `truncate` is an alias of `startOf`.

`fiscalYear` and `fiscalQuarter` take `fiscalStartMonth` (1–12, default 1, which
makes them the calendar year and quarter): the fiscal year starts on day 1 of
that month and the quarters are the four three-month blocks counted from it, the
same buckets `fiscalYearOf` / `fiscalQuarterOf` label. They work on `PlainDate`,
`PlainDateTime`, `ZonedDateTime` (the boundary is that day's first instant in the
zone) and `PlainYearMonth`. A fiscal year that starts on a day other than the 1st,
and 52/53-week (4-4-5) fiscal calendars, are not supported.

### Interval algebra & sets

`Interval` gains Allen's 13 relations (`a.relation(b)` → `meets`/`overlaps`/
`during`/…). `IntervalSet` is a normalized (merged, sorted) set with the
operations you need for **free/busy availability**:

```ts
import { Interval, IntervalSet } from "@johnhenry/temporals";

const free = work.difference(busy);   // union / intersection / difference / gaps
free.totalDuration();                 // summed coverage

conflicts(bookings);                  // [ [a, b], … ] overlapping pairs (detection; policy is yours)
```

See [`examples/availability.mjs`](examples/availability.mjs) — working hours −
meetings = open slots.

### `@johnhenry/temporals/business` — working time

```ts
import {
  BusinessCalendar, Holidays, usFederalHolidays, easterHoliday,
  WorkingHours, businessDuration, meetingSlots, timezoneFairness, preferMornings,
} from "@johnhenry/temporals/business";

const cal = new BusinessCalendar({ holidays: usFederalHolidays() }); // or build your own rules
cal.isBusinessDay(date);
cal.addBusinessDays(date, 5);
cal.nthBusinessDay(2026, 1, -1);       // last business day of the month (payroll)

const hours = new WorkingHours({ windows: [["22:00", "06:00"]], calendar: cal }); // overnight OK
businessDuration(start, end, hours);   // elapsed working time (skips weekends/holidays/off-hours)
// DST policy for window boundaries that are skipped/repeated: "compatible" (default),
// "earlier", "later", or "reject" (throws RangeError)
new WorkingHours({ windows: [["02:30", "04:00"]], dst: "reject" });

// Mutual availability across people, each in their own zone:
const slots = meetingSlots({
  participants: [{ hours, timeZone: "America/New_York" }, { hours, timeZone: "America/Los_Angeles" }],
  within, duration: { minutes: 30 },
});
// The free windows, earliest first; each carries per-participant local times.

// Opt in to ranked candidates: 30-minute meetings every 15 minutes, best 3 first.
meetingSlots({
  participants, within, duration: { minutes: 30 },
  step: { minutes: 15 },
  scorers: [
    { score: timezoneFairness, weight: 2 },
    { score: preferMornings },                       // weight defaults to 1
    { score: (slot) => (slot.start.dayOfWeek === 5 ? -1 : 0) }, // your own: not on Friday
  ],
  limit: 3,
});
```

Holiday rules reuse the same nth-weekday logic as RRULE (Thanksgiving *is*
`nthWeekdayHoliday(11, "TH", 4)`); `easterHoliday(-2)` is Good Friday. `observed`
supports `"us"` / `"uk"` weekend-shift styles.

Ready-made sets (all rule-based, with observed or substitute days):

| Set | Region |
| --- | --- |
| `usFederalHolidays()` | US federal holidays |
| `ukBankHolidays()` or `ukBankHolidays("england-wales")` | England and Wales |
| `ukBankHolidays("scotland")` | Scotland: also 2 January and St Andrew's Day, Summer on the first Monday of August, no Easter Monday |
| `ukBankHolidays("northern-ireland")` | Northern Ireland: also St Patrick's Day and 12 July |
| `canadaFederalHolidays()` | Canada: the 10 general holidays of the Canada Labour Code; a weekend holiday moves to the next working day |

One-off days set by proclamation are not in these sets, for example Scotland's
World Cup bank holiday on 15 June 2026. A `HolidayRule` is a function from a year to
a date or `null`, so build a set from the ready-made dates plus your own rule:

```ts
const scotland = ukBankHolidays("scotland");
const worldCup = (year) => (year === 2026 ? Temporal.PlainDate.from("2026-06-15") : null);

const holidays = Holidays.of(
  // one rule per date of the ready-made set (12 is more than any of them has in a year)
  ...Array.from({ length: 12 }, (_, i) => (year) => scotland.inYear(year)[i] ?? null),
  worldCup,
);
new BusinessCalendar({ holidays });
```

By default `meetingSlots` returns whole free windows in chronological order. Two
options turn that into ranked candidates:

- **`step`** cuts each window into meetings of exactly `duration`, one starting every
  `step` from the window's start. Each slot then has a `window`, the free window it
  came from.
- **`scorers`** orders slots by the weighted sum of `score(slot)`, highest first, ties
  in chronological order. `limit` then keeps the best ones. Use it with `step`:
  without it there are only whole windows to compare, each judged by its start.

Built-in scores, each between 0 and 1:

| Score | Prefers |
| --- | --- |
| `preferMornings` | early local starts, averaged over the participants (05:00 is 1, midnight is 0; 00:00–05:00 is 0) |
| `timezoneFairness` | slots whose worst-off participant is closest to midday |
| `minimizeFragmentation` | slots at an end of their free window, which leave the rest in one piece (needs `step`) |

### `@johnhenry/temporals/humanize` — durations & relative time

```ts
import { humanizeDuration, formatRelative, fromNow, parseDuration } from "@johnhenry/temporals/humanize";

humanizeDuration(Temporal.Duration.from({ hours: 2, minutes: 3 })); // "2 hours, 3 minutes"
humanizeDuration(dur, { precision: "millisecond" }); // "1 second, 500 milliseconds" (default ignores sub-second)
humanizeDuration(dur, { locale: "fr" });          // localized via Intl.DurationFormat (English without it)
parseDuration("1h30m");                          // Temporal.Duration
parseDuration("2 hours, 3 minutes");             // unit words work too
formatRelative(from, to);                         // "in 5 days" (via Intl.RelativeTimeFormat)
fromNow(someDate);                                // "3 days ago"
```

`locale` needs `Intl.DurationFormat` (Node 26 and current browsers have it). On a
runtime without it, `humanizeDuration` ignores `locale` and returns the English text,
with no error or warning; `temporals` bundles no translations of its own.

`parseDuration` reads `y mo w d h m s ms` or the English unit words, with
whole-number values, separated by spaces, commas or `and`. A string it cannot
read in full (`"1h30"`, `"90 sec, banana"`, `"1.5h"`) throws a `RangeError`.

### `@johnhenry/temporals/ics` — iCalendar import/export

```ts
import { toICS, fromICS, icsToSeq } from "@johnhenry/temporals/ics";

const ics = toICS([{ start, rrule: "FREQ=WEEKLY;COUNT=4", exdate: [skipDay] }]);
const [event] = fromICS(ics);       // Temporal values + RRULE string
icsToSeq(event).toArray();          // expand DTSTART + RRULE + EXDATE/RDATE
```

`toICS` writes `UID`, `DTSTAMP`, `SUMMARY`, `DTSTART`, `DTEND`, `RRULE`, `EXDATE`
and `RDATE`. An event without a `uid` gets a random one (pass `uid` if the
output must be stable), `DTSTAMP` is the time of the call, `UID` and `SUMMARY`
are escaped as TEXT, and long lines are folded at 75 octets. `fromICS` reads the
same properties except `DTSTAMP`, unescapes `UID` and `SUMMARY`, and collects
every `EXDATE` / `RDATE` line of an event. An `EXDATE` in UTC or another time zone than
`DTSTART` drops the occurrence at that moment. `toICS` writes an `EXDATE` or `RDATE` in the
second of two repeated hours (the clock goes back) in UTC, because a local time there means
the first; `DTSTART` and `DTEND` keep their time zone, so there they read back as the first. An `RDATE` in UTC is returned in the time zone
of `DTSTART`, one in another time zone as it is. Dates in another calendar are written as
ISO dates; `toICS` throws a `RangeError` for a rule by month or year whose start is in a
calendar with other months (such as `hebrew`), because a file's rules repeat in
Gregorian ones. For recurrence lines on their own, without
a `VEVENT`, use [`parseRecurrenceSet`](#parserecurrencesettext--formatrecurrencesetrule).

### Backoff & DST helpers

```ts
import { backoff, isDST, nextTransition, transitionsBetween } from "@johnhenry/temporals";

backoff({ base: 100, max: 5000, jitter: "equal", attempts: 6 }); // Seq<Duration> of retry delays
isDST(zdt);                    // heuristic (offset vs standard)
nextTransition(zdt);           // next UTC-offset change, or null
transitionsBetween(a, b);      // all transitions in a range
```

Natural-language date parsing ("next Tuesday") is intentionally **not** in core —
it lives in a separate extension that wraps `temporals`.

## Supported point types

`PlainDate`, `PlainDateTime`, `ZonedDateTime` (DST-correct), `PlainYearMonth`,
`PlainTime`, and `Instant` for `range`/`chunks`/`windows`. Recurrence
(`recur`) requires a date-bearing start (`PlainDate`/`PlainDateTime`/`ZonedDateTime`).
`cron` always produces `ZonedDateTime`.

## mallory panes

[`mallory/`](mallory) is a separate npm package, **`@johnhenry/temporals-mallory`**: a
[mallory](https://mallory.johnhenry.me) pane package with six panes built on this library — working
hours (open now? next opening), business time between two moments, adding business days over
holidays, durations in words, relative time, and RRULE occurrences. It isn't part of this package's
`dist/` and adds nothing to it; each pane carries its own bundled copy of the library (with
`temporal-polyfill` as a fallback). Its README covers installing it in mallory and building it, and
`npm test` here runs every pane's tests too.

## Benchmarks

`npm run bench` builds the package and times the two hot paths, `recur` expansion and
`IntervalSet` operations, with [`bench/bench.mjs`](bench/bench.mjs) (`node:perf_hooks`, no extra
dependency). It is not part of CI. One run on Node 26.15.0 (native Temporal), Linux x86-64, AMD
Ryzen Z1 Extreme, median of 7 runs:

| Benchmark | Items | Median | Per item |
| --- | ---: | ---: | ---: |
| recur: daily, PlainDate | 10,000 | 18.3 ms | 1.83 µs |
| recur: weekly on MO/WE/FR, PlainDate | 10,000 | 36.4 ms | 3.64 µs |
| recur: monthly, 2nd Tuesday, PlainDate | 10,000 | 37.5 ms | 3.75 µs |
| recur: yearly, last Friday of the year, PlainDate | 1,000 | 2.9 ms | 2.89 µs |
| recur: daily at 09:00 and 17:00, ZonedDateTime | 10,000 | 66.5 ms | 6.65 µs |
| recur: every 15 minutes, PlainDateTime | 10,000 | 13.8 ms | 1.38 µs |
| IntervalSet.from: unsorted intervals | 10,000 | 68.0 ms | 6.80 µs |
| IntervalSet: union | 10,000 | 46.7 ms | 4.67 µs |
| IntervalSet: intersection | 10,000 | 57.3 ms | 5.73 µs |
| IntervalSet: difference | 10,000 | 50.5 ms | 5.05 µs |
| IntervalSet: gaps within a span | 10,000 | 16.1 ms | 1.61 µs |
| IntervalSet: contains, point lookups | 10,000 | 70.3 ms | 7.03 µs |

The `IntervalSet` rows use two sets of 10,000 disjoint intervals each, where every interval of one
overlaps one of the other. The numbers are from one machine and only show the order of magnitude;
compare runs on the same machine.

## Scope & limitations

Being upfront about the edges:

- **Proleptic Gregorian.** Like Temporal, dates use the proleptic Gregorian
  calendar — there is **no** historical Julian→Gregorian 1582 cut-over (no
  skipped days, no per-country adoption). Not suitable for historical dating
  before ~1582.
- **Non-ISO calendars (partial).** `range`, intervals, `startOf` (day/week/month/
  year), business-day/weekday logic, and **`recur` month/year stepping** are
  calendar-aware and work with Hebrew, Islamic, Persian, etc. (needs
  `temporal-polyfill/full` or native Temporal + ICU). *Not* generalized:
  `quarterOf`/`fiscalQuarterOf`/`fiscalYearOf` and the `fiscalYear`/`fiscalQuarter`
  units of `startOf`/`endOf` assume 12-month years (they throw
  `RangeError` otherwise); `isoWeekOf` is ISO-calendar only. In `recur`, `byYearDay` follows the
  calendar's own year length, and `byWeekNo` throws a `RangeError` unless the start is
  in the ISO 8601 calendar (Temporal numbers no weeks elsewhere, `gregory` included). A
  `yearly` rule that starts in a leap month (Chinese or Dangi, such as `M06L`, or Hebrew
  Adar I, `M05L`) is unsupported and throws, and so does a `monthly` one in the Chinese and
  Dangi calendars. A
  `monthly` rule can start in Adar I. A `yearly` rule without `byMonth` repeats the named
  month of its start (its `monthCode`), and skips years where that month has too few days.
  `byMonth` takes month *numbers*, which shift by one after a leap month: in the Hebrew
  calendar `byMonth: [7]` is Adar II in a leap year and Nisan in others. `cron` is Gregorian
  civil time by design.
- **`isDST` is a definition, not a law.** Defined as "offset above the year's
  minimum offset." Correct for standard summer-DST zones; **negative-DST zones**
  (e.g. Europe/Dublin) are inherently ambiguous — treat as advisory, or use
  `dstSavingsNanoseconds(zdt)` for the raw shift and decide yourself.
- **Leap seconds** are not modeled (Temporal doesn't — it uses a POSIX-like time
  scale). Durations won't reflect them.
- **`meetingSlots` returns availability by default; ranking is opt-in.** Without
  `scorers` you get the windows when everyone is free, in order. With `step` and
  `scorers` it scores every candidate in `within` one by one; it doesn't place
  several meetings at once, and `minimizeFragmentation` looks at the time everyone
  is free, not at each person's own calendar.
- **Holiday sets are rule-based.** `ukBankHolidays()` misses one-off days set by
  proclamation (for example in 2002, 2012, 2020, 2022 and 2023, and Scotland's
  15 June 2026), and it applies today's rules to every year. See
  [working time](#johnhenrytemporalsbusiness--working-time) for adding a one-off
  day. A ready-made set exists only for the regions listed there.
- **`canadaFederalHolidays()` is federal only, and picks one substitute day.** For a
  holiday on a weekend the Canada Labour Code lets an employer give the working day
  before or after it; the set always uses the one after. Provincial holidays, Easter
  Monday and the August Civic Holiday are not in it. It applies today's rules to every
  year, so 30 September is in it before 2021, the year that holiday began.
- **Conflict resolution is out of scope.** `conflicts()` detects overlapping
  bookings; coalescing, first-fit placement, and priority policy stay app-level.
- **`.ics` is a subset.** `fromICS` reads `VEVENT`s only, and from each one only
  `UID`, `SUMMARY`, `DTSTART`, `DTEND`, `RRULE`, `EXDATE` and `RDATE`. Components
  nested in an event (`VALARM`) are skipped, `VTIMEZONE` definitions are not
  read (a `TZID` must be an IANA zone name), and `toICS` writes no alarms,
  descriptions or attendees. In a broken file, an alarm that is never closed ends with its
  event, and event properties after it there are lost; an event that is never closed is left out.
- **A `Schedule.of(fn)` schedule isn't serializable** (it's an opaque function), so
  `toJSON()` throws. Rule, range and cron schedules are. When a zone's rules change
  after a `ZonedDateTime` was stored, `fromJSON` keeps its wall-clock time.
- The reference **scheduler** ([`examples/scheduler`](examples/scheduler)) is a
  demo, not a durable/clustered job runner.
- **The mallory panes** (`@johnhenry/temporals-mallory`) cover working hours,
  business time and days, durations in words, relative time and RRULE
  occurrences, not the whole API (no cron, intervals, ranges or `.ics`). Each
  pane carries a bundled copy of the library at the version it was built from,
  so a fix here reaches mallory only with a new version of that package. Their
  own limits are in [`mallory/README.md`](mallory/README.md#limitations).

## Family

| Consumes Temporal for | Library | Status |
|---|---|---|
| Lazy sequences, ranges, intervals, RRULE recurrence, cron | `@johnhenry/temporals` (this package) | — |
| Publishing the current wall-clock time, in any IANA zone, as CSS custom properties | [`@johnhenry/css-signals`](https://github.com/johnhenry/css-signals) | published — independent sibling; no dependency either direction, both read the TC39 Temporal API directly (css-signals' `date()` source reads `Temporal` the same way this package's generators do) |

## License

MIT
