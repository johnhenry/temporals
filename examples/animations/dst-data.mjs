// The data behind a DST animation: what the clock does on a day with an offset
// change, and what recur() makes of it. No drawing here, and nothing is placed by
// hand: every value comes from transitionsBetween() and recur().
//   node examples/animations/dst-data.mjs
import "temporal-polyfill/global";
import { recur, transitionsBetween } from "@johnhenry/temporals";

const HOUR = 3_600_000_000_000;

/**
 * Describe the first offset change on `date` in `timeZone`.
 *
 * - `kind`: `"gap"` (spring forward, wall times skipped) or `"overlap"` (fall back,
 *   wall times repeated)
 * - `transition`: the first instant with the new offset; `shiftHours`: the change
 * - `wall`: the skipped or repeated wall-clock span, `[from, to)`
 * - `hourly`: every elapsed hour from midnight, up to three hours past the transition
 * - `daily`: a daily rule at `at` (a wall time inside the span) for the day before,
 *   the day itself and the day after, under each DST policy
 */
export function dstScene({ timeZone, date }) {
  const day = Temporal.PlainDate.from(date);
  const midnight = day.toZonedDateTime(timeZone);
  const [transition] = transitionsBetween(midnight, day.add({ days: 1 }).toZonedDateTime(timeZone));
  if (!transition) throw new RangeError(`no offset change in ${timeZone} on ${date}`);

  // The wall clock just before the change would have read this at the transition.
  const before = transition.subtract({ nanoseconds: 1 });
  const expected = before.toPlainDateTime().add({ nanoseconds: 1 });
  const actual = transition.toPlainDateTime();
  const shift = transition.offsetNanoseconds - before.offsetNanoseconds;
  const kind = shift > 0 ? "gap" : "overlap";
  const [from, to] = kind === "gap" ? [expected, actual] : [actual, expected];

  const at = from.add({ nanoseconds: Math.abs(shift) / 2 }).toPlainTime();
  const start = day.subtract({ days: 1 }).toZonedDateTime({ timeZone, plainTime: at });
  const daily = (policy) =>
    recur({ start, freq: "daily", until: day.add({ days: 2 }).toZonedDateTime(timeZone), ...policy }).toArray();

  return {
    timeZone,
    date: day,
    kind,
    transition,
    shiftHours: shift / HOUR,
    wall: { from: from.toPlainTime(), to: to.toPlainTime() },
    hourly: recur({ start: midnight, freq: "hourly", until: transition.add({ hours: 3 }) }).toArray(),
    at,
    daily:
      kind === "gap"
        ? { fire: daily({ dstGap: "fire" }), skip: daily({ dstGap: "skip" }) }
        : { first: daily({ dstOverlap: "first" }), second: daily({ dstOverlap: "second" }) },
  };
}

/** New York, 8 March 2026: 02:00-03:00 does not happen. */
export const springForward = dstScene({ timeZone: "America/New_York", date: "2026-03-08" });

/** New York, 1 November 2026: 01:00-02:00 happens twice. */
export const fallBack = dstScene({ timeZone: "America/New_York", date: "2026-11-01" });

if (import.meta.main) {
  // Every Temporal value prints as its ISO string.
  console.log(JSON.stringify({ springForward, fallBack }, null, 2));
}
