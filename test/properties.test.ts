import { test } from "node:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import "temporal-polyfill/global";
import { Temporal } from "temporal-polyfill";
import {
  Interval,
  IntervalSet,
  formatRule,
  ruleFromString,
  type AllenRelation,
  type RecurRule,
  type Weekday,
} from "../src/index.js";

// Property-based tests (fast-check). A failure prints the seed and the shrunk
// counterexample; re-run it with `fc.assert(prop, { seed, path })`. In
// fast-check 5 `fc.assert` returns a promise, so every test awaits it.

type PD = Temporal.PlainDate;
const SPAN = 40; // days in the model universe
const EPOCH = Temporal.PlainDate.from("2026-01-01");
const DAYS = new Map<number, PD>();
const day = (n: number): PD => {
  let d = DAYS.get(n);
  if (!d) DAYS.set(n, (d = EPOCH.add({ days: n })));
  return d;
};

/** A non-empty interval inside the universe, as [startDay, endDay). */
const intervalArb = fc
  .tuple(fc.integer({ min: 0, max: SPAN - 1 }), fc.integer({ min: 1, max: 12 }))
  .map(([s, len]) => new Interval<PD>(day(s), day(Math.min(SPAN, s + len))));
const setArb = fc.array(intervalArb, { maxLength: 8 }).map((ivs) => IntervalSet.from(ivs));

/** Brute-force model: which days of the universe a set covers. */
const covered = (set: IntervalSet<PD>): boolean[] =>
  Array.from({ length: SPAN }, (_, i) => set.contains(day(i)));

function assertNormalized(set: IntervalSet<PD>): void {
  const ivs = set.intervals;
  for (let i = 0; i < ivs.length; i++) {
    assert.ok(!ivs[i]!.isEmpty, `empty interval in ${set}`);
    if (i > 0) {
      // strictly after the previous end: sorted, disjoint and not abutting
      assert.ok(Temporal.PlainDate.compare(ivs[i - 1]!.end, ivs[i]!.start) < 0, `not normalized: ${set}`);
    }
  }
}

test("property: IntervalSet.from is normalized and covers exactly its inputs", async () => {
  await fc.assert(
    fc.property(fc.array(intervalArb, { maxLength: 8 }), (ivs) => {
      const set = IntervalSet.from(ivs);
      assertNormalized(set);
      const expected = Array.from({ length: SPAN }, (_, i) => ivs.some((iv) => iv.contains(day(i))));
      assert.deepEqual(covered(set), expected);
    }),
  );
});

test("property: IntervalSet union / intersection / difference match the point-wise model", async () => {
  await fc.assert(
    fc.property(setArb, setArb, (a, b) => {
      const ca = covered(a);
      const cb = covered(b);
      const union = a.union(b);
      const inter = a.intersection(b);
      const diff = a.difference(b);
      for (const s of [union, inter, diff]) assertNormalized(s);
      assert.deepEqual(covered(union), ca.map((x, i) => x || cb[i]!));
      assert.deepEqual(covered(inter), ca.map((x, i) => x && cb[i]!));
      assert.deepEqual(covered(diff), ca.map((x, i) => x && !cb[i]!));
      // algebraic identities on the canonical form
      assert.equal(union.toString(), b.union(a).toString());
      assert.equal(inter.toString(), b.intersection(a).toString());
      assert.equal(a.union(a).toString(), a.toString());
      assert.equal(a.intersection(a).toString(), a.toString());
      assert.equal(a.difference(a).isEmpty, true);
      assert.equal(diff.union(inter).toString(), a.toString());
      assert.equal(diff.intersection(b).isEmpty, true);
    }),
  );
});

test("property: IntervalSet gaps are the complement, inside a bound and between spans", async () => {
  const within = new Interval<PD>(day(0), day(SPAN));
  await fc.assert(
    fc.property(setArb, (a) => {
      const bounded = a.gaps(within);
      assertNormalized(bounded);
      assert.deepEqual(covered(bounded), covered(a).map((x) => !x));
      assert.equal(bounded.gaps(within).toString(), a.toString());

      const interior = a.gaps();
      assertNormalized(interior);
      assert.equal(interior.intersection(a).isEmpty, true);
      assert.equal(interior.intervals.length, Math.max(0, a.intervals.length - 1));
      if (!a.isEmpty) {
        // the set plus its interior gaps is one solid span from first start to last end
        const hull = new Interval<PD>(a.intervals[0]!.start, a.intervals[a.intervals.length - 1]!.end);
        assert.equal(a.union(interior).toString(), IntervalSet.from([hull]).toString());
      }
    }),
  );
});

const CONVERSE: Record<AllenRelation, AllenRelation> = {
  before: "after",
  after: "before",
  meets: "metBy",
  metBy: "meets",
  overlaps: "overlappedBy",
  overlappedBy: "overlaps",
  starts: "startedBy",
  startedBy: "starts",
  during: "contains",
  contains: "during",
  finishes: "finishedBy",
  finishedBy: "finishes",
  equals: "equals",
};

