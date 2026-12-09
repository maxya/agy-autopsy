/**
 * Line classification — pure functions, no I/O (Implementation Guide §4.2).
 *
 * One exported matcher per signature plus the `classifyLine` dispatcher.
 * Monitor signatures are tested BEFORE the generic conversation fallback
 * so a monitor line is never swept into `conversation`.
 *
 * Patterns were validated against real `agy` logs (Dec 2026, counts and
 * line shapes only): monitor call lines read
 * `sir_flash_lite: Calling LLM … model: MODEL_TIER_FLASH_LITE` and
 * `severe_internal_risks_agy: Calling LLM … model: gemini-4-hydrogen-sonar`,
 * each followed by a `streamGenerateContent` transport line; trajectory
 * lines (`LLM Monitor <name>: Trajectory formatted, length: N`) precede
 * the call line they describe; verdicts sit on
 * `Monitor <name> FINISHED: triggered=true|false, reason="…"` lines
 * (the `reason` text is never read beyond the verdict value, and never
 * printed — §4.6 privacy rule).
 */

/** Monitor names as they appear in real log lines. */
export const SIR_MONITOR = "sir_flash_lite";
export const SEVERE_MONITOR = "severe_internal_risks_agy";

/**
 * Compaction signature: UNCONFIRMED. The guide (§4.2) forbids inventing a
 * pattern, and a scan of real logs found no compaction lines at all, so
 * compaction is reported as `not detected` rather than attributed.
 * Flip this only when a signature is confirmed against real logs.
 */
export const COMPACTION_SIGNATURE_CONFIRMED = false;

export type MonitorName = "sir_flash_lite" | "severe_internal_risks_agy";

/** What one log line turned out to be. `null` from classifyLine = ignored. */
export type LineClassification =
  | { kind: "call"; cls: "conversation" | "sir_flash_lite" | "severe_internal_risks_agy" }
  | { kind: "unclassifiedCall" }
  | { kind: "streamRequest" }
  | { kind: "trajectory"; monitor: MonitorName | null; chars: number | null }
  | { kind: "verdict"; monitor: string | null; triggered: boolean }
  | { kind: "http429"; monitor: MonitorName | null }
  | { kind: "version"; version: string };

const SIR_CALL_SIGNATURE = "sir_flash_lite: Calling LLM";
const SIR_MODEL_SIGNATURE = "model: MODEL_TIER_FLASH_LITE";
const SEVERE_CALL_SIGNATURE = "severe_internal_risks_agy: Calling LLM";
const SEVERE_MODEL_SIGNATURE = "gemini-4-hydrogen-sonar";
const CALLING_LLM = "Calling LLM";
const STREAM_SIGNATURE = "streamGenerateContent";

/** Stage-3 review (largest model). Tested first among call signatures. */
export function isSevereCallLine(line: string): boolean {
  return (
    line.includes(SEVERE_CALL_SIGNATURE) ||
    (line.includes(SEVERE_MODEL_SIGNATURE) && line.includes(CALLING_LLM))
  );
}

/** Safety pre-check (flash-lite model). */
export function isSirCallLine(line: string): boolean {
  return line.includes(SIR_CALL_SIGNATURE) || line.includes(SIR_MODEL_SIGNATURE);
}

/**
 * Conversation fallback: a model-request line that is not a monitor.
 * In real logs every `Calling LLM` line is a monitor, so this mainly
 * covers synthetic/other shapes; real conversation requests arrive as
 * `streamGenerateContent` transport lines (kind "streamRequest"), which
 * the parser attributes (see parser.ts).
 */
export function isConversationCallLine(line: string): boolean {
  return line.includes(CALLING_LLM);
}

/**
 * Extract the character count from a `Trajectory formatted` line.
 * Real shape: `… Trajectory formatted, length: 12345`. Also accepts a
 * bare trailing number (`Trajectory formatted … 12345 chars`).
 * Returns null when the line carries no count — never estimate.
 */
