/**
 * Log discovery (Implementation Guide §2/§5.1).
 *
 * Resolves the input: explicit files, explicit directories, or the
 * default `~/.gemini/antigravity-cli/log`. Directory mode reads every
 * `*.log` file in the directory (a superset of the canonical
 * `cli-*.log` set, which also covers fixture dirs in tests) except a
 * bare `cli.log` entry — that name is a symlink to the newest
 * `cli-*.log`, and counting both would double-count that file.
 *
 * `--since` filters directory-expanded files by mtime; explicit files
 * are always taken as named, and `--since` then filters their lines by
 * line date in the parser (§5.2). Missing/unreadable paths are skipped;
 * an empty result is returned (not a throw) so the CLI can exit 1.
 */
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const DEFAULT_LOG_DIR = join(".gemini", "antigravity-cli", "log");

export interface DiscoveredFile {
  path: string;
  mtime: Date;
}

export function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return join(homedir(), path.slice(2));
  return path;
}

export function defaultLogDir(): string {
  return join(homedir(), DEFAULT_LOG_DIR);
}

async function statOrNull(path: string) {
  try {
    return await stat(path);
  } catch {
    return null;
  }
}

export async function discoverLogFiles(
  inputs: string[],
  options: { since?: Date } = {},
): Promise<DiscoveredFile[]> {
  const targets = inputs.length > 0 ? inputs : [defaultLogDir()];
  const found: DiscoveredFile[] = [];
  const seen = new Set<string>();

  const push = (path: string, mtime: Date) => {
    const key = resolve(path);
    if (!seen.has(key)) {
      seen.add(key);
      found.push({ path: key, mtime });
    }
  };

  for (const raw of targets) {
    const path = resolve(expandHome(raw));
    const st = await statOrNull(path);
    if (!st) continue;

    if (st.isDirectory()) {
      let entries: string[];
      try {
        entries = await readdir(path);
      } catch {
        continue;
      }
      const files: DiscoveredFile[] = [];
      for (const entry of entries) {
        if (!entry.endsWith(".log")) continue;
        if (entry === "cli.log") continue; // symlink to newest cli-*.log; avoid double-count
        const full = join(path, entry);
        const fst = await statOrNull(full);
        if (!fst || !fst.isFile()) continue;
        if (options.since && fst.mtime.getTime() < options.since.getTime()) continue;
        files.push({ path: resolve(full), mtime: fst.mtime });
      }
      files.sort((a, b) => a.mtime.getTime() - b.mtime.getTime() || a.path.localeCompare(b.path));
      for (const f of files) push(f.path, f.mtime);
    } else if (st.isFile()) {
      push(path, st.mtime);
    }
  }

  return found;
}
