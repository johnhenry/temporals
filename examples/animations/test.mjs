import { test } from "node:test";
import assert from "node:assert/strict";
import { dstScene, fallBack, springForward } from "./dst-data.mjs";

const wall = (points) => points.map((z) => z.toPlainDateTime().toString().slice(5, 16));

test("spring forward: 02:00-03:00 is skipped", () => {
  const s = springForward;
  assert.equal(s.kind, "gap");
  assert.equal(s.shiftHours, 1);
  assert.equal(s.transition.toString(), "2026-03-08T03:00:00-04:00[America/New_York]");
  assert.deepEqual([String(s.wall.from), String(s.wall.to)], ["02:00:00", "03:00:00"]);
  assert.deepEqual(wall(s.hourly), ["03-08T00:00", "03-08T01:00", "03-08T03:00", "03-08T04:00", "03-08T05:00", "03-08T06:00"]);
});

test("spring forward: a daily 02:30 moves to 03:30 under fire and is dropped under skip", () => {
  assert.equal(String(springForward.at), "02:30:00");
  assert.deepEqual(wall(springForward.daily.fire), ["03-07T02:30", "03-08T03:30", "03-09T02:30"]);
  assert.deepEqual(wall(springForward.daily.skip), ["03-07T02:30", "03-09T02:30"]);
});

test("fall back: 01:00 happens twice, an hour apart", () => {
  const s = fallBack;
  assert.equal(s.kind, "overlap");
  assert.equal(s.shiftHours, -1);
  assert.equal(s.transition.toString(), "2026-11-01T01:00:00-05:00[America/New_York]");
  assert.deepEqual([String(s.wall.from), String(s.wall.to)], ["01:00:00", "02:00:00"]);
  const ones = s.hourly.filter((z) => z.hour === 1);
  assert.deepEqual(ones.map((z) => z.offset), ["-04:00", "-05:00"]);
});

test("fall back: a daily 01:30 fires once, at the first or the second offset", () => {
  assert.equal(String(fallBack.at), "01:30:00");
  const offsets = (points) => points.map((z) => z.offset);
  assert.deepEqual(wall(fallBack.daily.first), ["10-31T01:30", "11-01T01:30", "11-02T01:30"]);
  assert.deepEqual(wall(fallBack.daily.second), wall(fallBack.daily.first));
  assert.deepEqual(offsets(fallBack.daily.first), ["-04:00", "-04:00", "-05:00"]);
  assert.deepEqual(offsets(fallBack.daily.second), ["-04:00", "-05:00", "-05:00"]);
});

test("a half-hour shift works, and a day without a change throws", () => {
  const s = dstScene({ timeZone: "Australia/Lord_Howe", date: "2026-10-04" });
  assert.equal(s.shiftHours, 0.5);
  assert.deepEqual([String(s.wall.from), String(s.wall.to)], ["02:00:00", "02:30:00"]);
  assert.throws(() => dstScene({ timeZone: "America/New_York", date: "2026-07-01" }), RangeError);
});
