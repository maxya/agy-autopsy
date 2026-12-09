# Implementation Guide — Antigravity Quota Autopsy (`agy-autopsy`)

**Project:** Antigravity Quota Autopsy — tracker idea #38
**Recommended package / repo name:** `agy-autopsy` (GitHub repo `maxya/agy-autopsy`)
**Version:** 0.1.0 · **License:** MIT · **Stack:** TypeScript, Node ≥ 22, zero runtime dependencies
**Model:** open source, exposure only — NOT a business. Feeds tracker #20 (agent spend transparency) evidence.
**Source spec:** `bootstrap.md` in this folder (Dec 6, 2026). This guide is the build handoff for that spec. Where the bootstrap flags a figure as unverified or single-source, this guide preserves the flag — do not strip it, and do not cite such figures as fact in the README or launch posts.

---

## 1. Overview and definition of done

### 1.1 What it does

A local CLI that parses Antigravity CLI (`agy`) log files on disk and attributes model requests to five classes — `conversation`, `sir_flash_lite` (safety pre-check), `severe_internal_risks_agy` (safety review), `compaction`, and `unclassified` — then prints a one-page receipt showing what share of the user's quota went to work they never saw.

The wedge, in one sentence: every existing tool is a *speedometer* (how much quota is left, right now) or a *live alarm* (a burn is happening); this project is the *autopsy report* — after the fact, from the logs already on disk, with the false-positive rate and a receipt formatted to be posted as evidence in GitHub issue #1886.

### 1.2 Who it is for

Anyone running Google Antigravity CLI (`agy`) on a metered plan (Google AI Pro / Ultra, 5-hour + weekly quotas) — especially people running several sessions in parallel, long sessions, or custom agents, i.e. exactly the users hitting the drain hardest.

### 1.3 Definition of done

The MVP is done when **all** of these are true:

- `npx agy-autopsy` on a real log directory prints the one-page receipt (§4.5) with correct class totals, validated against the CodingPass / TurboAI grep counts on the same logs, within ±2%.
- `--json` emits the same numbers as machine-readable JSON (§5).
- `--save receipt.md` writes a paste-ready receipt file.
- Exit codes behave per §5.4: `0` receipt produced; `1` no usable logs found; `2` drain detected (safety-monitor share ≥ 25% of model requests).
- README contains: the #1886 reference case, the privacy rule (§4.6), the unofficial / not-affiliated line, and install + one example receipt.
- Published: GitHub repo public, npm `0.1.0`, launch comment posted on #1886 with the tool's own reference receipt.

### 1.4 Kill test (quoted from the Goals doc)

