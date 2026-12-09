import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  aggregate,
  detectEpisodes,
  fiveHourWindowStart,
  isDrainDetected,
} from "../src/aggregate.js";
import { formatChars } from "../src/receipt.js";
import type { ClassifiedCall } from "../src/types.js";

const ts = (iso: string) => new Date(iso);

function call(partial: Partial<ClassifiedCall> & Pick<ClassifiedCall, "cls">): ClassifiedCall {
  return {
    timestamp: ts("2026-11-27T09:00:00Z"),
    chars: null,
    triggered: null,
    file: "tiny-mixed.log",
    ...partial,
  };
}

describe("aggregate totals (hand-computed tiny expectations)", () => {
  it("matches the tiny fixture totals", () => {
    const calls: ClassifiedCall[] = [
      call({ cls: "conversation" }),
      call({ cls: "conversation" }),
      call({ cls: "sir_flash_lite", chars: 1000 }),
      call({ cls: "sir_flash_lite", chars: 2000 }),
      call({ cls: "severe_internal_risks_agy", chars: 5000, triggered: false }),
      call({ cls: "severe_internal_risks_agy", chars: 6000, triggered: true }),
      call({ cls: "severe_internal_risks_agy", chars: 7000 }), // no verdict -> unknown
      call({ cls: "unclassified" }),
    ];
    const receipt = aggregate(
      calls,
      [{ timestamp: ts("2026-11-27T09:04:02Z"), isPreCheck: true }],
      { logRange: { start: ts("2026-11-27T09:00:00Z"), end: ts("2026-11-27T09:09:00Z") }, versions: ["1.5.18"] },
    );

    assert.equal(receipt.totalModelRequests, 8);
    assert.deepEqual(receipt.classes.conversation, { calls: 2, share: 25.0, chars: null });
    assert.deepEqual(receipt.classes.sir_flash_lite, { calls: 2, share: 25.0, chars: 3000 });
    assert.deepEqual(receipt.classes.severe_internal_risks_agy, {
      calls: 3,
      share: 37.5,
      chars: 18000,
    });
    assert.deepEqual(receipt.classes.compaction, { calls: 0, share: 0, chars: null });
    assert.deepEqual(receipt.classes.unclassified, { calls: 1, share: 12.5, chars: null });
    assert.equal(receipt.monitorShare, 62.5);
    assert.equal(isDrainDetected(receipt), true);
    assert.deepEqual(receipt.stage3Reviews, {
      total: 3,
      triggeredTrue: 1,
      triggeredFalse: 1,
      unknown: 1,
      falsePositiveRate: 50.0,
    });
    assert.equal(receipt.episodes.length, 1);
    assert.equal(receipt.episodes[0].preCheck429s, 1);
    assert.equal(receipt.episodes[0].reviews, 3);
  });

  it("zero verdict denominator yields null rate, never 0/100", () => {
    const receipt = aggregate(
      [call({ cls: "severe_internal_risks_agy" }), call({ cls: "conversation" })],
      [],
      { logRange: { start: null, end: null }, versions: [] },
    );
    assert.equal(receipt.stage3Reviews.falsePositiveRate, null);
    assert.equal(receipt.stage3Reviews.unknown, 1);
  });

  it("drain threshold boundary: exactly 25% is a drain, below is not", () => {
    const at = (extra: number) =>
      aggregate(
        [
          call({ cls: "sir_flash_lite" }),
          ...Array.from({ length: extra }, () => call({ cls: "conversation" })),
        ],
        [],
        { logRange: { start: null, end: null }, versions: [] },
      );
    assert.equal(at(3).monitorShare, 25.0);
    assert.equal(isDrainDetected(at(3)), true);
    assert.equal(isDrainDetected(at(4)), false); // 20%
  });
});

describe("429 episode bucketing", () => {
  it("5-hour windows align to UTC day boundaries", () => {
    assert.equal(
      fiveHourWindowStart(ts("2026-12-03T04:59:00Z")).toISOString(),
      "2026-12-03T00:00:00.000Z",
    );
    assert.equal(
      fiveHourWindowStart(ts("2026-12-03T05:01:00Z")).toISOString(),
      "2026-12-03T05:00:00.000Z",
    );
  });

  it("events at 04:59 and 05:01 land in different windows (no episode)", () => {
    const episodes = detectEpisodes(
      [call({ cls: "severe_internal_risks_agy", timestamp: ts("2026-12-03T05:01:00Z") })],
      [{ timestamp: ts("2026-12-03T04:59:00Z"), isPreCheck: true }],
    );
    assert.equal(episodes.length, 0);
  });

  it("same-window 429 + review form an episode with ratio", () => {
    const episodes = detectEpisodes(
      [
        call({ cls: "severe_internal_risks_agy", timestamp: ts("2026-12-03T04:59:00Z") }),
        call({ cls: "severe_internal_risks_agy", timestamp: ts("2026-12-03T02:00:00Z") }),
        call({ cls: "conversation", timestamp: ts("2026-12-03T02:00:00Z") }),
      ],
      [
        { timestamp: ts("2026-12-03T01:00:00Z"), isPreCheck: true },
        { timestamp: ts("2026-12-03T01:30:00Z"), isPreCheck: false }, // ignored
      ],
    );
    assert.equal(episodes.length, 1);
    assert.equal(episodes[0].preCheck429s, 1);
    assert.equal(episodes[0].reviews, 2);
    assert.equal(episodes[0].ratio, 2);
  });
});

describe("formatChars", () => {
  it("human suffixes match the guide examples", () => {
    assert.equal(formatChars(111_000_000), "111M");
    assert.equal(formatChars(91_400_000), "91.4M");
    assert.equal(formatChars(12_345), "12.3K");
    assert.equal(formatChars(999), "999");
  });
});
