import type { Temporal } from "temporal-polyfill";
import type { TemporalPoint } from "./types.js";
import { cmp, kindOf } from "./internal.js";
import { Interval } from "./interval.js";
import { getTemporal } from "./temporal.js";

/**
 * A normalized set of intervals — sorted, with overlapping and abutting spans
 * merged into maximal disjoint pieces. Supports the set operations you need for
 * availability / free-busy work: union, intersection, difference, and gaps.
 */
export class IntervalSet<T extends TemporalPoint = TemporalPoint> implements Iterable<Interval<T>> {
  /** The normalized (sorted, merged, disjoint) intervals. */
  readonly intervals: readonly Interval<T>[];

  private constructor(intervals: Interval<T>[]) {
    this.intervals = intervals;
  }

  /** Build a normalized set from arbitrary intervals (empty spans dropped). */
  static from<T extends TemporalPoint>(intervals: Iterable<Interval<T>>): IntervalSet<T> {
    const list = [...intervals].filter((iv) => !iv.isEmpty);
    list.sort((a, b) => cmp(a.start, b.start) || cmp(a.end, b.end));
    const merged: Interval<T>[] = [];
    for (const iv of list) {
      const last = merged[merged.length - 1];
      if (last && cmp(iv.start, last.end) <= 0) {
        // overlap or abut → extend
        if (cmp(iv.end, last.end) > 0) merged[merged.length - 1] = new Interval(last.start, iv.end);
      } else {
        merged.push(iv);
      }
    }
    return new IntervalSet(merged);
  }

  /** The empty set. */
  static empty<T extends TemporalPoint>(): IntervalSet<T> {
    return new IntervalSet<T>([]);
  }

  /** True when the set covers nothing. */
  get isEmpty(): boolean {
    return this.intervals.length === 0;
  }

  /** Iterate the intervals in order. */
  [Symbol.iterator](): Iterator<Interval<T>> {
    return this.intervals[Symbol.iterator]();
  }

  /** Whether a point lies within any interval of the set. */
  contains(point: T): boolean {
    // Binary search for the last interval that starts at or before `point`;
    // the intervals are sorted and disjoint, so it is the only candidate.
    const list = this.intervals;
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (cmp(list[mid]!.start, point) <= 0) lo = mid + 1;
      else hi = mid;
    }
    return lo > 0 && cmp(point, list[lo - 1]!.end) < 0;
  }

  /** Union with another set (or intervals). */
  union(other: IntervalSet<T> | Iterable<Interval<T>>): IntervalSet<T> {
    const others = other instanceof IntervalSet ? other.intervals : [...other];
    return IntervalSet.from([...this.intervals, ...others]);
  }

  /** Intersection: the spans covered by both sets. */
  intersection(other: IntervalSet<T>): IntervalSet<T> {
    // Both lists are sorted and disjoint, so one pass with two cursors finds
    // every overlap: after comparing a pair, the one that ends first is done.
    const as = this.intervals;
    const bs = other.intervals;
    const out: Interval<T>[] = [];
    let i = 0;
    let j = 0;
    while (i < as.length && j < bs.length) {
      const a = as[i]!;
      const b = bs[j]!;
      const hit = a.intersection(b);
      if (hit) out.push(hit);
      if (cmp(a.end, b.end) <= 0) i++;
      else j++;
    }
    return IntervalSet.from(out);
  }

  /** Difference: the parts of this set not covered by `other` (free = work − busy). */
  difference(other: IntervalSet<T>): IntervalSet<T> {
    const bs = other.intervals;
    const out: Interval<T>[] = [];
    let j = 0; // first interval of `other` that ends after the current `a` starts
    for (const a of this.intervals) {
      while (j < bs.length && cmp(bs[j]!.end, a.start) <= 0) j++;
      let from: T | undefined = a.start; // start of the piece of `a` not yet covered
      for (let k = j; k < bs.length; k++) {
        const b = bs[k]!;
        if (cmp(b.start, a.end) >= 0) break; // b (sorted) is past a
        if (cmp(from, b.start) < 0) out.push(new Interval(from, b.start));
        if (cmp(b.end, a.end) >= 0) {
          from = undefined; // b covers the rest of a
          break;
        }
        from = b.end;
      }
      if (from !== undefined) out.push(new Interval(from, a.end));
    }
    return IntervalSet.from(out);
  }

  /**
   * Gaps between covered spans. With `within`, returns the complement inside
   * that bounding interval (including leading/trailing gaps); without it,
   * returns only the interior gaps between consecutive intervals.
   */
  gaps(within?: Interval<T>): IntervalSet<T> {
    if (within) return IntervalSet.from([within]).difference(this);
    const out: Interval<T>[] = [];
    for (let i = 1; i < this.intervals.length; i++) {
      const prev = this.intervals[i - 1]!;
      const cur = this.intervals[i]!;
      if (cmp(prev.end, cur.start) < 0) out.push(new Interval(prev.end, cur.start));
    }
    return new IntervalSet(out);
  }

  /**
   * Total covered duration, summed across all intervals. Time-bearing sets sum
   * in hours; date sets in days (so the single-unit sums combine without a
   * calendar reference).
   */
  totalDuration(): Temporal.Duration {
    const T = getTemporal();
    if (this.intervals.length === 0) return T.Duration.from({ seconds: 0 });
    const k = kindOf(this.intervals[0]!.start);
    const largestUnit = k === "date" || k === "yearmonth" ? "day" : "hour";
    let total = T.Duration.from({ seconds: 0 });
    for (const iv of this.intervals) {
      total = total.add(iv.toDuration({ largestUnit } as never));
    }
    return total;
  }

  toString(): string {
    return this.intervals.map((iv) => iv.toString()).join(", ");
  }
}

/**
 * Every pair of overlapping intervals in a collection (half-open; abutting
 * intervals do not conflict). Detection only — deciding what to *do* about a
 * clash (reject / bump / waitlist) is a product policy left to the caller.
 * Runs in O(n log n + k) via a start-ordered sweep.
 *
 * ```ts
 * for (const [a, b] of conflicts(bookings)) warn(`${a} clashes with ${b}`);
 * ```
 */
export function conflicts<T extends TemporalPoint>(
  intervals: Interval<T>[],
): [Interval<T>, Interval<T>][] {
  const sorted = intervals
    .filter((iv) => !iv.isEmpty)
    .sort((a, b) => cmp(a.start, b.start) || cmp(a.end, b.end));
  const out: [Interval<T>, Interval<T>][] = [];
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      // sorted by start, so once j starts at/after i ends, no later j overlaps i.
      if (cmp(sorted[j]!.start, sorted[i]!.end) >= 0) break;
      out.push([sorted[i]!, sorted[j]!]);
    }
  }
  return out;
}
