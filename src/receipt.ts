/**
 * Receipt renderers (Implementation Guide §4.5/§4.6).
 *
 * Text and JSON are rendered from the same aggregate object so the two
 * can never disagree. Privacy rule (§4.6): counts and character totals
 * only — no log content, no `reason` fields, no trajectory text ever
 * reaches this module.
 */
import { COMPACTION_SIGNATURE_CONFIRMED } from "./classify.js";
import type { Receipt } from "./types.js";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function formatNumber(n: number): string {
  return n.toLocaleString("en-US");
}

/** 111000000 -> "111M", 91400000 -> "91.4M", 12345 -> "12.3K", 999 -> "999". */
export function formatChars(chars: number): string {
  if (chars >= 1_000_000) {
    const v = chars / 1_000_000;
    return `${v >= 100 ? Math.round(v).toString() : trimDecimal(v)}M`;
  }
  if (chars >= 1_000) return `${trimDecimal(chars / 1_000)}K`;
  return chars.toString();
}

function trimDecimal(v: number): string {
  const s = v.toFixed(1);
  return s.endsWith(".0") ? s.slice(0, -2) : s;
}

function fmtPct(n: number): string {
  return `${n.toFixed(1)}%`;
}

function formatRange(start: Date | null, end: Date | null): string {
  if (!start || !end) return "logs with unknown dates";
  const s = `${MONTHS[start.getUTCMonth()]} ${start.getUTCDate()}`;
  const e = `${MONTHS[end.getUTCMonth()]} ${end.getUTCDate()}`;
  if (start.getTime() === end.getTime() || s === e && start.getUTCFullYear() === end.getUTCFullYear()) {
    return `${s}, ${start.getUTCFullYear()}`;
  }
  const sameYear = start.getUTCFullYear() === end.getUTCFullYear();
  return sameYear
    ? `${s}–${e}, ${start.getUTCFullYear()}`
    : `${s}, ${start.getUTCFullYear()}–${e}, ${end.getUTCFullYear()}`;
}

function versionSuffix(versions: string[]): string {
  if (versions.length === 0) return "";
  if (versions.length === 1) return ` (agy ${versions[0]})`;
  return ` (agy ${versions[0]}–${versions[versions.length - 1]})`;
}

function classLine(label: string, calls: number, share: number, chars: number | null): string {
  const head = `  ${label.padEnd(37)} ${formatNumber(calls)} calls (${fmtPct(share)})`;
  return chars !== null && calls > 0 ? `${head} — ${formatChars(chars)} chars` : head;
}

export function formatTextReceipt(receipt: Receipt): string {
  const c = receipt.classes;
  const lines: string[] = [];

  lines.push(
    `Antigravity quota autopsy — logs ${formatRange(receipt.logRange.start, receipt.logRange.end)}${versionSuffix(receipt.versions)}`,
    `Model requests: ${formatNumber(receipt.totalModelRequests)}`,
    classLine("conversation:", c.conversation.calls, c.conversation.share, c.conversation.chars),
    classLine(
      "sir_flash_lite (pre-check):",
      c.sir_flash_lite.calls,
      c.sir_flash_lite.share,
      c.sir_flash_lite.chars,
    ),
    classLine(
      "severe_internal_risks_agy (review):",
      c.severe_internal_risks_agy.calls,
      c.severe_internal_risks_agy.share,
      c.severe_internal_risks_agy.chars,
    ),
  );

  if (!COMPACTION_SIGNATURE_CONFIRMED && c.compaction.calls === 0) {
    lines.push("  compaction re-processing: not detected");
  } else {
    lines.push(
      classLine(
        "compaction re-processing:",
        c.compaction.calls,
        c.compaction.share,
        c.compaction.chars,
      ),
    );
  }

  lines.push(
    classLine("unclassified:", c.unclassified.calls, c.unclassified.share, c.unclassified.chars),
    `Safety-monitor share of model requests: ${fmtPct(receipt.monitorShare)}`,
  );

  const s3 = receipt.stage3Reviews;
  if (s3.falsePositiveRate === null) {
    lines.push(`Stage-3 reviews: ${formatNumber(s3.total)} — no verdicts recorded`);
  } else {
    const denom = s3.triggeredTrue + s3.triggeredFalse;
    lines.push(
      `Stage-3 reviews: ${formatNumber(s3.total)} — triggered=false (false positive): ` +
        `${formatNumber(s3.triggeredFalse)}/${formatNumber(denom)} (${fmtPct(s3.falsePositiveRate)})`,
    );
  }

  if (receipt.episodes.length === 0) {
    lines.push("429 episodes: none detected");
  } else if (receipt.episodes.length === 1) {
    const ep = receipt.episodes[0];
    lines.push(
      `429 episodes: 1 window with ${formatNumber(ep.preCheck429s)} pre-check 429s → ${formatNumber(ep.reviews)} reviews`,
    );
  } else {
    const worst = receipt.episodes.reduce((a, b) => (b.reviews > a.reviews ? b : a));
    lines.push(
      `429 episodes: ${receipt.episodes.length} windows; worst window has ` +
        `${formatNumber(worst.preCheck429s)} pre-check 429s → ${formatNumber(worst.reviews)} reviews`,
    );
  }

  lines.push(`Reference: ${receipt.reference}`);
  return lines.join("\n") + "\n";
}

export interface JsonReceipt {
  logRange: { start: string | null; end: string | null };
  totalModelRequests: number;
  classes: Receipt["classes"];
  monitorShare: number;
  stage3Reviews: Receipt["stage3Reviews"];
  episodes: { windowStart: string; preCheck429s: number; reviews: number; ratio: number }[];
  reference: string;
}

export function toJsonReceipt(receipt: Receipt): JsonReceipt {
  return {
    logRange: {
      start: receipt.logRange.start?.toISOString() ?? null,
      end: receipt.logRange.end?.toISOString() ?? null,
    },
    totalModelRequests: receipt.totalModelRequests,
    classes: receipt.classes,
    monitorShare: receipt.monitorShare,
    stage3Reviews: receipt.stage3Reviews,
    episodes: receipt.episodes.map((e) => ({
      windowStart: e.windowStart.toISOString(),
      preCheck429s: e.preCheck429s,
      reviews: e.reviews,
      ratio: Math.round(e.ratio * 100) / 100,
    })),
    reference: receipt.reference,
  };
}

export function formatJsonReceipt(receipt: Receipt): string {
  return JSON.stringify(toJsonReceipt(receipt), null, 2) + "\n";
}
