// env.mjs — load KEY=VALUE pairs from a .env file (if present) without clobbering real env.
//
// No dotenv dependency. Looks for .env in cwd by default; pass explicit paths to override.
// Existing process.env values always win, so CI/shell exports take precedence over the file.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export function loadEnv(paths = [resolve(process.cwd(), ".env")]) {
  for (const path of paths) {
    let lines;
    try { lines = readFileSync(path, "utf8").split("\n"); } catch { continue; }
    for (const line of lines) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
      if (m && process.env[m[1]] === undefined) {
        process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
      }
    }
    return path; // first readable file wins
  }
  return null;
}
