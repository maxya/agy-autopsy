/**
 * Shared types for agy-autopsy.
 *
 * Five log classes (see Implementation Guide §4.2): the conversation
 * itself, two model-backed safety monitors that run before tool calls,
 * compaction re-processing (signature unconfirmed — see classify.ts),
 * and an explicit `unclassified` bucket so nothing is silently dropped.
 */

export type LogClass =
  | "conversation"
  | "sir_flash_lite"
  | "severe_internal_risks_agy"
  | "compaction"
  | "unclassified";

/** One attributed model request extracted from a log line. */
export interface ClassifiedCall {
  cls: LogClass;
  /** When the call happened (line timestamp, or the file's mtime). */
  timestamp: Date;
  /** Characters sent, when the log carries a count; otherwise null (never estimated). */
  chars: number | null;
  /**
   * Safety-review verdict for severe_internal_risks_agy calls:
   * true = triggered, false = cleared (a false positive from the user's
   * point of view), null = no verdict line seen (excluded from the
   * false-positive rate denominator).
   */
  triggered: boolean | null;
  /** Basename of the log file the call came from. */
  file: string;
}

/** A safety pre-check HTTP 429 / RESOURCE_EXHAUSTED event. */
export interface Http429Event {
  timestamp: Date;
  /** True when the event is attributable to the sir_flash_lite pre-check. */
  isPreCheck: boolean;
}

/** One 5-hour window where pre-check 429s lined up with stage-3 reviews. */
export interface Episode {
  windowStart: Date;
  preCheck429s: number;
  reviews: number;
  /** reviews / preCheck429s */
  ratio: number;
}

export interface ClassTotals {
  calls: number;
  /** Share of total model requests, percent with one decimal (e.g. 55.1). */
  share: number;
  /** Summed character count, or null when no call in the class carried one. */
  chars: number | null;
}

export interface Stage3Reviews {
  /** Total severe_internal_risks_agy calls. */
  total: number;
  triggeredTrue: number;
  triggeredFalse: number;
  /** Calls with no verdict line; excluded from the rate denominator. */
  unknown: number;
  /** triggered=false / (triggered=true + triggered=false), percent; null when no verdicts. */
  falsePositiveRate: number | null;
}

/** The aggregate receipt data both the text and JSON renderers consume. */
export interface Receipt {
  logRange: { start: Date | null; end: Date | null };
  /** agy versions seen in the logs, sorted ascending; empty when none carry one. */
  versions: string[];
  totalModelRequests: number;
  classes: Record<LogClass, ClassTotals>;
  /** (sir_flash_lite + severe_internal_risks_agy) / total, percent. */
  monitorShare: number;
  stage3Reviews: Stage3Reviews;
  /** 429 episodes (§4.3), sorted by window start. */
  episodes: Episode[];
  reference: string;
}
