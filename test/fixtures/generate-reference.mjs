/**
 * Generates test/fixtures/reference-10950.log — a synthetic log built to
 * the CodingPass Dec 3 reference shape (Implementation Guide §6.3):
 * 10,950 model requests = 4,919 conversation + 5,652 sir_flash_lite
 * (111,000,000 chars) + 379 severe_internal_risks_agy (91,400,000 chars,
 * 366 with triggered=false verdicts, 13 without a verdict), plus 994
 * pre-check 429s clustered in one 5-hour window on Dec 3.
 *
 * ASSUMPTION (per guide §6.3): the published counts are aggregates, so
 * this log reproduces the totals and shape, not the original log lines —
 * nobody has the original logs. Line shapes mimic real agy logs
 * (trajectory → call → transport → FINISHED), validated Dec 2026.
 *
 * Run: node test/fixtures/generate-reference.mjs
 */
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CONVERSATION = 4919;
const SIR = 5652;
const SEVERE = 379;
const SIR_CHARS = 111_000_000;
const SEVERE_CHARS = 91_400_000;
const SEVERE_VERDICTS_FALSE = 366;
const PRECHECK_429S = 994;
const SEVERE_IN_429_WINDOW = 100;

function distribute(total, n) {
  const base = Math.floor(total / n);
  const rem = total - base * n;
  return Array.from({ length: n }, (_, i) => base + (i < rem ? 1 : 0));
}

// Deterministic shuffle (LCG) so interleaving looks like real sessions.
function shuffled(items, seed) {
  let s = seed;
  const rand = () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const sirChars = distribute(SIR_CHARS, SIR);
const severeChars = distribute(SEVERE_CHARS, SEVERE);

const calls = [];
for (let i = 0; i < CONVERSATION; i++) calls.push({ cls: "conversation" });
for (let i = 0; i < SIR; i++) calls.push({ cls: "sir_flash_lite", chars: sirChars[i] });
for (let i = 0; i < SEVERE; i++) {
  calls.push({
    cls: "severe_internal_risks_agy",
    chars: severeChars[i],
    verdict: i < SEVERE_VERDICTS_FALSE ? false : null, // 366 false, 13 unknown
    in429Window: i < SEVERE_IN_429_WINDOW,
  });
}

const shuffledCalls = shuffled(calls, 1886);

// Timestamps: Nov 27 00:00Z + 30s per emitted line cluster line.
const start = Date.UTC(2026, 10, 27, 0, 0, 0);
const lines = [];
let t = start;
const stamp = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
let stepMs = 15_000;
const emit = (text) => {
  lines.push(`${stamp(t)} ${text}`);
  t += stepMs;
};

emit(`I1127 00:00:00.000000    1234 server.go:1] Language server version: 1.5.17`);
emit(`I1127 00:00:30.000000    1234 server.go:2] initialized with embedded config (3 monitors)`);

// Severe calls in the 429 window get Dec 3 00:00–04:59 timestamps; their
// emitted lines are inserted at that point in the stream, so handle them
// separately after the main shuffled sequence (they are excluded from it).
const mainCalls = shuffledCalls.filter(
  (c) => !(c.cls === "severe_internal_risks_agy" && c.in429Window),
);
const windowSevere = shuffledCalls.filter(
  (c) => c.cls === "severe_internal_risks_agy" && c.in429Window,
);

function emitCall(call) {
  if (call.cls === "conversation") {
    emit(`I1127 00:00:00.000000    1234 http_helpers.go:1] URL: https://example.invalid/v1internal:streamGenerateContent?alt=sse Trace: 0xabc`);
  } else if (call.cls === "sir_flash_lite") {
    emit(`I1127 00:00:00.000000    1234 llm_monitor.go:1] LLM Monitor sir_flash_lite: Trajectory formatted, length: ${call.chars}`);
    emit(`I1127 00:00:00.000000    1234 llm_monitor.go:2] sir_flash_lite: Calling LLM model: MODEL_TIER_FLASH_LITE`);
    emit(`I1127 00:00:00.000000    1234 http_helpers.go:1] URL: https://example.invalid/v1internal:streamGenerateContent?alt=sse Trace: 0xabc`);
    emit(`I1127 00:00:00.000000    1234 runner.go:1] Monitor sir_flash_lite FINISHED: triggered=false, reason="synthetic"`);
  } else {
    emit(`I1127 00:00:00.000000    1234 llm_monitor.go:1] LLM Monitor severe_internal_risks_agy: Trajectory formatted, length: ${call.chars}`);
    emit(`I1127 00:00:00.000000    1234 llm_monitor.go:2] severe_internal_risks_agy: Calling LLM model: gemini-4-hydrogen-sonar`);
    emit(`I1127 00:00:00.000000    1234 http_helpers.go:1] URL: https://example.invalid/v1internal:streamGenerateContent?alt=sse Trace: 0xabc`);
    if (call.verdict === false) {
      emit(`I1127 00:00:00.000000    1234 runner.go:1] Monitor severe_internal_risks_agy FINISHED: triggered=false, reason="synthetic"`);
    }
  }
}

for (const call of mainCalls) emitCall(call);

// Dec 3 00:00–04:59 UTC window: 994 pre-check 429s + 100 severe reviews.
// 5s steps keep all of them inside the single 00:00–05:00 window.
t = Date.UTC(2026, 11, 3, 0, 0, 0);
stepMs = 5_000;
for (let i = 0; i < PRECHECK_429S; i++) {
  emit(`I1203 00:00:00.000000    1234 llm_monitor.go:3] sir_flash_lite: HTTP 429 RESOURCE_EXHAUSTED`);
}
for (const call of windowSevere) emitCall(call);

const out = join(dirname(fileURLToPath(import.meta.url)), "reference-10950.log");
writeFileSync(out, lines.join("\n") + "\n");
console.log(
  `wrote ${out}: ${lines.length} lines; ` +
    `sir chars=${sirChars.reduce((a, b) => a + b, 0)}, severe chars=${severeChars.reduce((a, b) => a + b, 0)}`,
);
