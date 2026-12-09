# agy-autopsy

**A one-page autopsy of your `agy` logs: what share of your quota went to hidden safety monitors, compaction, and your actual work.**

`agy usage` tells you how much quota is left. This tells you what ate it.

Antigravity CLI runs model-backed safety checks before (almost) every tool call — you never see them, but they bill against your quota. This tool parses the log files already on disk (`~/.gemini/antigravity-cli/log/cli-*.log`) after the fact and prints a paste-ready receipt attributing model requests to:

- `conversation` — your actual work
- `sir_flash_lite` — the safety pre-check (flash-lite model)
- `severe_internal_risks_agy` — the larger-model safety review
- `compaction re-processing` — see "Known limitations"
- `unclassified` — anything else model-shaped, always shown, never silently dropped

…including the safety-monitor share of all model requests, the stage-3 false-positive rate (`triggered=false` = the review fired and cleared the call), and 429 episodes (5-hour windows where pre-check 429s lined up with stage-3 reviews — the failure mode in [issue #1886](https://github.com/google-antigravity/antigravity-cli/issues/1886)).

Exit code `2` means the safety-monitor share is ≥ 25%, so CI/scripts can gate on it.

## Install

Requires Node ≥ 22. No dependencies, no network calls, no credentials.

```sh
npx agy-autopsy
```

Or clone and build:

```sh
git clone https://github.com/maxya/agy-autopsy.git
cd agy-autopsy
npm install
npm run build
node dist/cli.js --help
```

## Usage

```sh
npx agy-autopsy                          # default: ~/.gemini/antigravity-cli/log
npx agy-autopsy ~/path/to/logs           # a specific log directory
npx agy-autopsy cli-20261203_120000.log  # explicit log file(s)
npx agy-autopsy --since 2026-12-01       # only logs/lines on or after this date
npx agy-autopsy --json                   # machine-readable receipt
npx agy-autopsy --save receipt.md        # also write the receipt to a file
npx agy-autopsy --verbose                # per-file model-request counts (stderr)
```

Flags: `--since YYYY-MM-DD`, `--json`, `--save <file>`, `--verbose`, `--help`/`-h`, `--version`/`-V`. Unknown flags are an error (exit 1).

Exit codes:

| Code | Meaning |
|---|---|
| `0` | Receipt produced; safety-monitor share < 25% |
| `1` | No usable logs found — or a usage error |
| `2` | Drain detected: safety-monitor share ≥ 25% (receipt still printed in full) |

## Example receipt

This is the tool's output on a synthetic log built to the [CodingPass](https://codingpass.ai/blog/antigravity-agy-quota-drain-safety-monitor-logs) Dec 3, 2026 reference shape (10,950 model requests, Nov 27–Dec 3). The published counts are aggregates, so the fixture reproduces the totals and shape, not the original log lines:

```
Antigravity quota autopsy — logs Nov 27–Dec 3, 2026 (agy 1.5.17)
Model requests: 10,950
  conversation:                         4,919 calls (44.9%)
  sir_flash_lite (pre-check):           5,652 calls (51.6%) — 111M chars
  severe_internal_risks_agy (review):   379 calls (3.5%) — 91.4M chars
  compaction re-processing: not detected
  unclassified:                         0 calls (0.0%)
Safety-monitor share of model requests: 55.1%
Stage-3 reviews: 379 — triggered=false (false positive): 366/366 (100.0%)
429 episodes: 1 window with 994 pre-check 429s → 100 reviews
Reference: https://github.com/google-antigravity/antigravity-cli/issues/1886
```

Run it on your own logs and post your receipt in [issue #1886](https://github.com/google-antigravity/antigravity-cli/issues/1886) — measured receipts are what moved Google on issue #1890 (the 4× custom-agent multiplier, reverted Nov 30, 2026 — that one is fixed; it is not a live drain).

## Privacy rule

**Counts and character totals only.** The tool never prints log content — no trajectory text, no `reason` fields (those describe in plain language what the agent was doing and can include commands, hostnames, and usernames), under any flag. `--verbose` prints matched line *counts per file*, never line content. `--save` writes the same receipt as stdout. There is no flag that dumps log content, and there never will be. The tool makes no network calls and reads nothing besides the log files you point it at.

## JSON output

`--json` emits the same numbers as the text receipt:

```json
{
  "logRange": { "start": "2026-11-27T00:00:45.000Z", "end": "2026-12-03T01:55:55.000Z" },
  "totalModelRequests": 10950,
  "classes": {
    "conversation": { "calls": 4919, "share": 44.9, "chars": null },
    "sir_flash_lite": { "calls": 5652, "share": 51.6, "chars": 111000000 },
    "severe_internal_risks_agy": { "calls": 379, "share": 3.5, "chars": 91400000 },
    "compaction": { "calls": 0, "share": 0, "chars": null },
    "unclassified": { "calls": 0, "share": 0, "chars": null }
  },
  "monitorShare": 55.1,
  "stage3Reviews": { "total": 379, "triggeredTrue": 0, "triggeredFalse": 366, "unknown": 13, "falsePositiveRate": 100.0 },
  "episodes": [{ "windowStart": "2026-12-03T00:00:00.000Z", "preCheck429s": 994, "reviews": 100, "ratio": 0.1 }],
  "reference": "https://github.com/google-antigravity/antigravity-cli/issues/1886"
}
```

Shares and `monitorShare`/`falsePositiveRate` are percentages (one decimal). `chars` is `null` when a class carries no character counts in the logs — never estimated. `falsePositiveRate` is `null` when no verdicts were recorded.

## Tested against

Classifier signatures were validated against real `agy` logs from CLI **1.5.15–1.5.21** (Dec 2026) and the CodingPass-reported 1.5.17–1.5.23 range, plus a synthetic reference fixture. `agy` log formats drift between versions; unmatched model-request lines land in `unclassified` and are shown, so a spike there means the signature table needs an update.

## Known limitations / assumptions

- **Compaction is `not detected`.** No reliable log signature for compaction re-processing could be confirmed against real logs (a scan of 22 real log files found zero compaction lines), and inventing a pattern would silently misattribute calls. The receipt says `not detected` rather than printing a fabricated zero. First-class compaction attribution comes only once a signature is confirmed against real logs.
- **Conversation requests** are `streamGenerateContent` transport lines that do not belong to an open monitor call (each monitor call emits one transport line immediately after its call line). Validated against real logs: per-class totals matched manual grep counts, character totals matched exactly.
- **Character counts** come from `Trajectory formatted, length: N` lines (or a trailing count where present). Calls without one count toward calls but contribute no characters.
- **`--since`** filters directory files by mtime and lines by line date. ISO line timestamps without a timezone are read as UTC; real glog lines (`I<MMDD> HH:MM:SS`, local time, no year) take the year from the file mtime and the time as local time. 429-episode windows are fixed 5-hour blocks aligned to UTC day boundaries (00/05/10/15/20).
- **Desktop logs and `agy usage --json` anchoring are not supported** (post-v1). This tool reports log counts only; it does not know your plan limits or quota percentage.
- Verdicts from the local (non-model) `agy_tool_safety` check are not stage-3 reviews and are not counted in the false-positive rate.

## Background

- [GitHub issue #1886](https://github.com/google-antigravity/antigravity-cli/issues/1886) — pre-check 429s trigger large-model re-reviews that drain quota (open, no Google reply as of Dec 6, 2026).
- [CodingPass, Dec 3 2026](https://codingpass.ai/blog/antigravity-agy-quota-drain-safety-monitor-logs) — 6,031 safety-monitor calls, 55% of 10,950 model requests; all 366 returned verdicts cleared the call.
- [TurboAI, Dec 3 2026](https://www.turboai.dev/blog/antigravity-cli-quota-drain-safety-review) — independent reproduction: 994 pre-check 429s → 915 reviews (that episode's numbers; this tool prints your own logs' numbers).

Reported figures from individual commenters (e.g. a 42–43% safety-monitor share measured by one user) are single-source measurements, not multi-user aggregates — run the tool on your own logs for your own number.

## Development

```sh
npm install   # dev-only: typescript, @types/node (zero runtime dependencies)
npm run build
npm test      # builds, then runs the node:test suite against dist/
```

Layout: `src/cli.ts` (argv/exit codes only), `src/logDiscovery.ts`, `src/parser.ts` (streaming), `src/classify.ts` (signature table, pure), `src/aggregate.ts` (pure), `src/receipt.ts`, `src/types.ts`. Fixtures in `test/fixtures/`; regenerate the reference fixture with `node test/fixtures/generate-reference.mjs`.

## License

MIT

---

*Unofficial community tool, not affiliated with or endorsed by Google. "Antigravity" and `agy` are Google trademarks; this tool merely names them to describe the logs it reads. It reads local log files only — no credentials, no OAuth tokens, no API calls, no runtime modification, no proxy.*
