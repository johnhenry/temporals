# Changelog

## Unreleased

- Fix: `recur.fromString` is in the type of `recur`. It worked, but TypeScript rejected it. (#57)

## 0.4.2 — 2026-12-26

- Fix: `splitSeries` at an extra date (`include`, `RDATE`) keeps the pattern of the rule. The
  `after` half used to start its pattern at that date: every 2 days, cut at a date in between,
  went on with the other days. The same for a cut at an occurrence that a DST gap had moved, and
  for some rules by week number around New Year. In these cases `after.start` is an earlier date
  of the rule, and `after.exclude` has the dates from there to the cut. Some cuts at an extra
  date that were right before start earlier now too. Editing an `after` that starts before the
  cut (another `byHour`, a smaller `interval`, a later `until`, a moved `start`) can bring back a
  date before the cut, which also uses up one of `count`. (#54)
- Fix: `splitSeries` at an occurrence in a leap month in which the rule cannot start (Chinese and
  Dangi calendars, Hebrew Adar I in a `yearly` rule) gives an `after` half that works; `recur`
  used to throw for it. (#54)
- Fix: `splitSeries` at an extra date after `until`: the `before` half no longer goes on after
  `until`. (#54)
- Fix: `toICS` writes an `EXDATE` or `RDATE` in the second of two repeated hours in UTC. It was
  written as local time, which means the first. `formatRecurrenceSet` does the same; it used to
  throw for such a date. (#54)
- An `RDATE` in UTC, or an `Instant` in `include`, for a start without a time zone still throws
  a `RangeError`, but it now says what is wrong, and does so when the sequence is made. (#54)

## 0.4.1 — 2026-12-26

- Fix: an `EXDATE` in UTC, or in another time zone than `DTSTART`, drops the occurrence at that
  moment in `icsToSeq`, and so does such a value in `exclude` of `recur` with a `ZonedDateTime`
  start. It used to be ignored without notice, so the occurrence stayed. Starts without a time
  zone are compared by value as before. (#51)
- Fix: an `RDATE` in UTC no longer makes `icsToSeq` throw "Must specify time zone" for a
  `DTSTART` with a time zone: the date is returned in the zone of the start. And an `RDATE` (or a
  date in `include`) at the moment of another occurrence, but written in another time zone, is no
  longer returned as a second one; with `count` it used to push out the last occurrence. (#52)
- Fix: `count: 0`, and `COUNT=0` in a rule string, give no occurrences; they gave one. The
  `before` half of `splitSeries` at the first occurrence is therefore empty, as it should be. A
  negative `count` gives none either. (#50, #51)
- Fix: `fromICS` keeps the events of a file in which a component such as `VALARM` is never
  closed. 0.4.0 dropped that event and every one after it. The open component ends with its
  event, and event properties that follow it there are taken for a part of it. An event that
  is itself never closed is left out, and no longer takes the ones after it along. (#51)
- Fix: `toICS` writes dates of other calendars as ISO dates: 1 January 2026 in the Hebrew
  calendar was written as `57860412`, and is now `20260101`. An event with a rule by month or
  year (`FREQ=MONTHLY`, `FREQ=YEARLY`, `BYMONTH`, `BYMONTHDAY`, `BYYEARDAY`) whose start is in a
  calendar with other months than the ISO one now throws a `RangeError`, because a rule in a
  file repeats in Gregorian months. Such a file had a wrong start date before. Write the
  occurrences as `rdate` or as events of their own, or convert the start with
  `.withCalendar("iso8601")` if that is what you mean. (#50)

## 0.4.0 — 2026-12-26

New: Canadian and UK holidays, `RRULE` sets as text, schedules as JSON, fiscal years, meeting
slot scoring. Many fixes to `recur`, `./ics` and `parseDuration`.

**Before you upgrade from 0.3.0**, check these; each is explained in the list below. Pinned to
`^0.3.0`, you stay on 0.3.0 until you change the range.

- `parseDuration` throws unless the whole string is understood. ISO 8601 strings are not part of
  its format: `"PT1H"` happened to work (and `"P1M"` gave one minute); read those with
  `Temporal.Duration.from`.
- `recur()` and `ruleFromString` throw for `byMonthDay` with `weekly`, `byYearDay` with `weekly`
  or `monthly`, a `COUNT`, `INTERVAL` or `BY*` value that is not an integer, `byWeekNo` outside
  the ISO calendar, and starts in a leap month that later years don't have.
- Some rules give other dates: numbered weekdays in a `yearly` rule without `byMonth` (`-1FR` is
  the last Friday of the year, not of every month), `include` dates after `until`, and `yearly`
  rules in the Hebrew, Chinese and Dangi calendars.
- `formatRule` writes `UNTIL=20260106`, not `UNTIL=2026-01-06`. `toICS` adds `UID` and `DTSTAMP`
  to every event: pass `uid` if you compare or re-import its output.
- `JSON.stringify` on a `Schedule.of(fn)` schedule throws; it used to give `{}`.

- New: `canadaFederalHolidays()` in `@johnhenry/temporals/business`: the 10 general holidays of
  the Canada Labour Code, each moved to the next working day when it lands on a weekend.
  Provincial holidays, Easter Monday and the Civic Holiday are not included. (#43)
- Change: `formatRule`, and so `toICS` with a rule object, writes every `UNTIL` in the RFC
  5545 basic form: `UNTIL=20260106` for a `PlainDate`, `UNTIL=20260106T090000` for a
  `PlainDateTime` and `UNTIL=20260103T110000Z` for an `Instant`, in the ISO calendar and whole
  seconds. It used to write Temporal's form (`UNTIL=2026-01-06`), which other calendar
  software may reject; zoned rules already used the basic form. `ruleFromString` still reads
  both, so stored strings keep working. If you compare or parse the text yourself and need the
  old form, build it from the rule: `` `UNTIL=${rule.until}` ``. (#17)
- Change: `recur()` with `byWeekNo` throws a `RangeError` up front that names the calendar when
  the start is not in the ISO 8601 calendar. Such a rule never produced an occurrence: it failed
  on the first read with "no occurrences for 10000 consecutive periods". For ISO weeks, convert
  the start with `.withCalendar("iso8601")`. (#16)
- Change: a `yearly` or `monthly` rule that starts in a Chinese or Dangi leap month (such as
  `M06L`) throws a `RangeError` saying it is unsupported. A yearly one used to move to the next
  month (`M07`) in other years without notice; a monthly one worked, and there is no option
  that brings it back: start it in the ordinary month before and drop the first occurrence
  with `.drop(1)`. (#16)
- Change: a `yearly` rule that starts in Hebrew Adar I (`M05L`) throws the same `RangeError`. It
  used to move to Adar (`M06`) in common years without notice. A `monthly` rule can still start
  there. (#16)
- Change: a `yearly` rule without `byMonth` repeats the named month of its start (`monthCode`),
  not the month's number. In the Hebrew, Chinese and Dangi calendars the number shifts after a
  leap month, so a rule that started on 1 Nisan of a leap year used to move to Iyar in the next
  year. Other calendars, ISO included, give the same dates as before. For the old dates, pass the
  number: `byMonth: [start.month]`. (#16)
- New: `parseRecurrenceSet(text)` and `formatRecurrenceSet(rule)` read and write `DTSTART`,
  `RRULE`, `EXDATE` and `RDATE` lines (UTC, floating, `TZID=` and `VALUE=DATE`) as a
  `RecurRule` with `include` / `exclude`. A line that can't be used throws a `RangeError`
  naming it. `./ics` uses the same line and date code. (#17)
- Fix: `until` ends the rule only. An `include` date (RDATE) after it is now an occurrence, as in
  RFC 5545; it used to be dropped. `count` still counts `include` dates. (#17)
- Fix (`./ics`): `toICS` took the parameters of an `EXDATE` / `RDATE` list from its first value,
  so a list mixing time zones or kinds was written with wrong times. It now writes one line per
  `TZID` / `VALUE`. (#17)
- Fix (`./ics`): `fromICS` accepts a quoted `TZID="America/New_York"`, and `toICS` quotes an
  offset time zone (`TZID="+05:30"`), which it could not read back before. (#17)
- Tests: `byYearDay` on the Hebrew, Persian and Islamic calendars, whose year lengths it already
  followed. (#16)
- New: `ukBankHolidays("scotland")` and `ukBankHolidays("northern-ireland")`, with their
  regional days (2 January, St Andrew's Day; St Patrick's Day, 12 July) and substitute days,
  tested against gov.uk for 2024-2028. The sets stay rule-based; the README shows how to add
  a one-off proclaimed day. Exports the `UkRegion` type. (#18)
- New: `meetingSlots` takes `step` (cut each free window into meetings of exactly `duration`,
  each with the `window` it came from) and `scorers` (order slots by a weighted sum of scores,
  applied before `limit`), with the built-in scores `preferMornings`, `timezoneFairness` and
  `minimizeFragmentation`. Output without these options is unchanged. (#19)
- New: `schedule.toJSON()` and `Schedule.fromJSON(json)` store and rebuild rule and range
  schedules in a versioned format; `scheduleFromJSON` in `@johnhenry/temporals/cron` also
  rebuilds `cronSchedule` ones. A `Schedule.of(fn)` schedule throws a `TypeError` from
  `toJSON()`, and so from `JSON.stringify`, which used to write `{}` for any schedule. (#20)
- Docs: the README states that `humanizeDuration` with a `locale` returns English when the
  runtime has no `Intl.DurationFormat`. Behaviour is unchanged and now has a test. (#22)
- Examples: `examples/animations/dst-data.mjs`, the data for a DST gap and overlap animation,
  computed with `transitionsBetween` and `recur`. (#25)
- Performance: `IntervalSet#intersection`, `#difference` and `#gaps(within)` walk the two
  sorted lists once instead of comparing every pair, and `#contains` is a binary search.
  Results are unchanged. The new large-set test (two sets of 3,000 intervals) took 68 s with
  the old code and under a second with the new on the same machine; 10,000 against 10,000
  now takes tens of milliseconds.
- New: `npm run bench` (`bench/bench.mjs`, `node:perf_hooks`, no new dependency) times `recur`
  expansion and `IntervalSet` operations on 10,000 items; the README has one run's numbers.
  Not part of CI. (#23)
- Tests: targeted `recur` tests take `src/recur.ts` branch coverage from 86% to 98.7%
  (`npm run coverage`), and a large-set `IntervalSet` test checks every operation against a
  closed form. (#23)
- New: `startOf` / `endOf` / `truncate` accept the units `"fiscalYear"` and `"fiscalQuarter"`
  with a `fiscalStartMonth` option (1-12, default 1): `startOf(date, "fiscalYear", { fiscalStartMonth: 10 })`
  is the 1 October on or before `date`, and `endOf` is the exclusive end (the next fiscal year's
  or quarter's start), the same buckets `fiscalYearOf` / `fiscalQuarterOf` label. Works on
  `PlainDate`, `PlainDateTime`, `ZonedDateTime` (DST-aware start of day) and `PlainYearMonth`.
  Throws `RangeError` for a `fiscalStartMonth` outside 1-12 or a year that does not have 12
  months, and `TypeError` for a `PlainTime` or `Instant`. Exports the `CalendarUnitOptions`
  type. (#21)
- Fix: `startOf(yearMonth, "month")` and `endOf(yearMonth, "month")` threw a `TypeError` for a
  `PlainYearMonth`. They now return that month and the next one.
- Fix (`./ics`): `fromICS` kept only the last `EXDATE` / `RDATE` line of an event. Every
  line is now collected, so files that write one exclusion per line expand correctly.
- Fix (`./ics`): properties of a component nested in a `VEVENT` (a `VALARM`'s `UID`,
  `SUMMARY`, …) overwrote the event's own. Nested components are now skipped.
- Fix (`./ics`): `toICS` escapes `UID` and `SUMMARY` as RFC 5545 TEXT (`\\`, `\;`, `\,`,
  `\n`), so a title with a line break stays inside its property, and `fromICS` unescapes
  them. An `rrule` string that contains a line break throws a `RangeError`. Lines longer
  than 75 octets are folded.
- Change (`./ics`): `toICS` writes the `UID` and `DTSTAMP` that RFC 5545 requires on every
  `VEVENT`. An event without a `uid` gets a random one, so `fromICS(toICS(events))` now
  returns a `uid` for it; pass `uid` when the output must be stable.
- Fix: `ruleFromString` / `recur.fromString` accepted a `COUNT`, `INTERVAL` or `BY*` value
  that is not an integer (`COUNT=abc` gave a rule with no end). They now throw a
  `RangeError`, and `recur()` rejects a `NaN` count.
- Change: `recur()` throws a `RangeError` for parts it used to drop without notice:
  `byMonthDay` with `weekly`, and `byYearDay` with `weekly` or `monthly`.
- Fix: in a `yearly` rule without `byMonth`, a numbered weekday (`BYDAY=20MO`, `-1FR`)
  counted within every month. It now counts within the year, as in RFC 5545 (#34). With
  `byMonth` it still counts within each listed month. `ruleToCron` returns `null` for the
  yearly form without `byMonth`, which cron cannot express.
- Fix (`./humanize`): `humanizeDuration` with a `locale` threw on a zero duration (or one
  with only sub-second parts at the default precision). It now returns the localized
  "0 seconds".
- Fix (`./humanize`): `parseDuration` skipped whatever it did not recognise (`"1h30"` gave
  one hour, `"90 sec, banana"` 90 seconds, `"10 milliseconds"` ten minutes). The whole
  string must now parse: unit letters or English unit words, whole-number values, separated
  by spaces, commas or `and`. Anything else throws a `RangeError`.
- Docs: Node 26 is the first Node with `Temporal` built in (the README, `AGENTS.md` and the
  "no Temporal implementation" error said Node 22); subpaths are written with the
  published name (`@johnhenry/temporals/cron`); the package description lists cron,
  business time, duration formatting and iCalendar.
- New: [`mallory/`](mallory), a separate npm package, `@johnhenry/temporals-mallory` 0.1.0:
  a mallory pane package with six panes built on this library (working hours, business time
  between two moments, add business days, duration in words, relative time, next RRULE
  occurrences), built with mallory's `mallory pkg` tooling. It doesn't change this package's
  `dist/` or its published files. `npm test` runs every pane's tests and its adapter's
  (`test/mallory-panes.test.ts`), and `esbuild` is now a direct dev dependency (it bundles the panes'
  copy of the library; it was already installed through `tsup`).
- New: `ukBankHolidays()` in `@johnhenry/temporals/business`: the eight England and Wales
  bank holidays with substitute days (Christmas Day and Boxing Day get separate substitute
  days when either falls on a weekend). Rule-based, so one-off proclaimed days are not
  included; Scotland and Northern Ireland have their own sets, see above (#18).
- Tests: property-based tests (`test/properties.test.ts`, new dev dependency `fast-check`) for
  `IntervalSet` union / intersection / difference / gaps against a point-wise model, the Allen
  relations (exactly one holds, and the reverse pair gives the converse), and the
  `ruleFromString(formatRule(rule))` round trip. No change to the published package (#23).
- Renamed: that package was first published as `@johnhenry/temporals-viaframe` (folder
  `viaframe/`), before the app's rename from viaframe to mallory; the old name is deprecated
  in favour of `@johnhenry/temporals-mallory` (still 0.1.0). The package file is
  `temporals-mallory.mallory-pkg.json`, the manifest `mallory-package.yaml`, the
  `package.json` field `mallory`, the CLI wrapper `scripts/mallory.mjs`, and the build reads
  `MALLORY_BIN` (the old `VIAFRAME` still works, with a deprecation note).
- Build: tsup 9 and esbuild 0.28.2, which clears the advisory for esbuild (dev-only,
  GHSA-g7r4-m6w7-qqqr). The built JavaScript is byte for byte the same, and the type
  declarations export the same types from differently named files. (#38)

## 0.3.0

- New: `humanizeDuration(d, { precision })` accepts `"millisecond"`, `"microsecond"`
  or `"nanosecond"` to render sub-second parts (`1s 500ms`). The default stays
  `"second"`, so existing output is unchanged.
- New: `new WorkingHours({ dst })` sets an explicit DST policy for window
  boundaries that fall in a skipped or repeated hour: `"compatible"` (default,
  the previous behaviour), `"earlier"`, `"later"`, or `"reject"` (throws `RangeError`).
  Exports the `DstPolicy` type from `@johnhenry/temporals/business`.

## 0.1.1 — 2026-10-09

- Fix: `describeCron` expanded step fields into literal lists. Steps now read as
  steps in every field: `*/5 * * * *` is "every 5 minutes", `0 */2 * * *` is
  "every 2 hours", `1-30/10 * * * *` is "every 10 minutes from minute 1 through
  30 past the hour", `0 0 */2 * *` is "on every 2nd day of the month", and
  `0 0 1 */3 *` is "in every 3rd month". A full-range step that does not divide
  its period (`*/45` minutes) and day-of-week steps keep the literal list, since
  "every 45 minutes" would be wrong.
- Fix: `formatRelative` / `fromNow` said "tomorrow" for any gap of 24-47 hours.
  Zoned and plain date-times now count calendar days (in the target's time
  zone), so "tomorrow" means the next calendar date and a 47-hour gap spanning
  two dates is "in 2 days".

## 0.1.0 — 2026-10-08

- New: `isoWeekOf(point)` returns `{ year, week }` (ISO week number and week-year).
- New: `dstSavingsNanoseconds(zdt)` exposes the raw DST shift `isDST` is derived
  from, so callers can apply their own definition (e.g. Europe/Dublin).
- Behaviour: `quarterOf` / `fiscalQuarterOf` / `fiscalYearOf` now throw
  `RangeError` for calendars/years without 12 months (e.g. Hebrew leap years)
  instead of silently returning a wrong quarter.
- Docs: Scope & limitations now states the 12-month and ISO-week assumptions and
  that conflict resolution is deliberately out of scope.

## 0.0.3 — 2026-10-07

- Release of the changes below. (A `v0.0.2` git tag from July already pointed at an
  unpublished commit, so this release is numbered 0.0.3; 0.0.2 was never on npm.)

## 0.0.2 — 2026-10-06

- Fix: `describeCron` ignored the seconds field of 6-field expressions in most
  cases (`*/3 * * * * *` and `0,30 * * * * *` both read "every minute"). The
  seconds field is now described in every branch: `every second`,
  `every 3 seconds`, `at seconds 0, 30`, `every second from 10 through 20`,
  `at second 30 of every minute`, and combined with minute/hour phrasing
  (`every 10 seconds, at 09:00`; the single-value fixed-time form `at 09:00:15`
  is unchanged). 5-field output is byte-identical.
- CI/release: run on Node 26 only (matches `engines.node >=26`); release,
  coverage jobs moved from Node 22 to 26.

## 0.0.1 — 2026-09-27

- Fix: `ruleFromString` truncated the last character of the offending part's
  name in its "unsupported RRULE part" error whenever that part had no `=`
  (e.g. `BOGUS` was reported as `BOGU`) — `part.slice(0, eq)` silently became
  `part.slice(0, -1)` when `eq` (from `indexOf("=")`) was `-1`.
- Fix: `ruleFromString` threw a raw, context-free `TypeError` (from `kindOf`)
  when parsing `UNTIL` with no `DTSTART` provided (e.g. via `icsToSeq` on an
  ICS `VEVENT` whose `RRULE` has `UNTIL` but no `DTSTART` line). Now throws a
  `RangeError` naming the actual problem, matching this file's other
  RRULE-parsing errors.
- Docs: link the guided documentation section at
  https://opensource.johnhenry.me/temporals/ from the README.
- Examples: import the package by its scoped name `@johnhenry/temporals`
  (the unscoped `temporals` specifiers were stale after the rename and broke
  `npm run examples`).
- Fix `test:example` for current Node: point `node --test` at
  `examples/scheduler/test.mjs` (Node 26 no longer accepts the bare directory).

## 0.0.0 — 2026-08-23

Adopted into the @johnhenry family. Previously published as `temporals`
(unscoped; last release `temporals@0.0.2`, now deprecated). Renamed to
`@johnhenry/temporals` and restarted at 0.0.0 — a new address and era, not a
maturity signal. Same library, same API.