/** The 13 relations stated independently on the endpoints (as day numbers). */
const ALLEN: Record<AllenRelation, (as: number, ae: number, bs: number, be: number) => boolean> = {
  before: (as, ae, bs) => ae < bs,
  meets: (as, ae, bs) => ae === bs,
  overlaps: (as, ae, bs, be) => as < bs && bs < ae && ae < be,
  starts: (as, ae, bs, be) => as === bs && ae < be,
  during: (as, ae, bs, be) => bs < as && ae < be,
  finishes: (as, ae, bs, be) => bs < as && ae === be,
  equals: (as, ae, bs, be) => as === bs && ae === be,
  finishedBy: (as, ae, bs, be) => as < bs && ae === be,
  contains: (as, ae, bs, be) => as < bs && be < ae,
  startedBy: (as, ae, bs, be) => as === bs && be < ae,
  overlappedBy: (as, ae, bs, be) => bs < as && as < be && be < ae,
  metBy: (as, ae, bs, be) => be === as,
  after: (as, ae, bs, be) => be < as,
};

test("property: exactly one Allen relation holds, and the reverse pair gives its converse", async () => {
  const n = (d: PD) => EPOCH.until(d, { largestUnit: "day" }).days;
  await fc.assert(
    fc.property(intervalArb, intervalArb, (a, b) => {
      const holding = (Object.keys(ALLEN) as AllenRelation[]).filter((r) =>
        ALLEN[r](n(a.start), n(a.end), n(b.start), n(b.end)),
      );
      assert.equal(holding.length, 1, `${a} vs ${b}: ${holding.join(",")}`);
      const only = holding[0]!;
      const rel = a.relation(b);
      assert.equal(rel, only);
      assert.equal(b.relation(a), CONVERSE[rel]);
      // agreement with the boolean predicates
      const shares = !["before", "after", "meets", "metBy"].includes(rel);
      assert.equal(a.overlaps(b), shares);
      assert.equal(a.intersection(b) !== null, shares);
      assert.equal(a.abuts(b), rel === "meets" || rel === "metBy");
      assert.equal(a.encloses(b), ["contains", "startedBy", "finishedBy", "equals"].includes(rel));
    }),
  );
});

const WEEKDAYS: Weekday[] = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
const ints = (min: number, max: number, nonZero = false) =>
  fc.uniqueArray(
    fc.integer({ min, max }).filter((v) => !nonZero || v !== 0),
    { minLength: 1, maxLength: 4 },
  );
const weekdayArb = fc.oneof(
  fc.constantFrom(...WEEKDAYS),
  fc.record({
    weekday: fc.constantFrom(...WEEKDAYS),
    nth: fc.integer({ min: -5, max: 5 }).filter((v) => v !== 0),
  }, { noNullPrototype: true }),
);
const ruleArb = fc.record(
  {
    freq: fc.constantFrom("yearly", "monthly", "weekly", "daily", "hourly", "minutely", "secondly"),
    interval: fc.integer({ min: 1, max: 30 }),
    count: fc.integer({ min: 0, max: 500 }),
    until: fc.integer({ min: 0, max: 4000 }).map(day),
    byMonth: ints(1, 12),
    byWeekNo: ints(-53, 53, true),
    byYearDay: ints(-366, 366, true),
    byMonthDay: ints(-31, 31, true),
    byWeekday: fc.array(weekdayArb, { minLength: 1, maxLength: 4 }),
    byHour: ints(0, 23),
    byMinute: ints(0, 59),
    bySecond: ints(0, 59),
    bySetPos: ints(-366, 366, true),
    weekStart: fc.constantFrom(...WEEKDAYS),
  },
  { requiredKeys: ["freq"], noNullPrototype: true },
);

test("property: ruleFromString(formatRule(rule)) round-trips every RRULE part", async () => {
  await fc.assert(
    fc.property(ruleArb, (parts) => {
      const rule = { ...parts, start: EPOCH } as RecurRule<PD>;
      const text = formatRule(rule);
      const back = ruleFromString(text, EPOCH);
      // the text is a fixed point
      assert.equal(formatRule(back), text);
      // and nothing was lost: every part comes back with the same value
      // (INTERVAL=1 and WKST=MO are the defaults and are not written)
      const expected: Record<string, unknown> = { ...rule };
      if (expected["interval"] === 1) delete expected["interval"];
      if (expected["weekStart"] === "MO") delete expected["weekStart"];
      const { until: untilBack, start: startBack, ...restBack } = back;
      const { until, start, ...rest } = expected as unknown as RecurRule<PD>;
      assert.deepEqual(restBack, rest);
      assert.equal(String(startBack), String(start));
      assert.equal(untilBack === undefined ? undefined : String(untilBack), until === undefined ? undefined : String(until));
    }),
  );
});