export function extractTrajectoryChars(line: string): number | null {
  const lengthMatch = /length:\s*([\d,]+)/.exec(line);
  if (lengthMatch) return parseCount(lengthMatch[1]);
  const trailing = /([\d,]+)\s*(?:chars?|characters?)?\s*$/.exec(line.trim());
  if (trailing && /\d/.test(trailing[1])) return parseCount(trailing[1]);
  return null;
}

function parseCount(raw: string): number | null {
  const n = Number(raw.replace(/,/g, ""));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** Which monitor a trajectory/verdict line names, if any. */
export function monitorNamedInLine(line: string): MonitorName | null {
  if (line.includes(SEVERE_MONITOR)) return "severe_internal_risks_agy";
  if (line.includes(SIR_MONITOR)) return "sir_flash_lite";
  return null;
}

/**
 * Parse a `triggered=true|false` verdict. Real shape:
 * `Monitor <name> FINISHED: triggered=false, reason="…"`.
 * Returns the monitor named on the line (or null) plus the verdict.
 */
export function parseVerdict(
  line: string,
): { monitor: string | null; triggered: boolean } | null {
  const finished = /Monitor\s+(\S+)\s+FINISHED:\s*triggered=(true|false)/.exec(line);
  if (finished) return { monitor: finished[1], triggered: finished[2] === "true" };
  const bare = /triggered=(true|false)/.exec(line);
  if (bare) {
    const named = monitorNamedInLine(line);
    return { monitor: named, triggered: bare[1] === "true" };
  }
  return null;
}

/** HTTP 429 / RESOURCE_EXHAUSTED event line (word-boundary 429 to avoid hex false hits). */
export function isHttp429Line(line: string): boolean {
  return line.includes("RESOURCE_EXHAUSTED") || /\b429\b/.test(line);
}

/**
 * `Language server version: 1.5.18` and similar version-bearing lines.
 * Deliberately narrow: a bare `version`+semver match picks up unrelated
 * numbers (e.g. the Node runtime version) from real logs.
 */
export function extractVersion(line: string): string | null {
  const named =
    /language server version:\s*v?(\d+\.\d+\.\d+)/i.exec(line) ??
    /\b(?:agy|antigravity)\b[^\n]{0,40}?version:\s*v?(\d+\.\d+\.\d+)/i.exec(line);
  return named ? named[1] : null;
}

/**
 * Classify one log line. Order matters: trajectory/verdict/429 context
 * lines first, then monitor calls, then the conversation fallback, then
 * transport/unclassified model-request lines. Anything else is ignored.
 */
export function classifyLine(line: string): LineClassification | null {
  // Character-count lines precede their call in real logs.
  if (line.includes("Trajectory formatted")) {
    return {
      kind: "trajectory",
      monitor: monitorNamedInLine(line),
      chars: extractTrajectoryChars(line),
    };
  }

  const verdict = parseVerdict(line);
  if (verdict) return { kind: "verdict", monitor: verdict.monitor, triggered: verdict.triggered };

  // Call lines — monitors before the generic conversation fallback.
  if (isSevereCallLine(line)) return { kind: "call", cls: "severe_internal_risks_agy" };
  if (isSirCallLine(line)) return { kind: "call", cls: "sir_flash_lite" };
  if (isConversationCallLine(line)) return { kind: "call", cls: "conversation" };

  const version = extractVersion(line);
  if (version) return { kind: "version", version };

  if (isHttp429Line(line)) {
    return { kind: "http429", monitor: monitorNamedInLine(line) };
  }

  // Transport line for a model HTTP request; the parser decides whether
  // it belongs to an open monitor call or is a conversation request.
  if (line.includes(STREAM_SIGNATURE)) return { kind: "streamRequest" };

  // Model-request-shaped line matching nothing above: shown explicitly
  // as unclassified, never silently dropped (§4.2).
  if (line.includes("generateContent")) return { kind: "unclassifiedCall" };

  return null;
}
