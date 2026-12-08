import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Tiny .env parser: KEY=VALUE per line, "#" comments, optional quotes. No interpolation.
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^export\s+/, "");
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.length > 1 && value.endsWith(quote)) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, ""); // trailing comment on an unquoted value
    }
    out[key] = value;
  }
  return out;
}

// Reads .env if it exists, otherwise .env.example. Variables already in process.env win.
// Returns the name of the file that was used (or null).
export function loadEnv(rootDir: string): string | null {
  const file = [".env", ".env.example"].find((name) => existsSync(join(rootDir, name)));
  if (!file) return null;
  for (const [key, value] of Object.entries(parseEnv(readFileSync(join(rootDir, file), "utf8")))) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
  return file;
}
