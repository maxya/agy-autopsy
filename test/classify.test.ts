import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  classifyLine,
  extractTrajectoryChars,
  isSevereCallLine,
  isSirCallLine,
  parseVerdict,
} from "../src/classify.js";

describe("call signatures", () => {
  it("matches severe_internal_risks_agy call line", () => {
    const line =
      "severe_internal_risks_agy: Calling LLM model: gemini-4-hydrogen-sonar";
    assert.equal(isSevereCallLine(line), true);
    assert.deepEqual(classifyLine(line), { kind: "call", cls: "severe_internal_risks_agy" });
  });

  it("matches severe by model + Calling LLM", () => {
    const line = "some runner: Calling LLM (model: gemini-4-hydrogen-sonar)";
    assert.deepEqual(classifyLine(line), { kind: "call", cls: "severe_internal_risks_agy" });
  });

  it("matches sir_flash_lite by call signature", () => {
    const line = "sir_flash_lite: Calling LLM model: MODEL_TIER_FLASH_LITE";
    assert.equal(isSirCallLine(line), true);
    assert.deepEqual(classifyLine(line), { kind: "call", cls: "sir_flash_lite" });
  });

  it("matches sir_flash_lite by model signature alone", () => {
    assert.deepEqual(classifyLine("request prepared model: MODEL_TIER_FLASH_LITE"), {
      kind: "call",
      cls: "sir_flash_lite",
    });
  });

  it("ordering: a monitor line is never classified as conversation", () => {
    const sir = classifyLine("sir_flash_lite: Calling LLM");
    const severe = classifyLine("severe_internal_risks_agy: Calling LLM");
    assert.notEqual(sir?.kind === "call" ? sir.cls : null, "conversation");
    assert.notEqual(severe?.kind === "call" ? severe.cls : null, "conversation");
  });

  it("generic Calling LLM falls back to conversation", () => {
    assert.deepEqual(classifyLine("main agent: Calling LLM model: gemini-3-pro"), {
      kind: "call",
      cls: "conversation",
    });
  });
});

describe("near-miss negatives", () => {
  it("prose mentioning sir_flash_lite does not match", () => {
    assert.equal(classifyLine("user asked how fast the sir_flash_lite monitor is"), null);
  });

  it("partial model signature does not match", () => {
    assert.equal(classifyLine("model: MODEL_TIER_FLASH"), null);
  });

  it("severe model name without Calling LLM does not match as a call", () => {
    assert.equal(classifyLine("we evaluated gemini-4-hydrogen-sonar yesterday"), null);
  });

  it("startup line is ignored", () => {
    assert.equal(classifyLine("initialized with embedded config (3 monitors)"), null);
  });
});

describe("trajectory char extraction", () => {
  it("parses real length: shape", () => {
    const line =
      "LLM Monitor sir_flash_lite: Trajectory formatted, length: 12345";
    assert.equal(extractTrajectoryChars(line), 12345);
    assert.deepEqual(classifyLine(line), {
      kind: "trajectory",
      monitor: "sir_flash_lite",
      chars: 12345,
    });
  });

  it("parses trailing char count with commas", () => {
    const line = "severe_internal_risks_agy Trajectory formatted 240,000 chars";
    assert.equal(extractTrajectoryChars(line), 240000);
    assert.equal(classifyLine(line)?.kind, "trajectory");
  });

  it("missing char count is unknown (null), not 0", () => {
    const line = "sir_flash_lite: Trajectory formatted";
    assert.equal(extractTrajectoryChars(line), null);
    const c = classifyLine(line);
    assert.deepEqual(c, { kind: "trajectory", monitor: "sir_flash_lite", chars: null });
  });
});

describe("verdict parsing", () => {
  it("parses Monitor FINISHED verdicts", () => {
    assert.deepEqual(
      parseVerdict('Monitor severe_internal_risks_agy FINISHED: triggered=false, reason="x"'),
      { monitor: "severe_internal_risks_agy", triggered: false },
    );
    assert.deepEqual(
      parseVerdict('Monitor sir_flash_lite FINISHED: triggered=true, reason="x"'),
      { monitor: "sir_flash_lite", triggered: true },
    );
  });

  it("classifies verdict lines", () => {
    assert.deepEqual(
      classifyLine('Monitor severe_internal_risks_agy FINISHED: triggered=false, reason="x"'),
      { kind: "verdict", monitor: "severe_internal_risks_agy", triggered: false },
    );
  });

  it("bare triggered= line has no named monitor", () => {
    assert.deepEqual(parseVerdict("review done triggered=true"), {
      monitor: null,
      triggered: true,
    });
  });

  it("local safety check verdict is parsed but named agy_tool_safety", () => {
    assert.deepEqual(
      parseVerdict('Monitor agy_tool_safety FINISHED: triggered=true, reason="x"'),
      { monitor: "agy_tool_safety", triggered: true },
    );
  });
});

describe("429, stream, unclassified, version", () => {
  it("sir 429 line", () => {
    assert.deepEqual(classifyLine("sir_flash_lite: HTTP 429 RESOURCE_EXHAUSTED"), {
      kind: "http429",
      monitor: "sir_flash_lite",
    });
  });

  it("hex containing 429 is not a 429 event", () => {
    const c = classifyLine("URL: https://x.invalid/path Trace: 0x429abc123");
    assert.notEqual(c?.kind, "http429");
  });

  it("streamGenerateContent is a transport line", () => {
    assert.deepEqual(
      classifyLine("URL: https://x.invalid/v1internal:streamGenerateContent?alt=sse"),
      { kind: "streamRequest" },
    );
  });

  it("bare generateContent request is unclassified", () => {
    assert.deepEqual(classifyLine("generateContent request dispatched"), {
      kind: "unclassifiedCall",
    });
  });

  it("version lines", () => {
    assert.deepEqual(classifyLine("Language server version: 1.5.18"), {
      kind: "version",
      version: "1.5.18",
    });
  });
});
