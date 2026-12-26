import { createRequire } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";
import "temporal-polyfill/global";
import { Temporal } from "temporal-polyfill";
import * as fc from "fast-check";
import type { RRule } from "rrule";
import { fromICS, icsToSeq } from "../src/ics.js";

// a CommonJS build whose named exports Node does not find for `import`
const { RRuleSet, rrulestr } = createRequire(import.meta.url)("rrule") as typeof import("rrule");

/**
 * EXDATE against the `rrule` package. It works without time zones here: a `Date`
 * stands for a wall-clock time, in its UTC fields. So it gets the wall times of the
 * occurrences to drop, and this library an `.ics` text with the same moments in UTC,
 * in the zone of DTSTART and in other zones.
 */
const ZONES = ["America/New_York", "Europe/Paris", "Asia/Tokyo", "Asia/Kolkata", "UTC"];
const basic = (p: Temporal.PlainDateTime) => p.toString({ smallestUnit: "second" }).replace(/[-:]/g, "");
const wallDate = (p: Temporal.PlainDateTime) => new Date(`${p.toString({ smallestUnit: "second" })}Z`);

const rules = fc.record({
  freq: fc.constantFrom("DAILY", "WEEKLY", "MONTHLY"),
  interval: fc.integer({ min: 1, max: 3 }),
  byday: fc.option(fc.uniqueArray(fc.constantFrom("MO", "TU", "WE", "TH", "FR", "SA", "SU"), { minLength: 1, maxLength: 4 })),
});

test("EXDATE sets give the same occurrences as the rrule package (#51)", () => {
  let dropped = 0;
  fc.assert(
    fc.property(
      rules,
      fc.constantFrom(...ZONES),
      fc.integer({ min: 0, max: 700 }),
      fc.constantFrom("09:00:00", "12:30:15", "20:45:00"),
      fc.array(
        fc.record({ pick: fc.nat(200), zone: fc.constantFrom("Z", "own", ...ZONES), off: fc.constantFrom(0, 0, 0, 1, 3600) }),
        { maxLength: 12 },
      ),
      ({ freq, interval, byday }, zone, day, time, picks) => {
        const wall = Temporal.PlainDate.from("2025-01-01").add({ days: day }).toPlainDateTime(time);
        const until = wall.add({ months: 6 });
        const text = `FREQ=${freq};INTERVAL=${interval}${byday ? `;BYDAY=${byday.join(",")}` : ""}`;
        const base = rrulestr(`DTSTART:${basic(wall)}Z\nRRULE:${text};UNTIL=${basic(until)}Z`) as RRule;
        const all = base.all().map((d) => Temporal.PlainDateTime.from(d.toISOString().slice(0, 19)));

        const set = new RRuleSet();
        set.rrule(base);
        const lines = picks.map(({ pick, zone: form, off }) => {
          // `off` seconds beside an occurrence there is nothing to drop
          const at = (all[pick % all.length] ?? wall).add({ seconds: off }).toZonedDateTime(zone);
          set.exdate(wallDate(at.toPlainDateTime()));
          if (off === 0) dropped++;
          if (form === "Z") return `EXDATE:${basic(at.withTimeZone("UTC").toPlainDateTime())}Z`;
          const tz = form === "own" ? zone : form;
          return `EXDATE;TZID=${tz}:${basic(at.withTimeZone(tz).toPlainDateTime())}`;
        });

        const [event] = fromICS(
          [
            "BEGIN:VEVENT",
            `DTSTART;TZID=${zone}:${basic(wall)}`,
            `RRULE:${text};UNTIL=${basic(until.toZonedDateTime(zone).withTimeZone("UTC").toPlainDateTime())}Z`,
            ...lines,
            "END:VEVENT",
          ].join("\r\n"),
        );
        const ours = icsToSeq(event!).toArray().map((z) => (z as Temporal.ZonedDateTime).toPlainDateTime().toString({ smallestUnit: "second" }));
        assert.deepEqual(ours, set.all().map((d) => d.toISOString().slice(0, 19)));
      },
    ),
    { numRuns: 500 },
  );
  assert.ok(dropped > 500, `only ${dropped} occurrences to drop`);
});
