/**
 * Streaming log parser (Implementation Guide §2/§4.2).
 *
 * Reads files line by line via readline — never loads a whole log into
 * memory. A single logical call spans several lines (trajectory →
 * call → transport → verdict FINISHED in real logs), so lines are
 * correlated by proximity within the file in log order:
 *
 * - A `Trajectory formatted` line attaches its char count to the most
 *   recent unmatched call of the named monitor, or — real logs print
 *   the trajectory BEFORE the call line — is held as pending and
 *   attached to the next call of that monitor. Ambiguous leftovers are
 *   dropped: the call keeps `chars: null` rather than a guessed count.
 * - A verdict attaches to the most recent unmatched call of the same
 *   monitor (bare `triggered=` lines attach to the most recent
 *   unmatched severe call, per §4.2 verdicts belong to stage-3).
 * - A `streamGenerateContent` transport line that arrives while a
 *   monitor call is still open (before its FINISHED line, within
 *   {@link STREAM_CORRELATION_LINES} lines) is that monitor's HTTP
 *   request and is not double-counted; otherwise it is a conversation
 *   model request. (Assumption, validated on real logs Dec 2026:
 *   each monitor call emits exactly one such transport line before
 *   its FINISHED line; conversation requests arrive outside that
 *   window.)
 *
 * Timestamps: ISO lines parse as written (naive ISO = UTC, per §7
 * assumption); real glog lines (`I1125 22:18:41.123 …`) carry only
 * month/day + local time-of-day, so the year comes from the file
 * mtime and the time is read as local time. Lines with no usable
 * timestamp fall back to the file mtime.
 */
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { basename } from "node:path";
import { classifyLine, isHttp429Line } from "./classify.js";
import type { ClassifiedCall, Http429Event } from "./types.js";

export interface ParseOptions {
  /** Only include lines on/after this instant (line-date filtering). */
  since?: Date;
}

export interface FileParseResult {
  file: string;
  calls: ClassifiedCall[];
  events429: Http429Event[];
  versions: Set<string>;
  totalLines: number;
}

export interface ParseResult {
  calls: ClassifiedCall[];
  events429: Http429Event[];
  versions: string[];
  /** Matched model-request count per file (for --verbose; counts only). */
  perFile: { file: string; calls: number }[];
  logRange: { start: Date | null; end: Date | null };
}

/**
 * Lines after a monitor call line during which its (single) transport
 * line may arrive. Real logs emit it immediately after the call line;
 * the small window tolerates a stray line in between.
 */
const STREAM_CORRELATION_LINES = 3;

