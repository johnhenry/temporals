import { test } from "node:test";
import assert from "node:assert/strict";
import "temporal-polyfill/global";
import { Temporal } from "temporal-polyfill";
import { Interval, IntervalSet } from "../src/index.js";

const D = (n: number) => Temporal.PlainDate.from(`2026-01-0${n}`);
const iv = (a: number, b: number) => new Interval(D(a), D(b));
const strs = (set: IntervalSet) => set.intervals.map((i) => i.toString());

test("IntervalSet.from merges overlapping and abutting intervals", () => {
  assert.deepEqual(strs(IntervalSet.from([iv(1, 3), iv(2, 5), iv(6, 8)])), [
    "2026-01-01/2026-01-05",
    "2026-01-06/2026-01-08",
  ]);
  // abutting [1,2)+[2,4) merge into [1,4)
  assert.deepEqual(strs(IntervalSet.from([iv(1, 2), iv(2, 4)])), ["2026-01-01/2026-01-04"]);
});

test("IntervalSet union / intersection / difference", () => {
  const a = IntervalSet.from([iv(1, 5), iv(6, 8)]);
  const b = IntervalSet.from([iv(2, 7)]);
  assert.deepEqual(strs(a.union(b)), ["2026-01-01/2026-01-08"]);
  assert.deepEqual(strs(a.intersection(b)), ["2026-01-02/2026-01-05", "2026-01-06/2026-01-07"]);
  assert.deepEqual(strs(a.difference(b)), ["2026-01-01/2026-01-02", "2026-01-07/2026-01-08"]);
});

test("IntervalSet gaps (interior and within a bound)", () => {
  const a = IntervalSet.from([iv(1, 3), iv(6, 8)]);
  assert.deepEqual(strs(a.gaps()), ["2026-01-03/2026-01-06"]);
  assert.deepEqual(strs(a.gaps(iv(1, 9))), ["2026-01-03/2026-01-06", "2026-01-08/2026-01-09"]);
});

test("free = work − busy (availability)", () => {
  const work = IntervalSet.from([iv(1, 6)]);
  const busy = IntervalSet.from([iv(2, 3), iv(4, 5)]);
  assert.deepEqual(strs(work.difference(busy)), [
    "2026-01-01/2026-01-02",
    "2026-01-03/2026-01-04",
    "2026-01-05/2026-01-06",
  ]);
});

test("Allen relations", () => {
  assert.equal(iv(1, 3).relation(iv(3, 5)), "meets");
  assert.equal(iv(1, 5).relation(iv(2, 3)), "contains");
  assert.equal(iv(2, 3).relation(iv(1, 5)), "during");
  assert.equal(iv(1, 3).relation(iv(2, 5)), "overlaps");
  assert.equal(iv(1, 3).relation(iv(1, 5)), "starts");
  assert.equal(iv(3, 5).relation(iv(1, 5)), "finishes");
  assert.equal(iv(1, 5).relation(iv(1, 5)), "equals");
  assert.equal(iv(1, 2).relation(iv(4, 5)), "before");
});

test("IntervalSet totalDuration (hours for zoned)", () => {
  const Z = (s: string) => Temporal.ZonedDateTime.from(`${s}[America/New_York]`);
  const set = IntervalSet.from([
    new Interval(Z("2026-01-02T09:00"), Z("2026-01-02T17:00")),
    new Interval(Z("2026-01-03T09:00"), Z("2026-01-03T13:00")),
  ]);
  assert.equal(set.totalDuration().hours, 12);
});

test("IntervalSet: set operations on thousands of intervals match the closed form", () => {
  // a = [0,2) [3,5) [6,8) ...; b is the same pattern one day later, so every
  // result has a known shape. Before the single-pass rewrite, intersection and
  // difference compared every pair (seconds at this size).
  const N = 3000;
  const day0 = Temporal.PlainDate.from("2026-01-01");
  const at = (n: number) => day0.add({ days: n });
  const make = (offset: number) =>
    Array.from({ length: N }, (_, i) => new Interval(at(i * 3 + offset), at(i * 3 + offset + 2)));
  const a = IntervalSet.from(make(0).reverse());
  const b = IntervalSet.from(make(1));
  const expectPattern = (set: IntervalSet<Temporal.PlainDate>, startOffset: number, endOffset: number, count: number) => {
    assert.equal(set.intervals.length, count);
    set.intervals.forEach((iv, i) => {
      assert.equal(iv.start.equals(at(i * 3 + startOffset)), true, `start of interval ${i}`);
      assert.equal(iv.end.equals(at(i * 3 + endOffset)), true, `end of interval ${i}`);
    });
  };

  expectPattern(a, 0, 2, N);
  expectPattern(a.intersection(b), 1, 2, N);
  expectPattern(b.intersection(a), 1, 2, N);
  expectPattern(a.difference(b), 0, 1, N);
  expectPattern(b.difference(a), 2, 3, N);
  expectPattern(a.gaps(), 2, 3, N - 1);
  expectPattern(a.gaps(new Interval(at(0), at(N * 3))), 2, 3, N);

  const union = a.union(b);
  assert.equal(union.intervals.length, 1);
  assert.equal(union.intervals[0]!.toString(), new Interval(at(0), at(N * 3)).toString());

  // One interval of `other` spanning many of this set's, and the reverse.
  const wide = IntervalSet.from([new Interval(at(3), at(3 * N - 2))]);
  assert.equal(
    a.difference(wide).toString(),
    `${new Interval(at(0), at(2))}, ${new Interval(at(3 * N - 2), at(3 * N - 1))}`,
  );
  const inside = wide.intersection(a);
  assert.equal(inside.intervals.length, N - 1);
  assert.equal(inside.intervals[0]!.toString(), new Interval(at(3), at(5)).toString());
  assert.equal(inside.intervals[N - 2]!.toString(), new Interval(at(3 * N - 3), at(3 * N - 2)).toString());
  expectPattern(wide.difference(a), 5, 6, N - 2);

  for (let i = 0; i < N; i += 97) {
    assert.equal(a.contains(at(i * 3)), true, "start is inside");
    assert.equal(a.contains(at(i * 3 + 1)), true, "middle is inside");
    assert.equal(a.contains(at(i * 3 + 2)), false, "end is outside");
  }
  assert.equal(a.contains(at(-1)), false);
  assert.equal(a.contains(at(N * 3)), false);
  assert.equal(IntervalSet.empty<Temporal.PlainDate>().contains(at(0)), false);
});
