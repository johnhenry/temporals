// Micro-benchmarks for the two hot paths: `recur` expansion and `IntervalSet` algebra.
//
//   npm run bench        # builds first, then runs
//
// Imports the built package by name, like the examples, so it needs `npm run build`.
// Not part of CI: the numbers depend on the machine and are only comparable between
// runs on the same one.
import { performance } from "node:perf_hooks";
import { Interval, IntervalSet, recur } from "@johnhenry/temporals";

// The runtime's own Temporal where there is one (Node 26+), else the polyfill.
const native = globalThis.Temporal !== undefined;
const Temporal = native ? globalThis.Temporal : (await import("temporal-polyfill")).Temporal;

const ROUNDS = 7;
const N = 10_000;

/** Run `fn` once to warm up, then ROUNDS times; return the median wall time in ms. */
function measure(fn) {
  fn();
  const times = [];
  for (let i = 0; i < ROUNDS; i++) {
    const t0 = performance.now();
    fn();
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  return times[Math.floor(times.length / 2)];
}

const rows = [];
function bench(name, items, fn) {
  const ms = measure(fn);
  rows.push({ name, items, ms });
}

// --- recur -----------------------------------------------------------------

const date = Temporal.PlainDate.from("2026-01-01");
const dateTime = Temporal.PlainDateTime.from("2026-01-01T09:00:00");
const zoned = Temporal.ZonedDateTime.from("2026-01-01T09:00:00[America/New_York]");

function expand(rule) {
  let n = 0;
  for (const _ of recur(rule)) n++;
  if (n !== rule.count) throw new Error(`expected ${rule.count} occurrences, got ${n}`);
}

bench("recur: daily, PlainDate", N, () => expand({ start: date, freq: "daily", count: N }));
bench("recur: weekly on MO/WE/FR, PlainDate", N, () =>
  expand({ start: date, freq: "weekly", byWeekday: ["MO", "WE", "FR"], count: N }),
);
bench("recur: monthly, 2nd Tuesday, PlainDate", N, () =>
  expand({ start: date, freq: "monthly", byWeekday: [{ weekday: "TU", nth: 2 }], count: N }),
);
bench("recur: yearly, last Friday of the year, PlainDate", 1_000, () =>
  expand({ start: date, freq: "yearly", byWeekday: [{ weekday: "FR", nth: -1 }], count: 1_000 }),
);
bench("recur: daily at 09:00 and 17:00, ZonedDateTime", N, () =>
  expand({ start: zoned, freq: "daily", byHour: [9, 17], count: N }),
);
bench("recur: every 15 minutes, PlainDateTime", N, () =>
  expand({ start: dateTime, freq: "minutely", interval: 15, count: N }),
);

// --- IntervalSet -----------------------------------------------------------

// N disjoint two-day intervals, three days apart: [0,2) [3,5) [6,8) ...
// `b` is the same pattern shifted by one day, so every interval of `a` overlaps
// one of `b` and none coincide.
function intervals(offsetDays) {
  const out = [];
  for (let i = 0; i < N; i++) {
    const start = date.add({ days: i * 3 + offsetDays });
    out.push(new Interval(start, start.add({ days: 2 })));
  }
  return out;
}
// A fixed shuffle (multiplicative step coprime with N), so `from` has to sort.
function shuffled(list) {
  const out = new Array(list.length);
  for (let i = 0; i < list.length; i++) out[i] = list[(i * 7919) % list.length];
  return out;
}

const listA = shuffled(intervals(0));
const a = IntervalSet.from(listA);
const b = IntervalSet.from(intervals(1));
if (a.intervals.length !== N || b.intervals.length !== N) throw new Error("fixture is not N disjoint intervals");
const span = new Interval(date, date.add({ days: N * 3 }));
const probes = [];
for (let i = 0; i < N; i++) probes.push(date.add({ days: (i * 7919) % (N * 3) }));

bench("IntervalSet.from: unsorted intervals", N, () => IntervalSet.from(listA));
bench("IntervalSet: union", N, () => a.union(b));
bench("IntervalSet: intersection", N, () => a.intersection(b));
bench("IntervalSet: difference", N, () => a.difference(b));
bench("IntervalSet: gaps within a span", N, () => a.gaps(span));
bench("IntervalSet: contains, point lookups", N, () => {
  let hits = 0;
  for (const p of probes) if (a.contains(p)) hits++;
  return hits;
});

// --- report ----------------------------------------------------------------

const temporalLabel = native ? "native Temporal" : "temporal-polyfill";
console.log(`node ${process.version}, ${temporalLabel}, median of ${ROUNDS} runs\n`);
console.log("| Benchmark | Items | Median | Per item |");
console.log("| --- | ---: | ---: | ---: |");
for (const { name, items, ms } of rows) {
  const perItem = (ms * 1000) / items;
  console.log(`| ${name} | ${items.toLocaleString("en-US")} | ${ms.toFixed(1)} ms | ${perItem.toFixed(2)} µs |`);
}