> Publish on GitHub + npm. Within 30 days of publish, **pass if ≥100 GitHub stars OR ≥5 people post their own autopsy receipts** (in GitHub issue #1886, on X, or in the Google AI Developers Forum thread). **Kill signal:** nobody posts a receipt, or Google fixes the drain first (closes #1886 with a fix). If the kill signal hits, stop — do not build v2.

The kill-test launch plan is in §8. The 30-day window starts on publish day (day 0).

### 1.5 Hard non-goals

Not a live monitor, not a quota saver, not a proxy, not a billing dispute tool. It reads local logs after the fact and produces a receipt. It never touches credentials, never calls any Google API, never modifies the Antigravity runtime, and it makes no network calls at all.

---

## 2. Architecture and file layout

House pattern — same as `mcp-preflight-check` and `agent-receipt-check`: TypeScript, Node ≥ 22, zero runtime dependencies, single binary via `npx`, no config files.

```
agy-autopsy/
├── package.json            # bin: { "agy-autopsy": "./dist/cli.js" }; "type": "module"
├── tsconfig.json           # strict; target ES2022; module nodenext; outDir dist
├── README.md               # install, example receipt, #1886 reference, privacy rule, unofficial line
├── LICENSE                 # MIT
├── .gitignore              # node_modules/, dist/, *.log fixtures that are real user logs
├── src/
│   ├── cli.ts              # Argument parsing, exit-code mapping, orchestration only
│   ├── logDiscovery.ts     # Resolve log dir / explicit files; --since filtering; read files
│   ├── parser.ts           # Line-by-line classification; extracts calls, chars, verdicts, 429s
│   ├── classify.ts         # The signature table (§4.1) as pure functions: line -> class | null
│   ├── aggregate.ts        # Totals per class, monitor share, false-positive rate, 429 episodes
│   ├── receipt.ts          # Text receipt renderer (stdout) and JSON receipt serializer
│   └── types.ts            # Shared types: LogLine, ClassifiedCall, Receipt, Episode
├── test/
│   ├── fixtures/
│   │   ├── reference-10950.log   # Synthetic log built to the CodingPass shape (§6.3)
│   │   ├── tiny-mixed.log        # A few lines of every class + one unclassified line
│   │   └── empty-dir/            # No log files at all (exit-code-1 case)
│   ├── classify.test.ts    # Unit tests for every signature in §4.1
│   ├── aggregate.test.ts   # Totals, shares, false-positive rate, episode detection
│   └── cli.test.ts         # End-to-end: run built CLI on fixtures, assert stdout/JSON/exit codes
└── .github/
    └── workflows/
        └── ci.yml          # npm ci, build, test on Node 22 (standard practice; keep minimal)
```

Module responsibilities:

- `cli.ts` parses argv, calls `logDiscovery` → `parser` → `aggregate` → `receipt`, writes stdout / `--save` file, and exits with the code from §5.4. It contains no classification logic.
- `logDiscovery.ts` resolves the input: explicit file paths, a directory (default `~/.gemini/antigravity-cli/log`), or the default. Expands `~`, follows the `~/.gemini/antigravity-cli/cli.log` symlink to the newest file when a directory is given. Applies `--since` by file mtime and, where the log line carries a date, by line date. Returns an empty list (not a throw) when nothing usable is found, so the CLI can exit `1` cleanly.
- `parser.ts` streams each file line by line (never load a whole multi-hundred-MB log into memory — logs can be large; use a streaming readline loop). For each line it calls `classify.ts`, accumulates per-call records, and tracks per-file counts for `--verbose`.
- `classify.ts` is pure and separately unit-testable: given one line, return the class and any extracted fields (characters sent, `triggered` verdict, HTTP 429 / `RESOURCE_EXHAUSTED`). No I/O here.
- `aggregate.ts` is pure: takes classified calls, produces the receipt data structure (§4.5). No I/O here.
- `receipt.ts` renders the text receipt and the JSON receipt from the same aggregate object, so the two can never disagree.

---

## 3. Step-by-step build order

Build in this order. Verify each step before moving on — do not stack unverified steps.

1. **Scaffold the repo.** Create `package.json` (name `agy-autopsy`, version `0.1.0`, MIT, `bin` pointing at `dist/cli.js`, `engines: { "node": ">=22" }`), `tsconfig.json` (strict), `.gitignore`, `LICENSE`. Verify: `npm install` succeeds with zero dependencies and `npx tsc --noEmit` passes on an empty `src/`.
2. **Types first.** Write `src/types.ts` with `LogClass`, `ClassifiedCall`, `Receipt`, `Episode` (§4.5). Verify: the file compiles; nothing else depends on it yet.
3. **Classifier (`classify.ts`).** Implement the signature table from §4.1 as pure functions, with one exported function per class plus a `classifyLine(line)` dispatcher. Verify: write `test/classify.test.ts` now, before the parser exists — every signature in the table has a positive test and a near-miss negative test (e.g. a line mentioning `sir_flash_lite` in a different context must not match).
4. **Parser (`parser.ts`).** Streaming line reader over one file; accumulate `ClassifiedCall[]` plus per-file counts. Verify: run it against `test/fixtures/tiny-mixed.log` and assert the counts match by hand.
5. **Log discovery (`logDiscovery.ts`).** Default dir, explicit files, explicit dir, `--since` filtering, symlink handling. Verify: point it at the fixtures dir and at an empty dir; assert it returns the expected file list and an empty list respectively.
6. **Aggregator (`aggregate.ts`).** Totals, shares, false-positive rate, 429-episode detection (§4.2–4.4). Verify: `test/aggregate.test.ts` against hand-computed expectations from the tiny fixture.
7. **Receipt renderer (`receipt.ts`).** Text receipt exactly in the §4.5 format; JSON serializer emitting the same numbers. Verify: render the reference fixture and diff the text against the expected receipt in §4.5 (numbers from the fixture, not the CodingPass numbers, unless the fixture is built to match them).
8. **CLI (`cli.ts`).** Wire everything together: argv parsing, `--since` / `--json` / `--save` / `--verbose`, exit codes (§5.4). Verify: end-to-end runs in `test/cli.test.ts` — default run, `--json`, `--save`, empty dir (exit 1), high-drain fixture (exit 2), low-drain fixture (exit 0).
9. **Reference fixture.** Build `test/fixtures/reference-10950.log` to the CodingPass shape (§6.3) and validate the CLI output against the published counts within ±2%. This is the exit-criteria gate — do not skip it.
10. **README.** Install instructions, one example receipt (the reference case), the #1886 link, the privacy rule, and the unofficial line. Verify: every claim in the README traces to the bootstrap doc or to a number the tool itself produced.
11. **Publish.** Follow §8 exactly: verify the name first (`npm view agy-autopsy`, GitHub repo search), then publish GitHub + npm, then post the launch comment on #1886.

---

## 4. Core logic in detail

### 4.1 Log sources

**Primary (MVP): CLI logs.** `~/.gemini/antigravity-cli/log/cli-*.log` — one file per CLI launch. `~/.gemini/antigravity-cli/cli.log` symlinks to the newest file. Plain text. This is where CodingPass and TurboAI counted. The tool accepts a log directory (default above) or explicit `cli-*.log` files as positional arguments.

**Post-v1 only (do not build now):** Desktop logs — Windows `%APPDATA%\Antigravity\logs\language_server.log` (confirmed path, per aitool.wiki). macOS/Linux desktop log paths are **unverified** — do not guess them; detect or ask. Also post-v1: `agy usage --json` snapshots (CLI ≥ 1.5.22) as an optional before/after quota anchor.

### 4.2 Classification — the signature table

Three safety layers run before (almost) every tool call; the log prints `initialized with embedded config (3 monitors)` at startup. Classify each model-request line into exactly one class. Order matters: test monitor signatures **before** the generic conversation fallback, so a monitor line is never swept into `conversation`.

| Class | Log signature (match on the literal substrings below) | What to count |
|---|---|---|
| `conversation` | Model calls in the session that are not monitors (the agent's own work). This is the fallback class: a model-request line matching no monitor/compaction signature. | Calls; characters where the log carries them |
| `sir_flash_lite` (pre-check) | `sir_flash_lite: Calling LLM` or `model: MODEL_TIER_FLASH_LITE`; trajectories up to ~48K chars | Calls, characters sent, HTTP 429 / `RESOURCE_EXHAUSTED` count |
| `severe_internal_risks_agy` (review) | `severe_internal_risks_agy: Calling LLM`, model `gemini-4-hydrogen-sonar`; trajectories up to ~300K chars; `Trajectory formatted` trailing char count | Calls, characters sent, `triggered=true/false` verdicts (→ false-positive rate) |
| `compaction` | Compaction re-processing lines. **Exact signature to be confirmed against real logs during build — do not invent the pattern.** If it cannot be reliably detected, report it as `unclassified` and say so in the receipt. | Calls, characters sent |
| `unclassified` | Anything that matches none of the above | Calls — shown explicitly, never silently dropped |

Implementation notes:

- Match on literal substrings first; use a regex only where the bootstrap names a structured field (e.g. the `Trajectory formatted` trailing char count, the `triggered=true/false` verdict). Keep every pattern in one table in `classify.ts` so a new signature is a one-line addition.
- Character counts: extract the trailing char count from `Trajectory formatted` lines where present; for `sir_flash_lite` lines, use the trajectory char count where the log carries it. When a line carries no char count, count the call but record characters as unknown for that call — never estimate or interpolate a char count.
- `triggered` verdicts belong only to `severe_internal_risks_agy` lines. A `triggered=false` verdict means the review cleared the call (a false positive from the user's point of view — the monitor fired and found nothing). Count `triggered=true` and `triggered=false` separately; verdicts with no value, or calls with no verdict line, go in a third bucket (`verdict unknown`) and are excluded from the false-positive rate denominator.
- A single logical call may span several log lines (call line + trajectory line + verdict line). Correlate them by proximity within the same file in log order: a verdict/char-count line attaches to the most recent unmatched call of the same class. If correlation is ambiguous, count the call and leave the verdict unknown rather than guessing an attachment.

### 4.3 429-episode detection (the #1886 signature)

The #1886 failure mode: when the background safety pre-check (`sir_flash_lite`) hits HTTP 429, every tool call is re-reviewed by the larger model (`severe_internal_risks_agy` on `gemini-4-hydrogen-sonar`) and silently drains quota at ~2.6× the normal burn rate.

Algorithm:

1. Bucket all `sir_flash_lite` 429 / `RESOURCE_EXHAUSTED` events into fixed 5-hour windows (aligned to UTC hour boundaries; the 5-hour window mirrors the plan's 5-hour quota window).
2. In the same window, count `severe_internal_risks_agy` review calls.
3. Report each window where both counts are non-zero as an episode: `{ windowStart, preCheck429s, reviews, ratio }`.
4. Report the single worst window (highest review count) prominently in the receipt, plus the total episode count.

Reference case (TurboAI, Dec 3): 994 pre-check 429s → 915 reviews; 5-hour quota fell 36 points in 71 minutes. The tool does **not** know the user's quota percentage — it reports log counts only; the quota drop is context the user adds when posting.

### 4.4 Derived numbers

- **Safety-monitor share** = (`sir_flash_lite` calls + `severe_internal_risks_agy` calls) ÷ total model requests. This is the headline number and the exit-code-2 trigger (≥ 25%).
- **False-positive rate (stage-3 reviews)** = `triggered=false` verdicts ÷ (`triggered=true` + `triggered=false` verdicts). Report as `366/366 (100%)` style, i.e. numerator/denominator plus percentage. If the denominator is 0, print `no verdicts recorded` — never print 0% or 100% from an empty denominator.
- **Character totals** per class, summed from extracted char counts only; print the total with a human suffix (`111M chars`). If a class has calls but no char data, print the call count and omit the char figure rather than showing 0.
- **Per-class share** = class calls ÷ total model requests, one decimal place.

### 4.5 Receipt output format

Stdout text receipt (and the `--save` file, identical content). The example numbers below are the CodingPass Dec 3 reference case — the tool prints the user's own numbers in the same shape:

```
Antigravity quota autopsy — logs Nov 27–Dec 3, 2026 (agy 1.5.17–1.5.23)
Model requests: 10,950
  conversation:            4,919 calls (44.9%)
  sir_flash_lite (pre-check): 5,652 calls (51.6%) — 111M chars
  severe_internal_risks_agy (review): 379 calls (3.5%) — 91.4M chars
  compaction re-processing:  … (or "not detected")
  unclassified:            …
Safety-monitor share of model requests: 55.1%
Stage-3 reviews: 379 — triggered=false (false positive): 366/366 (100%)
429 episodes: 1 window with 994 pre-check 429s → 915 reviews
Reference: github.com/google-antigravity/antigravity-cli/issues/1886
```

Rules for the renderer:

- The header line shows the log date range covered (from `--since` or from the files' dates) and the `agy` CLI versions seen in the logs if the logs carry a version string; if no version is present, omit the parenthetical — do not guess a version.
- `compaction re-processing` prints `not detected` when the class has zero calls and no confirmed signature was available (see §4.2). Never print a fabricated zero as if it were measured when the signature itself is unconfirmed — the wording must distinguish "not detected" from "0 calls".
- `unclassified` is always printed, even when 0, so a reader can see nothing was silently dropped.
- The `Reference:` line is always the #1886 URL above.
- The JSON receipt (`--json`) mirrors the same fields: `logRange`, `totalModelRequests`, `classes` (per class: `calls`, `share`, `chars` or null), `monitorShare`, `stage3Reviews` (`{ total, triggeredTrue, triggeredFalse, unknown, falsePositiveRate }`), `episodes` (array), `reference`. JSON and text are rendered from the same aggregate object (§2).

### 4.6 Privacy rule (hard requirement)

**Counts and character totals only, by default.** Never print the `reason` field from `sir_flash_lite FINISHED` lines or any trajectory text — CodingPass warns those describe in plain language what the agent was doing and can include commands, host addresses, and usernames. `--verbose` may print matched line *counts per file*, never line content. `--save` writes the same receipt as stdout — never raw log excerpts. There is no flag that dumps log content; do not add one.

---

## 5. CLI surface

### 5.1 Commands

```
npx agy-autopsy [logdir]          # default logdir: ~/.gemini/antigravity-cli/log
npx agy-autopsy --since 2026-12-01
npx agy-autopsy --json            # machine-readable receipt
npx agy-autopsy --save receipt.md # write the receipt to a file, ready to post
```

Positional arguments: zero or more paths — a directory (all `cli-*.log` files inside it) or explicit `cli-*.log` files. No arguments needed for the common case.

### 5.2 Flags

| Flag | Meaning |
|---|---|
| `[logdir \| files...]` | Log directory or explicit log files. Default: `~/.gemini/antigravity-cli/log` |
| `--since YYYY-MM-DD` | Only include logs / lines on or after this date (file mtime first, line date where available) |
| `--json` | Print the machine-readable receipt (§4.5) instead of the text receipt |
| `--save <file>` | Also write the receipt to `<file>` (same format as stdout: text, or JSON when combined with `--json`) |
| `--verbose` | Print matched line counts per file to stderr. Never prints line content (§4.6) |
| `--help` / `-h` | Usage text |
| `--version` / `-V` | Print version and exit 0 |

Unknown flags are an error: print usage to stderr and exit 1.

### 5.3 Inputs and outputs

- **Input:** local `cli-*.log` files only. No network, no credentials, no config files, no stdin.
- **Output:** the one-page receipt on stdout (text by default, JSON with `--json`); the same receipt in `--save` file when given; per-file counts on stderr only with `--verbose`. Nothing else is written to disk.

### 5.4 Exit codes

| Code | Meaning |
|---|---|
| `0` | Receipt produced; safety-monitor share < 25% |
| `1` | No usable logs found (empty dir, no matching files, all files unreadable) — or a usage error (unknown flag) |
| `2` | Drain detected: safety-monitor share ≥ 25% of model requests — so CI/scripts can gate on it |

Note: exit 2 is a *finding*, not a failure — the receipt is still printed in full before exiting 2.

---

## 6. Testing plan

### 6.1 Unit tests

- `test/classify.test.ts`: every signature in the §4.2 table — positive match, near-miss negative, and the ordering rule (a monitor line is never classified as `conversation`). Verdict parsing (`triggered=true/false`, missing verdict → unknown). Char-count extraction from `Trajectory formatted` lines; missing char count → unknown, not 0.
- `test/aggregate.test.ts`: hand-computed totals/shares for the tiny fixture; false-positive rate including the zero-denominator case (`no verdicts recorded`); episode bucketing across a 5-hour boundary (an event at 04:59 and one at 05:01 land in different windows).

### 6.2 Integration tests

- `test/cli.test.ts`: run the built CLI (not the TS source) on fixtures and assert stdout content, `--json` parity with the text receipt (same numbers in both), `--save` file contents, and exit codes 0 / 1 / 2.
- Validate the reference fixture output against the published CodingPass / TurboAI counts within ±2% (§6.3) — this is the MVP exit-criteria gate.

### 6.3 Fixtures

- `test/fixtures/tiny-mixed.log`: a few hand-written lines of every class plus one unclassified line and one monitor line with no verdict. Expected totals are computed by hand in the test file — this is the fixture that catches classifier regressions.
- `test/fixtures/reference-10950.log`: a synthetic log built to the **CodingPass Dec 3 reference shape** — 10,950 model requests, of which 5,652 `sir_flash_lite` (111M chars), 379 `severe_internal_risks_agy` (~91.4M chars, ~240K per call, 366 with `triggered=false` verdicts), 4,919 conversation. Generate it with a small script (not checked in as a giant hand-written file — or check in the generator and the generated file together). Assert the CLI reports monitor share 55.1% and false-positive rate 366/366 (100%), each within ±2% of the published counts. **Assumption (mark it as such in the test file):** the published counts are aggregates, so the synthetic log reproduces the *totals and shape*, not the original log lines — nobody has the original logs.
- `test/fixtures/empty-dir/`: an empty directory, for the exit-code-1 case. Also test a directory containing only non-`.log` files.

### 6.4 Manual checks (before publish)

1. Run `npx agy-autopsy` (from a local `npm link` / packed tarball) against a real `~/.gemini/antigravity-cli/log` directory on a machine that has actually run `agy`. Eyeball the receipt: class totals plausible, `unclassified` small, no trajectory text anywhere in the output.
2. Cross-check the class totals against a manual grep of the same logs (the CodingPass / TurboAI recipe) — totals within ±2%.
3. Run with `--json` and pipe through a JSON parser to confirm valid JSON.
4. Run on an empty directory and confirm exit 1 with a clear "no usable logs found" message.
5. Confirm the receipt contains no usernames, hostnames, commands, or trajectory text (the privacy rule, §4.6) — grep the output for any string that only appears in a log line's content fields.

---

## 7. Edge cases and gotchas

- **Name collisions — verify before publishing.** Avoid `agy-usage` (PyPI, taken) and `antigravity-usage` (npm, taken, 352 stars) — both are live quota tools and would confuse users. The recommended name `agy-autopsy` had no npm / PyPI / GitHub hit in a Dec 6, 2026 web search, but web search is not a registry query: **verify with `npm view agy-autopsy` and a GitHub repo search before publishing**, and check PyPI too if a Python port is ever planned. Alternatives from the bootstrap, in order: `quota-autopsy`, `antigravity-quota-receipt`, `agy-receipt`, `agy-drain` (risks sounding like the tool *causes* the drain), `hidden-quota` (GitHub not checked for this one — weakest on discoverability).
- **Trademark caution.** "Antigravity" is Google's product name. The recommended name avoids it, which is cleaner. Any repo description using it must not imply official status — the README must carry "unofficial community tool, not affiliated with or endorsed by Google" (as cassianpan's monitor does).
- **Unverified figures — do not cite as fact.** The following are flagged in the bootstrap and must stay flagged wherever they appear: the 42–43% safety-monitor share is **one commenter's measurement**, not a multi-user aggregate; the ~40% weekly-ceiling contraction and the 626-vs-52 workplans velocity drop (Nov 10–30 vs. Dec 1–4) are **single-source and unverified**; the Dec 4–5 compaction-regression reports (~20% of a weekly limit in ~2 hours on a $200/mo plan; failed HTTP 503 retries billed) are **single-source reports**; the `antigravity-safety-monitor-watch` plugin is **reported, not independently re-verified**. The Google ToS clause 6 wording and the Gemini price doubling are from secondary coverage, consistently quoted — cite them as such, not as directly read.
- **Compaction signature unknown.** Do not invent a log pattern for compaction. If real logs do not yield a reliable signature during build, ship with compaction as `not detected` and say so (§4.2, §4.5). A wrong guess here would silently misattribute calls.
- **Log format drift.** `agy` is under active development (CLI 1.5.22 shipped Dec 2, 1.5.23 Dec 3). Log line formats may change between versions; the classifier must degrade gracefully — unmatched model-request lines land in `unclassified` and are shown, never dropped, and a spike in `unclassified` share is itself a signal to update the signature table. Pin the `agy` versions the tool was tested against in the README.
- **Huge logs.** Stream line-by-line; never read a whole file into memory. A user with weeks of logs can have hundreds of MB.
- **Symlink / newest file.** `cli.log` symlinks to the newest `cli-*.log`; when a directory is given, read all matching files, not just the symlink target.
- **Timezone.** `--since` filtering by file mtime uses the local timezone; line dates (if present) should be parsed as UTC unless the log states otherwise — document whichever the implementation uses. **Assumption:** log lines carry no explicit timezone marker; verify against real logs during build.
- **Kill signal — Google fixes #1886 first.** If Google closes #1886 with a fix, the project loses its reason to exist. That is the kill signal, not a reason to delay: ship while the issue is open. Do not build v2 if the kill signal hits (§1.4).
- **The 4× custom-agent multiplier is already fixed.** Issue #1890 (custom agents burned quota 4.00× per token) was confirmed reverted Nov 30 — do not present it as a live drain in the README or launch posts; it is evidence that public receipts move Google, not a current bug.
- **No paid tier.** Payer clarity 1, revenue potential 1 — no one has said they would pay for a quota receipt. Do not pitch a paid tier in v1 (or v2). If receipts take off, the only monetization-shaped follow-up is evidence for tracker #20 — a separate decision, not this project.

---

## 8. Publish and launch checklist

### 8.1 Pre-publish verification

- [ ] `npm view agy-autopsy` returns 404 (name free) — if taken, fall back to the next name in §7 and re-verify.
- [ ] GitHub repo search for `agy-autopsy` shows no conflicting repo.
- [ ] `npm run build` clean, `npm test` green, reference-fixture validation within ±2%.
- [ ] README contains: install, example receipt, #1886 reference case, privacy rule, unofficial / not-affiliated line.
- [ ] `package.json`: `bin`, `files` (dist only — never ship fixtures or real logs), `engines node >=22`, MIT license field, keywords from the bootstrap's tag set 1 (`antigravity, agy, gemini, quota, cli, typescript, developer-tools, cost-transparency, ai-agents`).

### 8.2 Publish (day 0)

- [ ] Create public GitHub repo `maxya/agy-autopsy`; push `main`; tag `v0.1.0`.
- [ ] `npm publish` as `0.1.0`. Verify `npx agy-autopsy --help` works from a clean machine (no local link).
- [ ] Post a comment on **GitHub issue #1886** with the tool and the reference receipt (use description option 3 from the bootstrap: "55% of model calls in one user's logs were safety checks they never saw. Run this and get your own number.").
- [ ] Post on X (description option 1 or 6 from the bootstrap).
- [ ] Post in the Google AI Developers Forum compaction thread.

### 8.3 Kill-test window (30 days from publish)

- **Day 7:** if zero receipts posted and <20 stars, post once more (X + #1886 comment with a second user's numbers if any exist). No more launch posts after that.
- **Day 30:** count stars + posted receipts. **Pass = ≥100 stars OR ≥5 posted receipts** (in #1886, on X, or in the Google AI Developers Forum thread). Otherwise kill — archive the repo note, move on; the evidence stays in the tracker for #20.
- **Kill signal at any point:** nobody posts a receipt, or Google fixes the drain first (closes #1886 with a fix) — stop, do not build v2.

### 8.4 After v1 (only if the kill test passes)

1. Desktop log support (Windows path confirmed; macOS/Linux paths to be verified, not guessed).
2. `agy usage --json` anchoring: optional `--before` / `--after` snapshots so the receipt can show quota-percentage drop alongside the log attribution.
3. Compaction attribution as a first-class class once the log signature is confirmed against real logs.
4. Trend mode: `agy-autopsy --history` — per-day monitor share over the log dir, to show the drain getting worse (or fixed).
5. No paid tier in v1 or v2.

---

## 9. Explicitly out of scope for v1

- Live monitoring, alerting, or a daemon — the tool runs once, after the fact, and exits.
- Quota saving, proxying, or modifying the Antigravity runtime in any way.
- Calling any Google API or using any credential / OAuth token.
- Billing disputes, cost estimates in dollars, or quota-percentage predictions — the tool reports log counts and character totals only; it does not know the user's plan limits.
- Desktop log support (Windows/macOS/Linux) — post-v1, §8.4.
- `agy usage --json` anchoring — post-v1, §8.4.
- Compaction attribution as a first-class class — only if the signature is confirmed against real logs; otherwise `not detected` (§4.2).
- Trend / history mode (`--history`) — post-v1.
- A paid tier, pricing page, or any monetization — exposure only.
- Dumping, printing, or saving raw log content, trajectory text, or `reason` fields, under any flag (§4.6).
