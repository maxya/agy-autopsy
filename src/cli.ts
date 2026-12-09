#!/usr/bin/env node
/**
 * agy-autopsy CLI — argument parsing, exit-code mapping, orchestration
 * only (Implementation Guide §2/§5). No classification logic here.
 *
 * Exit codes (§5.4): 0 receipt produced (monitor share < 25%);
 * 1 no usable logs found or usage error; 2 drain detected
 * (safety-monitor share ≥ 25%) — the receipt is printed in full first.
 */
import { writeFile } from "node:fs/promises";
import { aggregate, isDrainDetected } from "./aggregate.js";
import { defaultLogDir, discoverLogFiles } from "./logDiscovery.js";
import { parseFiles } from "./parser.js";
import { formatJsonReceipt, formatTextReceipt } from "./receipt.js";
import { VERSION } from "./version.js";

const USAGE = `Usage: agy-autopsy [options] [logdir | logfiles...]

Parse Antigravity CLI (agy) logs and print a one-page quota receipt:
what share of your model requests went to hidden safety monitors.

Arguments:
  [logdir | files...]   Log directory or explicit cli-*.log files.
                        Default: ~/.gemini/antigravity-cli/log

Options:
  --since YYYY-MM-DD    Only include logs / lines on or after this date
  --json                Print the machine-readable receipt as JSON
  --save <file>         Also write the receipt to <file>
  --verbose             Print matched model-request counts per file (stderr)
  --help, -h            Show this help
  --version, -V         Print version and exit 0

Exit codes: 0 = receipt produced, monitor share < 25%
            1 = no usable logs found, or usage error
            2 = drain detected (safety-monitor share >= 25%)

unofficial community tool, not affiliated with or endorsed by Google
`;

interface CliOptions {
  inputs: string[];
  since?: Date;
  json: boolean;
  save?: string;
  verbose: boolean;
  help: boolean;
  version: boolean;
}

class UsageError extends Error {}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    inputs: [],
    json: false,
    verbose: false,
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const [flag, inlineValue] = splitFlag(arg);
    switch (flag) {
      case "--help":
      case "-h":
        opts.help = true;
        break;
      case "--version":
      case "-V":
        opts.version = true;
        break;
      case "--json":
        opts.json = true;
        break;
      case "--verbose":
        opts.verbose = true;
        break;
      case "--since": {
        const value = inlineValue ?? argv[++i];
        if (!value) throw new UsageError("--since requires a YYYY-MM-DD date");
        const date = parseSinceDate(value);
        if (!date) throw new UsageError(`invalid --since date "${value}" (expected YYYY-MM-DD)`);
        opts.since = date;
        break;
      }
      case "--save": {
        const value = inlineValue ?? argv[++i];
        if (!value) throw new UsageError("--save requires a file path");
        opts.save = value;
        break;
      }
      default:
        if (flag.startsWith("-") && flag !== "-") {
          throw new UsageError(`unknown flag: ${flag}`);
        }
        opts.inputs.push(arg);
    }
  }
  return opts;
}

function splitFlag(arg: string): [string, string | undefined] {
  const eq = arg.indexOf("=");
  if (arg.startsWith("--") && eq > 0) return [arg.slice(0, eq), arg.slice(eq + 1) || undefined];
  return [arg, undefined];
}

/** --since is a UTC calendar date; log lines before it are excluded. */
function parseSinceDate(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

async function main(argv: string[]): Promise<number> {
  let opts: CliOptions;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(`agy-autopsy: ${err.message}\n\n${USAGE}`);
      return 1;
    }
    throw err;
  }

  if (opts.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  if (opts.version) {
    process.stdout.write(`agy-autopsy ${VERSION}\n`);
    return 0;
  }

  const files = await discoverLogFiles(opts.inputs, { since: opts.since });
  if (files.length === 0) {
    const where = opts.inputs.length > 0 ? opts.inputs.join(", ") : defaultLogDir();
    console.error(`agy-autopsy: no usable logs found in ${where}`);
    return 1;
  }

  const parsed = await parseFiles(files, { since: opts.since });
  if (parsed.calls.length === 0) {
    console.error("agy-autopsy: no usable logs found (no model requests in the log files)");
    return 1;
  }

  if (opts.verbose) {
    for (const f of parsed.perFile) {
      console.error(`agy-autopsy: ${f.file}: ${f.calls} model requests`);
    }
  }

  const receipt = aggregate(parsed.calls, parsed.events429, {
    logRange: parsed.logRange,
    versions: parsed.versions,
  });
  const output = opts.json ? formatJsonReceipt(receipt) : formatTextReceipt(receipt);
  process.stdout.write(output);

  if (opts.save) {
    try {
      await writeFile(opts.save, output, "utf8");
    } catch (err) {
      console.error(`agy-autopsy: could not write --save file: ${(err as Error).message}`);
      return 1;
    }
  }

  return isDrainDetected(receipt) ? 2 : 0;
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    console.error(`agy-autopsy: ${(err as Error).message ?? String(err)}`);
    process.exitCode = 1;
  });