const ISO_TS = /(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(\.\d+)?(Z|[+-]\d{2}:?\d{2})?/;
const GLOG_TS = /^I(\d{2})(\d{2})\s+(\d{2}):(\d{2}):(\d{2})/;

export function parseLineTimestamp(line: string, fallback: Date): Date {
  const iso = ISO_TS.exec(line);
  if (iso) {
    const [, y, mo, d, h, mi, s, frac, tz] = iso;
    const base = `${y}-${mo}-${d}T${h}:${mi}:${s}${frac ?? ""}`;
    const date = tz
      ? new Date(`${base}${tz.includes("+") || tz.includes("-") && tz.length > 1 ? normalizeTz(tz) : tz}`)
      : new Date(`${base}Z`);
    if (!Number.isNaN(date.getTime())) return date;
  }
  const glog = GLOG_TS.exec(line);
  if (glog) {
    const [, mo, d, h, mi, s] = glog;
    // Real glog timestamps are local wall-clock without a year.
    return new Date(fallback.getFullYear(), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
  }
  return fallback;
}

function normalizeTz(tz: string): string {
  // "+0200" -> "+02:00"; "+02:00" unchanged; "Z" handled by caller path.
  return /^[+-]\d{4}$/.test(tz) ? `${tz.slice(0, 3)}:${tz.slice(3)}` : tz;
}

/** Does the line carry an explicit timestamp (for --since line filtering)? */
export function lineHasTimestamp(line: string): boolean {
  return ISO_TS.test(line) || GLOG_TS.test(line);
}

export async function parseFile(
  path: string,
  mtime: Date,
  options: ParseOptions = {},
): Promise<FileParseResult> {
  const file = basename(path);
  const calls: ClassifiedCall[] = [];
  const events429: Http429Event[] = [];
  const versions = new Set<string>();
  let totalLines = 0;

  // Most recent call per class still awaiting chars / verdict.
  const awaitingChars = new Map<string, ClassifiedCall>();
  const awaitingVerdict = new Map<string, ClassifiedCall>();
  // Trajectory lines seen before their call line (real-log order).
  const pendingChars = new Map<string, number | null>();
  // Currently open monitor call for transport-line correlation.
  let openMonitor: { cls: string; linesSince: number; streamConsumed: boolean } | null = null;

  const stream = createReadStream(path, { encoding: "utf8" });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });

  for await (const line of rl) {
    totalLines++;
    if (openMonitor) openMonitor.linesSince++;

    const explicitTs = lineHasTimestamp(line);
    const timestamp = parseLineTimestamp(line, mtime);
    if (options.since && explicitTs && timestamp.getTime() < options.since.getTime()) {
      continue;
    }

    const c = classifyLine(line);
    if (!c) continue;

    switch (c.kind) {
      case "version":
        versions.add(c.version);
        break;

      case "trajectory": {
        const target =
          (c.monitor ? awaitingChars.get(c.monitor) : undefined) ??
          [...awaitingChars.values()].pop();
        if (target && c.chars !== null) {
          target.chars = c.chars;
          awaitingChars.delete(target.cls);
        } else if (c.monitor) {
          pendingChars.set(c.monitor, c.chars);
        }
        break;
      }

      case "verdict": {
        // Verdicts from non-model monitors (e.g. the local agy_tool_safety
        // check) have no attributed call; bare verdicts attach to stage-3.
        if (c.monitor !== null && c.monitor !== "sir_flash_lite" && c.monitor !== "severe_internal_risks_agy") {
          break;
        }
        const key = c.monitor ?? "severe_internal_risks_agy";
        const target = awaitingVerdict.get(key);
        if (target) {
          target.triggered = c.triggered;
          awaitingVerdict.delete(key);
        }
        if (key === c.monitor && openMonitor?.cls === key) openMonitor = null;
        break;
      }

      case "http429": {
        const isPreCheck =
          c.monitor === "sir_flash_lite" || openMonitor?.cls === "sir_flash_lite";
        events429.push({ timestamp, isPreCheck });
        break;
      }

      case "call": {
        const call: ClassifiedCall = {
          cls: c.cls,
          timestamp,
          chars: pendingChars.get(c.cls) ?? null,
          triggered: null,
          file,
        };
        if (pendingChars.has(c.cls)) pendingChars.delete(c.cls);
        calls.push(call);
        if (c.cls === "sir_flash_lite" || c.cls === "severe_internal_risks_agy") {
          // Only calls still missing a char count can receive a later
          // trajectory line; calls satisfied from pending must not be
          // overwritten by the next call's trajectory.
          if (call.chars === null) awaitingChars.set(c.cls, call);
          awaitingVerdict.set(c.cls, call);
          openMonitor = { cls: c.cls, linesSince: 0, streamConsumed: false };
          if (isHttp429Line(line)) {
            events429.push({ timestamp, isPreCheck: c.cls === "sir_flash_lite" });
          }
        }
        break;
      }

      case "streamRequest": {
        const consumedByMonitor =
          openMonitor !== null &&
          !openMonitor.streamConsumed &&
          openMonitor.linesSince <= STREAM_CORRELATION_LINES;
        if (consumedByMonitor && openMonitor) openMonitor.streamConsumed = true;
        if (!consumedByMonitor) {
          calls.push({
            cls: "conversation",
            timestamp,
            chars: null,
            triggered: null,
            file,
          });
        }
        break;
      }

      case "unclassifiedCall":
        calls.push({ cls: "unclassified", timestamp, chars: null, triggered: null, file });
        break;
    }
  }

  return { file, calls, events429, versions, totalLines };
}

/** Parse several files, concatenating results; unreadable files are skipped. */
export async function parseFiles(
  files: { path: string; mtime: Date }[],
  options: ParseOptions = {},
): Promise<ParseResult> {
  const calls: ClassifiedCall[] = [];
  const events429: Http429Event[] = [];
  const versionSet = new Set<string>();
  const perFile: { file: string; calls: number }[] = [];

  for (const f of files) {
    let result: FileParseResult;
    try {
      result = await parseFile(f.path, f.mtime, options);
    } catch {
      continue; // unreadable file: skip, discovery already filtered
    }
    calls.push(...result.calls);
    events429.push(...result.events429);
    for (const v of result.versions) versionSet.add(v);
    perFile.push({ file: result.file, calls: result.calls.length });
  }

  let start: Date | null = null;
  let end: Date | null = null;
  for (const call of calls) {
    if (!start || call.timestamp < start) start = call.timestamp;
    if (!end || call.timestamp > end) end = call.timestamp;
  }

  return {
    calls,
    events429,
    versions: [...versionSet].sort(compareVersions),
    perFile,
    logRange: { start, end },
  };
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}
