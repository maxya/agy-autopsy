/**
 * Aggregation — pure (Implementation Guide §4.3/§4.4).
 *
 * Takes classified calls plus 429 events and produces the Receipt both
 * renderers consume. Derived numbers:
 * - Safety-monitor share = (sir_flash_lite + severe calls) / total.
 * - False-positive rate = triggered=false / (triggered=true + false)
 *   over stage-3 (severe_internal_risks_agy) verdicts; null when the
 *   denominator is 0 (rendered as "no verdicts recorded", never 0%).
 * - 429 episodes: fixed 5-hour windows aligned to UTC day boundaries
 *   (00/05/10/15/20 UTC). A window with both pre-check 429s and
 *   stage-3 reviews is an episode; `ratio` = reviews / 429s.
 */
import type {
  ClassifiedCall,
  Episode,
  Http429Event,
  LogClass,
  Receipt,
} from "./types.js";

export const DRAIN_THRESHOLD_PERCENT = 25;
export const REFERENCE_URL =
  "https://github.com/google-antigravity/antigravity-cli/issues/1886";

const CLASSES: LogClass[] = [
  "conversation",
  "sir_flash_lite",
  "severe_internal_risks_agy",
  "compaction",
  "unclassified",
];

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** Start of the fixed 5-hour UTC window containing `ts`. */
export function fiveHourWindowStart(ts: Date): Date {
  const start = new Date(Date.UTC(ts.getUTCFullYear(), ts.getUTCMonth(), ts.getUTCDate()));
  start.setUTCHours(Math.floor(ts.getUTCHours() / 5) * 5);
  return start;
}

export function detectEpisodes(calls: ClassifiedCall[], events429: Http429Event[]): Episode[] {
  const preChecks = events429.filter((e) => e.isPreCheck);
  if (preChecks.length === 0) return [];

  const byWindow = new Map<number, { windowStart: Date; preCheck429s: number; reviews: number }>();
  const bucket = (ts: Date) => {
    const windowStart = fiveHourWindowStart(ts);
    const key = windowStart.getTime();
    let b = byWindow.get(key);
    if (!b) {
      b = { windowStart, preCheck429s: 0, reviews: 0 };
      byWindow.set(key, b);
    }
    return b;
  };

  for (const e of preChecks) bucket(e.timestamp).preCheck429s++;
  for (const c of calls) {
    if (c.cls !== "severe_internal_risks_agy") continue;
    const b = byWindow.get(fiveHourWindowStart(c.timestamp).getTime());
    if (b) b.reviews++;
  }

  return [...byWindow.values()]
    .filter((b) => b.preCheck429s > 0 && b.reviews > 0)
    .sort((a, b) => a.windowStart.getTime() - b.windowStart.getTime())
    .map((b) => ({
      windowStart: b.windowStart,
      preCheck429s: b.preCheck429s,
      reviews: b.reviews,
      ratio: b.reviews / b.preCheck429s,
    }));
}

export interface AggregateMeta {
  logRange: { start: Date | null; end: Date | null };
  versions: string[];
}

export function aggregate(
  calls: ClassifiedCall[],
  events429: Http429Event[],
  meta: AggregateMeta,
): Receipt {
  const total = calls.length;

  const classes = {} as Receipt["classes"];
  for (const cls of CLASSES) {
    const ofClass = calls.filter((c) => c.cls === cls);
    const anyChars = ofClass.some((c) => c.chars !== null);
    classes[cls] = {
      calls: ofClass.length,
      share: total > 0 ? round1((ofClass.length / total) * 100) : 0,
      chars: anyChars ? ofClass.reduce((sum, c) => sum + (c.chars ?? 0), 0) : null,
    };
  }

  const severe = calls.filter((c) => c.cls === "severe_internal_risks_agy");
  const triggeredTrue = severe.filter((c) => c.triggered === true).length;
  const triggeredFalse = severe.filter((c) => c.triggered === false).length;
  const verdictDenominator = triggeredTrue + triggeredFalse;

  return {
    logRange: meta.logRange,
    versions: meta.versions,
    totalModelRequests: total,
    classes,
    monitorShare:
      total > 0
        ? round1(
            ((classes["sir_flash_lite"].calls + classes["severe_internal_risks_agy"].calls) /
              total) *
              100,
          )
        : 0,
    stage3Reviews: {
      total: severe.length,
      triggeredTrue,
      triggeredFalse,
      unknown: severe.length - verdictDenominator,
      falsePositiveRate:
        verdictDenominator > 0 ? round1((triggeredFalse / verdictDenominator) * 100) : null,
    },
    episodes: detectEpisodes(calls, events429),
    reference: REFERENCE_URL,
  };
}

/** True when the receipt should exit 2 (monitor share ≥ 25%). */
export function isDrainDetected(receipt: Receipt): boolean {
  return receipt.totalModelRequests > 0 && receipt.monitorShare >= DRAIN_THRESHOLD_PERCENT;
}
