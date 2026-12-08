// Run a Postman collection folder by folder, each folder against its own scenario.
//   npm run postman:run -- --collection "<path or id>" [--engine stub|postman] [--bonus]
//
// For every folder it: starts the stand-in for that folder's scenario, runs the folder with the
// Postman CLI against the gateway, prints the upstream calls the gateway made, stops the stand-in,
// and ends with a summary table. Plain Node, no dependencies.
//
// Which scenario a folder uses comes from postman/run-matrix.json (keys are folder names, matched
// ignoring case and spacing around the name). A folder that is not listed runs against checkin-dev.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const isWin = process.platform === "win32";
const DEFAULT_SCENARIO = "checkin-dev";
const DEFAULT_COLLECTION = "postman/collections/Check-in with eligibility";
const DEFAULT_MATRIX = "postman/run-matrix.json";
const INJECTED = new Set(["checkin-outage", "checkin-slow", "checkin-appointments-outage"]);

const USAGE = `Run a Postman collection folder by folder, each against its own scenario.

Usage: npm run postman:run -- --collection <path or id> [options]

  --collection <path|id>  A collection folder on disk, or a Postman collection id (needs: postman login).
  --engine stub|postman   Stand-in to use. stub is the default (or the SIM_ENGINE variable).
                          postman serves the files in postman/simulations/ with the Postman CLI.
  --matrix <file>         Folder -> scenario map. Default: ${DEFAULT_MATRIX}
  --folder <name>         Run only this folder (repeat the flag for several). Default: all of them.
  --bonus                 Also run the folders inside the "bonus" group.
  --list                  Show the folders and their scenarios, then stop. Without --collection it
                          prints the folder -> scenario map from the matrix file.
  -h, --help              Show this text.

It stops any stand-in that is already running on SIM_PORT, starts one per folder, and stops it again.
The gateway must be running (npm run up). If it is not, this script starts it and stops it at the end.`;

// ------------------------------------------------------------------ small helpers

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const c = { green: paint(32), red: paint(31), yellow: paint(33), dim: paint(2), bold: paint(1) };
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;]*m/g, "");

class UserError extends Error {
  constructor(message, hint = "", code = 2) {
    super(message);
    this.hint = hint;
    this.code = code;
  }
}

function parseEnv(text) {
  const out = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^export\s+/, "");
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    let value = line.slice(eq + 1).trim();
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.length > 1 && value.endsWith(quote)) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, "");
    out[line.slice(0, eq).trim()] = value;
  }
  return out;
}

// Same order the other scripts use: process environment, then .env, then .env.example.
function gatewayPort() {
  const envFile = [".env", ".env.example"].find((name) => fs.existsSync(path.join(root, name)));
  const file = envFile ? parseEnv(fs.readFileSync(path.join(root, envFile), "utf8")) : {};
  const raw = process.env.GATEWAY_PORT || file.GATEWAY_PORT || "4400";
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new UserError(`GATEWAY_PORT is not a valid port: "${raw}".`, "Use a whole number from 1 to 65535.");
  }
  return port;
}

// On Windows the Postman CLI is a .cmd shim, which needs a shell, so arguments with spaces get quotes.
const shellArgs = (args) => (isWin ? args.map((a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)) : args);

function postmanSync(args) {
  return spawnSync("postman", shellArgs(args), { cwd: root, encoding: "utf8", shell: isWin, maxBuffer: 64 * 1024 * 1024 });
}

// Runs one of the sibling dev scripts (dev-sim, dev-gateway) and shows its output.
function devScript(name, args, { quiet = false } = {}) {
  const res = spawnSync(process.execPath, [path.join(root, "scripts", name), ...args], {
    cwd: root,
    encoding: "utf8",
    env: process.env,
  });
  if (!quiet) {
    if (res.stdout) process.stdout.write(res.stdout);
    if (res.stderr) process.stderr.write(res.stderr);
  }
  return res;
}

