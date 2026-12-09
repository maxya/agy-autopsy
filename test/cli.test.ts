import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
// Compiled test lives in dist-test/test/; repo root is two levels up.
const root = fileURLToPath(new URL("../../", import.meta.url));
const cli = join(root, "dist", "cli.js");
const fixtures = join(root, "test", "fixtures");

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function run(args: string[]): Promise<RunResult> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [cli, ...args]);
    return { code: 0, stdout, stderr };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return { code: e.code ?? -1, stdout: e.stdout ?? "", stderr: e.stderr ?? "" };
  }
}

const tiny = join(fixtures, "tiny-mixed.log");
const lowDrain = join(fixtures, "low-drain.log");
const reference = join(fixtures, "reference-10950.log");

describe("tiny fixture end-to-end (exit 2, drain detected)", () => {
  it("prints the receipt with hand-computed totals", async () => {
    const r = await run([tiny]);
    assert.equal(r.code, 2);
    assert.match(r.stdout, /Antigravity quota autopsy — logs Nov 27, 2026 \(agy 1\.5\.18\)/);
    assert.match(r.stdout, /Model requests: 8/);
    assert.match(r.stdout, /conversation:\s+2 calls \(25\.0%\)/);
    assert.match(r.stdout, /sir_flash_lite \(pre-check\):\s+2 calls \(25\.0%\) — 3K chars/);
    assert.match(
      r.stdout,
      /severe_internal_risks_agy \(review\):\s+3 calls \(37\.5%\) — 18K chars/,
    );
    assert.match(r.stdout, /compaction re-processing: not detected/);
    assert.match(r.stdout, /unclassified:\s+1 calls \(12\.5%\)/);
    assert.match(r.stdout, /Safety-monitor share of model requests: 62\.5%/);
    assert.match(r.stdout, /Stage-3 reviews: 3 — triggered=false \(false positive\): 1\/2 \(50\.0%\)/);
    assert.match(r.stdout, /429 episodes: 1 window with 1 pre-check 429s → 3 reviews/);
    assert.match(r.stdout, /Reference: https:\/\/github\.com\/google-antigravity\/antigravity-cli\/issues\/1886/);
  });

  it("never prints log content (privacy rule §4.6)", async () => {
    const r = await run([tiny]);
    assert.equal(r.stdout.includes("must never appear"), false);
    assert.equal(r.stderr.includes("must never appear"), false);
  });

  it("--json parity with the text receipt", async () => {
    const r = await run([tiny, "--json"]);
    assert.equal(r.code, 2);
    const j = JSON.parse(r.stdout);
    assert.equal(j.totalModelRequests, 8);
    assert.equal(j.classes.sir_flash_lite.calls, 2);
    assert.equal(j.classes.sir_flash_lite.chars, 3000);
    assert.equal(j.classes.conversation.chars, null);
    assert.equal(j.classes.compaction.calls, 0);
    assert.equal(j.monitorShare, 62.5);
    assert.deepEqual(j.stage3Reviews, {
      total: 3,
      triggeredTrue: 1,
      triggeredFalse: 1,
      unknown: 1,
      falsePositiveRate: 50.0,
    });
    assert.equal(j.episodes.length, 1);
    assert.equal(j.episodes[0].preCheck429s, 1);
    assert.equal(j.episodes[0].reviews, 3);
    assert.equal(j.episodes[0].windowStart, "2026-11-27T05:00:00.000Z");
    assert.match(j.reference, /issues\/1886$/);
  });

  it("--save writes the same receipt as stdout", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agy-autopsy-test-"));
    const savePath = join(dir, "receipt.md");
    const r = await run([tiny, "--save", savePath]);
    assert.equal(r.code, 2);
    assert.equal(await readFile(savePath, "utf8"), r.stdout);
  });

  it("--verbose prints per-file counts to stderr only", async () => {
    const r = await run([tiny, "--verbose"]);
    assert.match(r.stderr, /tiny-mixed\.log: 8 model requests/);
    assert.equal(r.stderr.includes("must never appear"), false);
  });

  it("--since filters lines by date on an explicit file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agy-autopsy-test-"));
    const copy = join(dir, "tiny-mixed.log");
    await writeFile(copy, await readFile(tiny));
    const mtime = new Date("2026-12-05T00:00:00Z");
    await utimes(copy, mtime, mtime);

    const kept = await run([copy, "--since", "2026-11-27"]);
    assert.equal(kept.code, 2); // all lines dated Nov 27 are on/after Nov 27

    const dropped = await run([copy, "--since", "2026-11-28"]);
    assert.equal(dropped.code, 1);
    assert.match(dropped.stderr, /no usable logs found/);
  });
});

