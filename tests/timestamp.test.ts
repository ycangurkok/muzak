import test from "node:test";
import assert from "node:assert/strict";
import { formatTimestamp, parseSeekTimestamp } from "../src/music/timestamp.js";
import { MusicError } from "../src/types/music.js";

test("parseSeekTimestamp parses valid MM:SS timestamps to exact milliseconds", () => {
  const fourMinutes = 240_000;
  assert.equal(parseSeekTimestamp("0:00", fourMinutes), 0);
  assert.equal(parseSeekTimestamp("0:05", fourMinutes), 5_000);
  assert.equal(parseSeekTimestamp("1:30", fourMinutes), 90_000);
  assert.equal(parseSeekTimestamp("03:59", fourMinutes), 239_000);
  assert.equal(parseSeekTimestamp("  2:15  ", fourMinutes), 135_000);
});

test("parseSeekTimestamp allows HH:MM:SS only when track is longer than 1 hour", () => {
  const twoHours = 7_200_000;
  assert.equal(parseSeekTimestamp("1:05:30", twoHours), 3_930_000);
  assert.equal(parseSeekTimestamp("01:00:00", twoHours), 3_600_000);
  assert.equal(parseSeekTimestamp("0:45:10", twoHours), 2_710_000);
  // MM:SS remains valid on >1h tracks too
  assert.equal(parseSeekTimestamp("12:34", twoHours), 754_000);

  // Under or equal to 1 hour rejects HH:MM:SS
  const fiveMinutes = 300_000;
  assert.throws(
    () => parseSeekTimestamp("0:01:30", fiveMinutes),
    (err: unknown) => err instanceof MusicError && err.code === "INVALID_TIMESTAMP",
  );

  const exactlyOneHour = 3_600_000;
  assert.throws(
    () => parseSeekTimestamp("0:30:00", exactlyOneHour),
    (err: unknown) => err instanceof MusicError && err.code === "INVALID_TIMESTAMP",
  );
});

test("parseSeekTimestamp rejects malformed syntax and out-of-range values", () => {
  const duration = 210_000; // 3:30

  for (const bad of ["", "90", "1:2", "1:60", "2:99", "-1:00", "abc", "1:2:3"]) {
    assert.throws(
      () => parseSeekTimestamp(bad, duration),
      (err: unknown) => err instanceof MusicError && err.code === "INVALID_TIMESTAMP",
      `Expected INVALID_TIMESTAMP for "${bad}"`,
    );
  }

  // Invalid minutes/seconds inside HH:MM:SS on long track
  assert.throws(
    () => parseSeekTimestamp("1:60:00", 7_200_000),
    (err: unknown) => err instanceof MusicError && err.code === "INVALID_TIMESTAMP",
  );
  assert.throws(
    () => parseSeekTimestamp("1:00:60", 7_200_000),
    (err: unknown) => err instanceof MusicError && err.code === "INVALID_TIMESTAMP",
  );

  // Equal to or exceeding track duration
  assert.throws(
    () => parseSeekTimestamp("3:30", duration),
    (err: unknown) => err instanceof MusicError && err.code === "TIMESTAMP_OUT_OF_RANGE",
  );
  assert.throws(
    () => parseSeekTimestamp("4:00", duration),
    (err: unknown) => err instanceof MusicError && err.code === "TIMESTAMP_OUT_OF_RANGE",
  );
  assert.throws(
    () => parseSeekTimestamp("2:00:01", 7_200_000),
    (err: unknown) => err instanceof MusicError && err.code === "TIMESTAMP_OUT_OF_RANGE",
  );
});

test("formatTimestamp formats milliseconds consistently", () => {
  assert.equal(formatTimestamp(0), "0:00");
  assert.equal(formatTimestamp(65_000), "1:05");
  assert.equal(formatTimestamp(3_661_000), "1:01:01");
});