async function gatewayHealthy(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
    return res.status === 200;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ postman CLI checks

function requirePostmanCli() {
  const res = postmanSync(["--version"]);
  if (res.error || res.status !== 0) {
    throw new UserError(
      "The Postman CLI is not installed (or not on your PATH).",
      [
        "Install it:   npm install -g postman-cli",
        "More options: https://learn.postman.com/docs/postman-cli/postman-cli-installation/",
        "Then run this again. A collection folder on disk runs without signing in.",
        "A collection id from Postman needs:  postman login",
      ].join("\n"),
    );
  }
  return res.stdout.trim();
}

function signedIn() {
  const res = postmanSync(["whoami"]);
  const text = `${res.stdout ?? ""}${res.stderr ?? ""}`;
  return !res.error && !/No Postman account details/i.test(text);
}

// ------------------------------------------------------------------ collection and matrix

function resolveCollection(arg) {
  const wanted = arg ?? (fs.existsSync(path.join(root, DEFAULT_COLLECTION)) ? DEFAULT_COLLECTION : null);
  if (!wanted) {
    throw new UserError(
      "Say which collection to run.",
      [
        'Example: npm run postman:run -- --collection "<collection id>"',
        "         (a collection in your Postman workspace; sign in first with: postman login)",
        '   or:   npm run postman:run -- --collection "postman/collections/<folder name>"',
      ].join("\n"),
    );
  }
  for (const candidate of [path.resolve(process.cwd(), wanted), path.resolve(root, wanted)]) {
    if (fs.existsSync(candidate)) return { target: candidate, local: true, label: path.relative(root, candidate) || candidate };
  }
  return { target: wanted, local: false, label: wanted };
}

function loadMatrix(file) {
  const full = path.resolve(root, file);
  if (!fs.existsSync(full)) throw new UserError(`Matrix file not found: ${file}`, `The default lives at ${DEFAULT_MATRIX}.`);
  let data;
  try {
    data = JSON.parse(fs.readFileSync(full, "utf8"));
  } catch (err) {
    throw new UserError(`${file} is not valid JSON: ${err.message}`);
  }
  const map = new Map();
  for (const [key, value] of Object.entries(data)) {
    if (key.startsWith("_") || typeof value !== "string") continue;
    map.set(key.trim().toLowerCase(), value.trim());
  }
  return map;
}

// Folders of the collection, in order. A folder that only holds folders (the "bonus" group) is expanded.
// postman collection get --json reads a local collection folder and a cloud collection id the same way.
function listFolders(collection, matrix, withBonus) {
  const res = postmanSync(["collection", "get", collection.target, "--json"]);
  let tree = null;
  if (!res.error && res.status === 0) {
    try {
      tree = JSON.parse(res.stdout);
    } catch {
      tree = null;
    }
  }
  const isFolder = (item) => item.$kind === "collection" || Array.isArray(item.items);
  const found = [];
  if (tree) {
    for (const item of tree.items ?? []) {
      if (!isFolder(item)) continue;
      const children = item.items ?? [];
      const group = children.length > 0 && children.every(isFolder);
      if (group) {
        for (const child of children) found.push({ path: `${item.name}/${child.name}`, name: child.name, group: item.name });
      } else {
        found.push({ path: item.name, name: item.name, group: null });
      }
    }
  } else {
    // Could not read the collection (for example a cloud id and no sign-in): fall back to the matrix names.
    console.log(c.yellow("!") + " Could not read the folder list, so using the names in the matrix file instead.");
    for (const key of matrix.keys()) found.push({ path: key, name: key, group: null });
  }
  // A collection with requests but no folders (like "Healthcare gateway") runs as a whole, against the default scenario.
  if (tree && found.length === 0 && (tree.items ?? []).length > 0) found.push({ path: "(all requests)", name: "(all requests)", group: null, whole: true });
  const skipped = [];
  const folders = found.filter((f) => {
    if (f.group && !withBonus) {
      if (!skipped.includes(f.group)) skipped.push(f.group);
      return false;
    }
    return true;
  });
  return { folders, skipped };
}

function scenarioFor(folder, matrix) {
  if (folder.whole) return DEFAULT_SCENARIO;
  const full = folder.path.trim().toLowerCase();
  const leaf = folder.name.trim().toLowerCase();
  return matrix.get(full) ?? matrix.get(leaf) ?? DEFAULT_SCENARIO;
}

function simulationFile(scenario) {
  for (const candidate of [`postman/simulations/${scenario}.sim.yaml`, `postman/simulations/${scenario}/${scenario}.sim.yaml`]) {
    if (fs.existsSync(path.join(root, candidate))) return candidate;
  }
  return null;
}

// ------------------------------------------------------------------ running one folder

// Runs the collection folder and returns { exitCode, output }. The output is shown as it arrives.
function runFolder(collection, folder, port) {
  const args = ["collection", "run", collection.target];
  if (!folder.whole) args.push("-i", folder.path);
  args.push("--env-var", `baseUrl=http://localhost:${port}`);
  return new Promise((resolve) => {
    const child = spawn("postman", shellArgs(args), { cwd: root, shell: isWin, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    const take = (stream, sink) =>
      stream.on("data", (chunk) => {
        const text = chunk.toString();
        output += text;
        sink.write(text);
      });
    take(child.stdout, process.stdout);
    take(child.stderr, process.stderr);
    child.on("error", (err) => resolve({ exitCode: 127, output: `${output}\n${err.message}` }));
    child.on("close", (code) => resolve({ exitCode: code ?? 1, output }));
  });
}

// The CLI prints a table row like "|   assertions |   3 |   0 |": executed, failed.
function readCounts(output) {
  const text = stripAnsi(output);
  const row = (label) => {
    const m = text.match(new RegExp(`\\|\\s*${label}\\s*\\|\\s*(\\d+)\\s*\\|\\s*(\\d+)\\s*\\|`));
    return m ? { executed: Number(m[1]), failed: Number(m[2]) } : null;
  };
  return { assertions: row("assertions"), requests: row("requests") };
}

function verdict(run) {
  const { assertions, requests } = readCounts(run.output);
  if (!requests || requests.executed === 0) return { label: "ERROR", note: "no request ran", ok: false, assertions };
  const failed = run.exitCode !== 0 || (assertions?.failed ?? 0) > 0;
  if (failed) return { label: "FAIL", note: "", ok: false, assertions };
  if (!assertions || assertions.executed === 0) return { label: "NO TESTS", note: "nothing was asserted", ok: true, assertions };
  return { label: "PASS", note: "", ok: true, assertions };
}

// ------------------------------------------------------------------ main

async function main() {
  let parsed;
  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      options: {
        collection: { type: "string" },
        matrix: { type: "string", default: DEFAULT_MATRIX },
        engine: { type: "string" },
        folder: { type: "string", multiple: true },
        bonus: { type: "boolean", default: false },
        list: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    throw new UserError(err.message, USAGE);
  }
  const opts = parsed.values;
  if (opts.help) {
    console.log(USAGE);
    return 0;
  }
  const engine = opts.engine ?? process.env.SIM_ENGINE ?? "stub";
  if (!["stub", "postman"].includes(engine)) throw new UserError(`Unknown engine "${engine}".`, "Use stub or postman.");

  if (opts.list && !opts.collection && !fs.existsSync(path.join(root, DEFAULT_COLLECTION))) {
    const map = loadMatrix(opts.matrix);
    console.log(c.bold(`Folder -> scenario map (${opts.matrix})`));
    for (const [folder, scenario] of map) console.log(`  ${folder.padEnd(32)} ${scenario}`);
    console.log(c.dim("\nFolders not listed run against " + DEFAULT_SCENARIO + ". Add --collection <path|id> to list a real collection."));
    return 0;
  }

  const cli = requirePostmanCli();
  const collection = resolveCollection(opts.collection);
  if (!collection.local && !signedIn()) {
    throw new UserError(
      `"${collection.label}" is not a folder on disk, so the Postman CLI has to fetch it from Postman, and you are not signed in.`,
      [
        "Sign in:  postman login        (opens a browser; or: postman login --with-api-key <key>, with the key in an env var)",
        "Or run a collection folder on disk instead:",
        '  npm run postman:run -- --collection "postman/collections/<folder name>"',
        "The stub stand-in (npm run up) needs no Postman account at all.",
      ].join("\n"),
    );
  }
  const matrix = loadMatrix(opts.matrix);
  const port = gatewayPort();
  const { folders: all, skipped } = listFolders(collection, matrix, opts.bonus);
  let folders = all;
  if (opts.folder?.length) {
    const wanted = opts.folder.map((f) => f.trim().toLowerCase());
    folders = all.filter((f) => wanted.includes(f.name.toLowerCase()) || wanted.includes(f.path.toLowerCase()));
    if (folders.length === 0) {
      throw new UserError(`No folder matches ${opts.folder.map((f) => `"${f}"`).join(", ")}.`, `Folders: ${all.map((f) => f.path).join(", ")}`);
    }
  }
  if (folders.length === 0) throw new UserError("The collection has no folders to run.", "Each case needs its own folder, for example: approved, denied, duplicate.");

  console.log(c.bold("Postman collection run"));
  console.log(`  collection  ${collection.label}`);
  console.log(`  engine      ${engine}${engine === "postman" ? " (postman simulation run, from postman/simulations/)" : " (local stub)"}`);
  console.log(`  gateway     http://localhost:${port}`);
  console.log(`  postman     ${cli}`);
  if (skipped.length) console.log(c.dim(`  skipped     ${skipped.join(", ")} (add --bonus to include it)`));
  if (opts.list) {
    console.log("");
    for (const f of folders) console.log(`  ${f.path.padEnd(32)} ${scenarioFor(f, matrix)}`);
    return 0;
  }

  let startedGateway = false;
  if (!(await gatewayHealthy(port))) {
    console.log("\nThe gateway is not running, starting it.");
    const res = devScript("dev-gateway.mjs", ["start"]);
    if (res.status !== 0 || !(await gatewayHealthy(port))) {
      throw new UserError("The gateway did not start.", "Try: npm run doctor", 1);
    }
    startedGateway = true;
  }

  console.log(c.dim("\nThe upstream calls are printed for you to read. Whether a case made no write is enforced by npm test."));

  let aborted = false;
  const onSignal = () => {
    aborted = true;
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  const rows = [];
  try {
    for (const folder of folders) {
      if (aborted) break;
      const scenario = scenarioFor(folder, matrix);
      const target = engine === "postman" ? simulationFile(scenario) : scenario;
      console.log(`\n${c.bold("=".repeat(72))}\n${c.bold(`Folder: ${folder.path}`)}   scenario: ${scenario}   engine: ${engine}\n${"=".repeat(72)}`);
      devScript("dev-sim.mjs", ["stop"], { quiet: true }); // frees SIM_PORT, harmless when nothing runs
      if (!target) {
        console.log(`${c.red("✘")} No simulation file for ${scenario} in postman/simulations/. Use the stub engine or add the file.`);
        rows.push({ folder: folder.path, scenario, label: "ERROR", detail: "no simulation file", ok: false, seconds: 0 });
        continue;
      }
      const started = devScript("dev-sim.mjs", ["start", target, "--engine", engine]);
      if (started.status !== 0) {
        rows.push({ folder: folder.path, scenario, label: "ERROR", detail: "stand-in did not start", ok: false, seconds: 0 });
        continue;
      }
      const t0 = Date.now();
      const run = await runFolder(collection, folder, port);
      const seconds = (Date.now() - t0) / 1000;
      const v = verdict(run);
      console.log(`\n${c.bold("Upstream calls the gateway made (scenario " + scenario + ")")}`);
      const calls = devScript("dev-sim.mjs", ["calls"], { quiet: true });
      const text = (calls.stdout ?? "").trim();
      console.log(text ? text.split("\n").map((l) => `  ${l}`).join("\n") : c.dim("  (none)"));
      if (engine === "postman" && INJECTED.has(scenario)) {
        console.log(c.dim("  The Postman engine does not log injected failures, so the failing or slow call is not listed."));
      }
      devScript("dev-sim.mjs", ["stop"], { quiet: true });
      rows.push({ folder: folder.path, scenario, label: v.label, detail: v.note, ok: v.ok, assertions: v.assertions, seconds });
    }
  } finally {
    devScript("dev-sim.mjs", ["stop"], { quiet: true });
    if (startedGateway) devScript("dev-gateway.mjs", ["stop"], { quiet: true });
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }

  // ---- summary
  console.log(`\n${c.bold("Summary")}`);
  const w = Math.max(6, ...rows.map((r) => r.folder.length));
  const sw = Math.max(8, ...rows.map((r) => r.scenario.length));
  console.log(`  ${"Folder".padEnd(w)}  ${"Scenario".padEnd(sw)}  ${"Result".padEnd(8)}  ${"Assertions".padEnd(10)}  Time`);
  for (const r of rows) {
    const a = r.assertions ? `${r.assertions.executed - r.assertions.failed}/${r.assertions.executed}` : "-";
    const colour = r.label === "PASS" ? c.green : r.label === "NO TESTS" ? c.yellow : c.red;
    console.log(`  ${r.folder.padEnd(w)}  ${r.scenario.padEnd(sw)}  ${colour(r.label.padEnd(8))}  ${a.padEnd(10)}  ${r.seconds.toFixed(1)} s${r.detail ? c.dim(`  ${r.detail}`) : ""}`);
  }
  const passed = rows.filter((r) => r.ok).length;
  console.log(`\n${passed} of ${rows.length} folders ${passed === rows.length ? c.green("passed") : c.red("passed")}.`);
  if (rows.some((r) => r.label === "NO TESTS")) {
    console.log(c.yellow("!") + " A folder with no assertions cannot fail, so it proves nothing. Add tests to every request.");
  }
  if (aborted) console.log(c.yellow("!") + " Interrupted: the remaining folders did not run.");
  if (!startedGateway) console.log(c.dim("The stand-in is stopped. The gateway is still running: npm run down stops it."));
  return passed === rows.length && !aborted ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    if (err instanceof UserError) {
      console.error(`${c.red("✘")} ${err.message}`);
      if (err.hint) console.error(err.hint.split("\n").map((l) => `  ${l}`).join("\n"));
      process.exit(err.code);
    }
    console.error(err);
    process.exit(1);
  },
);