describe("low-drain fixture (exit 0)", () => {
  it("monitor share 20% exits 0", async () => {
    const r = await run([lowDrain]);
    assert.equal(r.code, 0);
    assert.match(r.stdout, /Model requests: 5/);
    assert.match(r.stdout, /Safety-monitor share of model requests: 20\.0%/);
    assert.match(r.stdout, /no verdicts recorded/);
  });
});

describe("empty inputs (exit 1)", () => {
  it("empty dir", async () => {
    const r = await run([join(fixtures, "empty-dir")]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /no usable logs found/);
  });

  it("dir with only non-log files", async () => {
    const dir = await mkdtemp(join(tmpdir(), "agy-autopsy-test-"));
    await writeFile(join(dir, "notes.txt"), "hello\n");
    const r = await run([dir]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /no usable logs found/);
  });

  it("missing path", async () => {
    const r = await run([join(tmpdir(), "agy-autopsy-does-not-exist-1886")]);
    assert.equal(r.code, 1);
  });
});

describe("CLI surface", () => {
  it("--version exits 0 and prints the package.json version", async () => {
    const r = await run(["--version"]);
    assert.equal(r.code, 0);
    // Expected version derived from package.json (the publish canonical), not a
    // literal — a bump only touches package.json + src/version.ts (via
    // `make version`), and this assertion doubles as their sync gate.
    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
      version: string;
    };
    assert.equal(r.stdout.trim(), `agy-autopsy ${pkg.version}`);
  });

  it("--help exits 0 with usage", async () => {
    const r = await run(["--help"]);
    assert.equal(r.code, 0);
    assert.match(r.stdout, /Usage: agy-autopsy/);
    assert.match(r.stdout, /--since/);
  });

  it("unknown flag is a usage error (exit 1)", async () => {
    const r = await run(["--bogus"]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /unknown flag/);
  });

  it("invalid --since date is a usage error (exit 1)", async () => {
    const r = await run([tiny, "--since", "not-a-date"]);
    assert.equal(r.code, 1);
  });
});

describe("reference fixture (CodingPass shape, ±2% gate §6.3)", () => {
  it("reproduces the published counts", async () => {
    const r = await run([reference, "--json"]);
    assert.equal(r.code, 2);
    const j = JSON.parse(r.stdout);

    // Exact by construction; the ±2% gate is asserted against the
    // published CodingPass numbers (10,950 / 5,652 / 379 / 55.1%).
    assert.equal(j.totalModelRequests, 10950);
    assert.equal(j.classes.conversation.calls, 4919);
    assert.equal(j.classes.sir_flash_lite.calls, 5652);
    assert.equal(j.classes.severe_internal_risks_agy.calls, 379);
    assert.equal(j.classes.sir_flash_lite.chars, 111_000_000);
    assert.equal(j.classes.severe_internal_risks_agy.chars, 91_400_000);
    assert.ok(Math.abs(j.monitorShare - 55.1) <= 55.1 * 0.02, `monitorShare=${j.monitorShare}`);
    assert.equal(j.stage3Reviews.triggeredFalse, 366);
    assert.equal(j.stage3Reviews.triggeredTrue, 0);
    assert.equal(j.stage3Reviews.unknown, 13);
    assert.equal(j.stage3Reviews.falsePositiveRate, 100.0);
    assert.equal(j.episodes.length, 1);
    assert.equal(j.episodes[0].preCheck429s, 994);
    assert.equal(j.episodes[0].reviews, 100);
  });

  it("text receipt shows the CodingPass-shaped numbers", async () => {
    const r = await run([reference]);
    assert.equal(r.code, 2);
    assert.match(r.stdout, /logs Nov 27–Dec 3, 2026 \(agy 1\.5\.17\)/);
    assert.match(r.stdout, /Model requests: 10,950/);
    assert.match(r.stdout, /conversation:\s+4,919 calls \(44\.9%\)/);
    assert.match(r.stdout, /sir_flash_lite \(pre-check\):\s+5,652 calls \(51\.6%\) — 111M chars/);
    assert.match(
      r.stdout,
      /severe_internal_risks_agy \(review\):\s+379 calls \(3\.5%\) — 91\.4M chars/,
    );
    assert.match(r.stdout, /Safety-monitor share of model requests: 55\.1%/);
    assert.match(r.stdout, /triggered=false \(false positive\): 366\/366 \(100\.0%\)/);
    assert.match(r.stdout, /429 episodes: 1 window with 994 pre-check 429s → 100 reviews/);
  });
});
