// Shared helpers for the dev scripts (dev-sim, dev-gateway, up, down, call, doctor).
// Plain Node, no dependencies. Works on macOS, Linux and Windows.
//
// Background processes are tracked with pid files in .run/:
//   sim.pid  sim.log  sim.engine  sim.target  sim.ndjson   the stand-in
//   gateway.pid  gateway.log                                the gateway
// Stopping kills the whole process tree, then checks that the port is really free.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const runDir = path.join(root, ".run");
export const isWin = process.platform === "win32";
export const DEFAULT_SCENARIO = "checkin-dev";
export const SIM_ENGINES = ["stub", "postman"];

const runFile = (name) => path.join(runDir, name);
export const files = {
  simPid: runFile("sim.pid"),
  simLog: runFile("sim.log"),
  simEngine: runFile("sim.engine"),
  simTarget: runFile("sim.target"),
  simNdjson: runFile("sim.ndjson"),
  gwPid: runFile("gateway.pid"),
  gwLog: runFile("gateway.log"),
};

// ------------------------------------------------------------------ output

const paint = (code) => (text) => (process.stdout.isTTY && !process.env.NO_COLOR ? `\x1b[${code}m${text}\x1b[0m` : String(text));
export const c = { green: paint(32), red: paint(31), yellow: paint(33), dim: paint(2), bold: paint(1) };
export const sym = { ok: c.green("✔"), bad: c.red("✘"), warn: c.yellow("!") };

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// An error with a message for people. The CLI wrappers print it and exit.
export class UserError extends Error {
  constructor(message, hint, exitCode = 1) {
    super(message);
    this.hint = hint;
    this.exitCode = exitCode;
  }
}

export function runMain(main) {
  main().catch((err) => {
    if (err instanceof UserError) {
      console.error(`${sym.bad} ${err.message}`);
      if (err.hint) console.error(err.hint);
      process.exit(err.exitCode);
    }
    console.error(err);
    process.exit(1);
  });
}

// ------------------------------------------------------------------ settings

// Same rules as the gateway: KEY=VALUE per line, "#" comments, optional quotes.
export function parseEnv(text) {
  const out = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^export\s+/, "");
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.length > 1 && value.endsWith(quote)) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, "");
    out[key] = value;
  }
  return out;
}

// Settings come from the process environment first, then .env, or .env.example when there is no .env.
// When SIM_PORT is set in the environment but the upstream URLs are not, the URLs follow SIM_PORT,
// so a second copy of the kit on other ports works with just two variables.
export function loadConfig() {
  const envFile = [".env", ".env.example"].find((name) => fs.existsSync(path.join(root, name))) ?? null;
  const file = envFile ? parseEnv(fs.readFileSync(path.join(root, envFile), "utf8")) : {};
  const fromProcess = (key) => (process.env[key] !== undefined && process.env[key] !== "" ? process.env[key] : undefined);
  const pick = (key) => fromProcess(key) ?? file[key];

  const gatewayPortRaw = pick("GATEWAY_PORT") ?? "4400";
  const simPortRaw = pick("SIM_PORT") ?? "4300";
  const gatewayPort = Number(gatewayPortRaw);
  const simPort = Number(simPortRaw);
  const followSimPort = fromProcess("SIM_PORT") !== undefined;
  const derived = (service) => `http://127.0.0.1:${simPort}/${service}`;
  const appointmentsUrl =
    fromProcess("APPOINTMENTS_API_URL") ?? (followSimPort ? derived("appointments") : file.APPOINTMENTS_API_URL ?? derived("appointments"));
  const eligibilityUrl =
    fromProcess("ELIGIBILITY_API_URL") ?? (followSimPort ? derived("eligibility") : file.ELIGIBILITY_API_URL ?? derived("eligibility"));

  return {
    envFile,
    gatewayPortRaw,
    simPortRaw,
    gatewayPort,
    simPort,
    apiKey: pick("GATEWAY_API_KEY") ?? "",
    appointmentsUrl,
    eligibilityUrl,
  };
}

export const validPort = (n) => Number.isInteger(n) && n >= 1 && n <= 65535;

export function tsxCli() {
  try {
    return createRequire(path.join(root, "package.json")).resolve("tsx/cli");
  } catch {
    return null;
  }
}

export function requireTsx() {
  const cli = tsxCli();
  if (!cli) throw new UserError("Dependencies are not installed yet (tsx is missing).", "Run: npm install\nThen try again.");
  return cli;
}

// ------------------------------------------------------------------ small file helpers

export function ensureRunDir() {
  fs.mkdirSync(runDir, { recursive: true });
}

export function readText(file) {
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    return null;
  }
}

export function readPid(file) {
  const n = Number(readText(file));
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function removeFiles(...list) {
  for (const f of list) fs.rmSync(f, { force: true });
}

export function tailFile(file, lines = 40) {
  const text = readText(file);
  if (!text) return "";
  return text.split(/\r?\n/).slice(-lines).join("\n");
}

export function relPath(file) {
  return path.relative(process.cwd(), file) || ".";
}

// ------------------------------------------------------------------ http

export async function http(url, { method = "GET", headers = {}, body, timeoutMs = 3000 } = {}) {
  const started = performance.now();
  try {
    const res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // not JSON, that is fine
    }
    return { ok: true, status: res.status, statusText: res.statusText, headers: res.headers, text, json, ms: Math.round(performance.now() - started) };
  } catch (error) {
    return { ok: false, status: 0, error, ms: Math.round(performance.now() - started) };
  }
}

export async function waitFor(check, { timeoutMs = 10000, intervalMs = 100 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() >= deadline) return null;
    await sleep(intervalMs);
  }
}

// ------------------------------------------------------------------ ports

function tryConnect(host, port, timeoutMs = 500) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

function tryBind(host, port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", (err) => resolve(err.code === "EADDRINUSE" || err.code === "EACCES" ? false : true));
    server.listen({ port, host }, () => server.close(() => resolve(true)));
  });
}

// True when something is listening on this port on loopback, whatever it is bound to.
// A connect test catches wildcard listeners that a bind test can miss on macOS.
export async function portInUse(port) {
  const [v4, v6] = await Promise.all([tryConnect("127.0.0.1", port), tryConnect("::1", port)]);
  if (v4 || v6) return true;
  const [bind4, bind6] = await Promise.all([tryBind("127.0.0.1", port), tryBind("::1", port)]);
  return !(bind4 && bind6);
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen({ port: 0, host: "127.0.0.1" }, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

// ------------------------------------------------------------------ processes

export function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}

function processTable() {
  if (isWin) return [];
  const r = spawnSync("ps", ["-A", "-o", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const rows = [];
  for (const line of (r.stdout ?? "").split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (m) rows.push({ pid: Number(m[1]), ppid: Number(m[2]), command: m[3] });
  }
  return rows;
}

export function commandOf(pid) {
  if (isWin) return "";
  const r = spawnSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" });
  return (r.stdout ?? "").trim();
}

function descendantsOf(table, pid) {
  const out = [pid];
  for (let i = 0; i < out.length; i++) {
    for (const row of table) if (row.ppid === out[i] && !out.includes(row.pid)) out.push(row.pid);
  }
  return out;
}

// Guards against a stale pid file whose number now belongs to some other program.
function looksLike(pid, needles) {
  if (isWin) return true;
  const command = commandOf(pid);
  return command !== "" && needles.some((n) => command.includes(n));
}

export async function killTree(pid, { group = true, graceMs = 8000 } = {}) {
  if (isWin) {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    return;
  }
  const family = descendantsOf(processTable(), pid);
  const signalAll = (signal) => {
    if (group) {
      try {
        process.kill(-pid, signal);
      } catch {
        // not a group leader, or already gone
      }
    }
    for (const p of family) {
      try {
        process.kill(p, signal);
      } catch {
        // already gone
      }
    }
  };
  const allGone = () => family.every((p) => !isAlive(p));
  signalAll("SIGTERM");
  if (await waitFor(allGone, { timeoutMs: graceMs, intervalMs: 100 })) return;
  signalAll("SIGKILL");
  await waitFor(allGone, { timeoutMs: 3000, intervalMs: 100 });
}

function cwdOf(pid) {
  const r = spawnSync("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], { encoding: "utf8" });
  const line = (r.stdout ?? "").split("\n").find((l) => l.startsWith("n"));
  return line ? line.slice(1) : null;
}

// Who is listening on this port (best effort). { pid, command } or null.
export function portHolder(port) {
  if (isWin) {
    const r = spawnSync("netstat", ["-ano", "-p", "tcp"], { encoding: "utf8", windowsHide: true });
    for (const line of (r.stdout ?? "").split(/\r?\n/)) {
      const cols = line.trim().split(/\s+/);
      if (cols[3] === "LISTENING" && cols[1]?.endsWith(`:${port}`)) return { pid: Number(cols[4]), command: "" };
    }
    return null;
  }
  const r = spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-Fp"], { encoding: "utf8" });
  const line = (r.stdout ?? "").split("\n").find((l) => l.startsWith("p"));
  if (!line) return null;
  const pid = Number(line.slice(1));
  return { pid, command: commandOf(pid) };
}

// Shown whenever a port is taken. A variable on one command line would only apply to that
// command, so the fix is a .env file that every script and Kiro's steering read.
export const PORT_BUSY_HELP =
  "Stop that program, or put different ports in a .env file: copy .env.example to .env and change GATEWAY_PORT, SIM_PORT\nand both upstream URLs together. See TROUBLESHOOTING.md, \"A port is already in use\".";

export function describeHolder(port) {
  const holder = portHolder(port);
  if (!holder) return "Could not tell which program holds it.";
  const command = holder.command.length > 90 ? `${holder.command.slice(0, 87)}...` : holder.command;
  return `Held by pid ${holder.pid}${command ? `: ${command}` : ""}`;
}

// Starts a detached background process, output going to log files. Returns its pid.
function spawnBackground(command, args, { stdout, stderr = stdout, env, shell = false }) {
  ensureRunDir();
  const out = fs.openSync(stdout, "a");
  const err = stderr === stdout ? out : fs.openSync(stderr, "a");
  const child = spawn(command, args, {
    cwd: root,
    env,
    detached: true, // own process group on macOS and Linux, so the whole tree can be stopped
    stdio: ["ignore", out, err],
    windowsHide: true,
    shell,
  });
  child.on("error", () => {});
  child.unref();
  fs.closeSync(out);
  if (err !== out) fs.closeSync(err);
  return child.pid;
}

// Starts a child whose output we read (doctor's smoke test). Killed when this script exits.
const liveChildren = new Set();
process.on("exit", () => {
  for (const pid of liveChildren) {
    try {
      if (isWin) spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      else process.kill(-pid, "SIGKILL");
    } catch {
      // gone already
    }
  }
});

export function spawnWatched(args, env) {
  const child = spawn(process.execPath, args, {
    cwd: root,
    env,
    detached: !isWin,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let output = "";
  child.stdout.on("data", (d) => (output += d));
  child.stderr.on("data", (d) => (output += d));
  child.on("error", () => {});
  liveChildren.add(child.pid);
  return {
    pid: child.pid,
    output: () => output,
    exited: () => child.exitCode !== null || child.signalCode !== null,
    async stop() {
      await killTree(child.pid, { graceMs: 3000 });
      liveChildren.delete(child.pid);
    },
  };
}

// ------------------------------------------------------------------ stand-in

export function resolveSimulationFile(name) {
  for (const candidate of [
    path.join(root, "postman", "simulations", `${name}.sim.yaml`),
    path.join(root, "postman", "simulations", name, `${name}.sim.yaml`),
  ]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

// "checkin-denied" or "postman/simulations/checkin-denied.sim.yaml" -> { scenario, file }
export function resolveTarget(arg) {
  if (!arg) return { scenario: DEFAULT_SCENARIO, file: resolveSimulationFile(DEFAULT_SCENARIO) };
  const looksLikeFile = /\.(sim\.)?ya?ml$/.test(arg) || arg.includes("/") || arg.includes("\\");
  if (!looksLikeFile) return { scenario: arg, file: resolveSimulationFile(arg) };
  const candidates = [path.resolve(process.cwd(), arg), path.resolve(root, arg)];
  const file = candidates.find((f) => fs.existsSync(f));
  if (!file) throw new UserError(`Simulation file not found: ${arg}`, "Check the path. Files live in postman/simulations/.");
  return { scenario: path.basename(file).replace(/\.sim\.ya?ml$/, "").replace(/\.ya?ml$/, ""), file };
}

export function simStatus() {
  const pid = readPid(files.simPid);
  const running = pid !== null && isAlive(pid) && looksLike(pid, ["stub/server.ts", "stub\\server.ts", "simulation"]);
  const engine = readText(files.simEngine) ?? "stub";
  return { running, pid, engine, target: readText(files.simTarget) };
}

export async function simHealth() {
  const { simPort } = loadConfig();
  const res = await http(`http://127.0.0.1:${simPort}/__health`, { timeoutMs: 1500 });
  return res.ok && res.json?.service === "workshop-stub" ? res.json : null;
}

function clearSimState() {
  removeFiles(files.simPid, files.simEngine, files.simTarget);
}

// Appends the engine and target to the status for printing.
export async function describeSim() {
  const cfg = loadConfig();
  const st = simStatus();
  if (!st.running) return { running: false, port: cfg.simPort };
  if (st.engine === "stub") {
    const health = await simHealth();
    return { running: true, engine: "stub", pid: st.pid, port: cfg.simPort, scenario: health?.scenario ?? st.target, healthy: Boolean(health) };
  }
  const scenario = st.target ? path.basename(st.target).replace(/\.sim\.ya?ml$/, "") : "?";
  return { running: true, engine: st.engine, pid: st.pid, port: cfg.simPort, scenario, file: st.target, healthy: true };
}

function readListeningEvent() {
  const text = readText(files.simNdjson) ?? "";
  return text.split("\n").some((line) => line.includes('"event":"listening"'));
}

// Starts the stand-in in the background. Returns { already: true, ... } when it is already running.
export async function startSim({ scenario = DEFAULT_SCENARIO, file = null, engine = "stub" } = {}) {
  ensureRunDir();
  const cfg = loadConfig();
  const current = await describeSim();
  if (current.running) return { already: true, ...current };

  clearSimState();
  if (!validPort(cfg.simPort)) throw new UserError(`SIM_PORT is not a valid port: "${cfg.simPortRaw}".`, "Use a whole number from 1 to 65535.");
  if (await portInUse(cfg.simPort)) {
    throw new UserError(
      `Port ${cfg.simPort} is already in use, so the stand-in cannot start.`,
      `${describeHolder(cfg.simPort)}\n${PORT_BUSY_HELP}`,
    );
  }

  let pid;
  fs.writeFileSync(files.simLog, "");
  if (engine === "postman") fs.writeFileSync(files.simNdjson, "");
  const env = { ...process.env, SIM_PORT: String(cfg.simPort) };
  if (engine === "stub") {
    pid = spawnBackground(process.execPath, [requireTsx(), "stub/server.ts", "--port", String(cfg.simPort), "--scenario", scenario], {
      stdout: files.simLog,
      env,
    });
  } else {
    if (!file) {
      throw new UserError(
        `No simulation file found for "${scenario}".`,
        `Pass a path, for example: npm run sim -- start postman/simulations/${scenario}.sim.yaml --engine postman`,
      );
    }
    const version = spawnSync("postman", ["--version"], { encoding: "utf8", shell: isWin });
    if (version.error || version.status !== 0) {
      throw new UserError(
        "The Postman CLI is not installed (or not on PATH), so the postman engine cannot start.",
        "Use the default engine instead: npm run sim -- start " + scenario + "\nOr install the CLI, see SETUP.md.",
      );
    }
    // --verbose adds the request body to each ndjson event, which "calls" needs to show PATCH bodies.
    const args = ["simulation", "run", file, "--port", String(cfg.simPort), "--output", "ndjson", "--no-history", "--verbose"];
    pid = spawnBackground("postman", isWin ? args.map((a) => (/\s/.test(a) ? `"${a}"` : a)) : args, {
      stdout: files.simNdjson,
      stderr: files.simLog,
      env,
      shell: isWin,
    });
  }
  fs.writeFileSync(files.simPid, String(pid));
  fs.writeFileSync(files.simEngine, engine);
  fs.writeFileSync(files.simTarget, engine === "stub" ? scenario : path.relative(root, file));

  const ready = await waitFor(
    async () => {
      if (!isAlive(pid)) return "dead";
      if (engine === "stub") return (await simHealth()) ? "ready" : null;
      return readListeningEvent() ? "ready" : null;
    },
    { timeoutMs: engine === "stub" ? 20000 : 30000, intervalMs: 150 },
  );
  if (ready !== "ready") {
    const log = [tailFile(files.simLog, 15), engine === "postman" ? tailFile(files.simNdjson, 5) : ""].filter(Boolean).join("\n");
    if (ready === null) await killTree(pid, { graceMs: 3000 });
    clearSimState();
    throw new UserError(
      ready === "dead" ? "The stand-in exited while starting." : "The stand-in did not answer within the time limit.",
      log ? `Last log lines:\n${log}` : `Look at ${relPath(files.simLog)} for details.`,
    );
  }
  return { already: false, running: true, engine, pid, port: cfg.simPort, scenario, healthy: true };
}

export async function switchScenario(name) {
  const st = simStatus();
  if (!st.running) throw new UserError("The stand-in is not running.", "Start it first: npm run sim -- start " + name);
  if (st.engine !== "stub") {
    throw new UserError(
      "`use` only works with the stub engine, which can switch scenarios while it runs.",
      "With the postman engine, each scenario is its own simulation file:\n  npm run sim -- stop\n  npm run sim -- start postman/simulations/" + name + ".sim.yaml --engine postman",
    );
  }
  const { simPort } = loadConfig();
  const res = await http(`http://127.0.0.1:${simPort}/__scenario`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) throw new UserError("The stand-in did not answer.", "Check it with: npm run sim -- status");
  if (res.status !== 200) {
    const names = res.json?.error?.scenarios;
    throw new UserError(`Unknown scenario "${name}".`, names ? `Choose one of:\n  ${names.join("\n  ")}` : "List them with: npm run sim -- list");
  }
  fs.writeFileSync(files.simTarget, name);
}

// ------------------------------------------------------------------ call log

function parseBodyText(text) {
  if (text === null || text === undefined || text === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

// One entry per request event in the Postman CLI's ndjson log.
export function callsFromNdjson(text) {
  const calls = [];
  for (const line of text.split("\n")) {
    if (!line.includes('"event":"request"')) continue;
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (ev.event !== "request") continue;
    let p = String(ev.path ?? "/");
    let query = "";
    const q = p.indexOf("?");
    if (q >= 0) {
      query = p.slice(q + 1);
      p = p.slice(0, q);
    }
    if (p.startsWith(`/${ev.routeKey}/`)) p = p.slice(ev.routeKey.length + 1); // the CLI may or may not strip the routeKey
    calls.push({
      seq: calls.length + 1,
      ts: ev.ts,
      routeKey: ev.routeKey,
      method: ev.method,
      path: p || "/",
      query,
      status: ev.statusCode ?? null,
      durationMs: ev.duration ?? null,
      requestBody: parseBodyText(ev.requestBody),
      injected: false,
    });
  }
  return calls;
}

export async function fetchCalls() {
  const st = simStatus();
  if (!st.running) throw new UserError("The stand-in is not running.", "Start it: npm run sim -- start");
  if (st.engine === "postman") return callsFromNdjson(readText(files.simNdjson) ?? "");
  const { simPort } = loadConfig();
  const res = await http(`http://127.0.0.1:${simPort}/__calls`);
  if (!res.ok || !Array.isArray(res.json)) throw new UserError("The stand-in did not answer.", "Check it with: npm run sim -- status");
  return res.json;
}

// appointments  GET    /api/appointments/1             -> 200
// eligibility   GET    /api/eligibility?patient_id=101 -> 200
// appointments  PATCH  /api/appointments/1             -> 200   {"status":"checked-in"}
const callTarget = (call) => call.path + (call.query ? `?${call.query}` : "");

// `width` is the longest target in the list, so the arrows line up.
export function formatCallList(calls) {
  const width = Math.max(0, ...calls.map((call) => callTarget(call).length));
  return calls.map((call) => formatCall(call, width));
}

export function formatCall(call, width = 0) {
  const target = callTarget(call);
  const status = call.status === null || call.status === undefined ? "(no answer)" : call.status;
  let line = `${call.routeKey.padEnd(12)}  ${call.method.padEnd(5)}  ${target.padEnd(width)} -> ${status}`;
  if (call.requestBody !== null && call.requestBody !== undefined) line += `   ${JSON.stringify(call.requestBody)}`;
  return line;
}

export async function clearCalls() {
  const st = simStatus();
  if (!st.running) throw new UserError("The stand-in is not running.", "Start it: npm run sim -- start");
  if (st.engine === "postman") {
    fs.truncateSync(files.simNdjson, 0); // the child appends, so it keeps writing at the new end
    return;
  }
  const { simPort } = loadConfig();
  const res = await http(`http://127.0.0.1:${simPort}/__calls`, { method: "DELETE" });
  if (!res.ok || res.status !== 200) throw new UserError("The stand-in did not answer.", "Check it with: npm run sim -- status");
}

// ------------------------------------------------------------------ stopping

// Service table used by stop and adoption of leftover processes.
function service(which) {
  const cfg = loadConfig();
  return which === "sim"
    ? { which, label: "Stand-in", port: cfg.simPort, pidFile: files.simPid, needles: ["stub/server.ts", "stub\\server.ts", "simulation"], clear: clearSimState }
    : { which, label: "Gateway", port: cfg.gatewayPort, pidFile: files.gwPid, needles: ["dev-server.ts", "tsx"], clear: () => removeFiles(files.gwPid) };
}

// Finds a leftover process of this kit that holds the port without a pid file, by its command line and working directory.
async function adoptHolder(svc) {
  if (isWin) return false;
  const holder = portHolder(svc.port);
  if (!holder || !svc.needles.some((n) => holder.command.includes(n)) || cwdOf(holder.pid) !== fs.realpathSync(root)) return false;
  // Walk up to the outermost wrapper (tsx watch restarts its child if only the child is killed).
  const table = processTable();
  let top = holder.pid;
  for (;;) {
    const row = table.find((r) => r.pid === top);
    const parent = row && table.find((r) => r.pid === row.ppid);
    if (!parent || parent.pid <= 1 || !svc.needles.some((n) => parent.command.includes(n)) || cwdOf(parent.pid) !== fs.realpathSync(root)) break;
    top = parent.pid;
  }
  await killTree(top, { group: false });
  return true;
}

// Stops one service. Safe to call when it is not running. Returns { was, freed, detail }.
export async function stopService(which) {
  const svc = service(which);
  const pid = readPid(svc.pidFile);
  let was = "not-running";
  if (pid !== null && isAlive(pid) && looksLike(pid, svc.needles)) {
    await killTree(pid);
    was = "stopped";
  }
  svc.clear();

  let freed = await waitFor(async () => !(await portInUse(svc.port)), { timeoutMs: 8000, intervalMs: 150 });
  if (!freed && (await adoptHolder(svc))) {
    was = "stopped";
    freed = await waitFor(async () => !(await portInUse(svc.port)), { timeoutMs: 8000, intervalMs: 150 });
  }
  return { was, freed: Boolean(freed), port: svc.port, label: svc.label, detail: freed ? "" : describeHolder(svc.port) };
}

// ------------------------------------------------------------------ gateway

function tokenize(command) {
  const tokens = [];
  let current = "";
  let quote = null;
  let started = false;
  for (const ch of command) {
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
    } else if (/\s/.test(ch)) {
      if (started || current) tokens.push(current);
      current = "";
      started = false;
    } else {
      current += ch;
    }
  }
  if (started || current) tokens.push(current);
  return tokens;
}

// The same arguments `npm run gateway` uses, so file edits are picked up the same way.
export function gatewayArgs() {
  let script = null;
  try {
    script = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).scripts?.gateway ?? null;
  } catch {
    // fall through to the default
  }
  const tokens = script ? tokenize(script) : [];
  if (tokens[0] === "tsx" && !tokens.some((t) => /^(&&|\|\||;|\||>|<)$/.test(t))) return tokens.slice(1);
  return ["watch", "--clear-screen=false", "--include", "frontend/api/**", "server/dev-server.ts"];
}

export function gatewayStatus() {
  const pid = readPid(files.gwPid);
  return { running: pid !== null && isAlive(pid) && looksLike(pid, ["dev-server.ts", "tsx"]), pid };
}

export async function gatewayHealth() {
  const { gatewayPort } = loadConfig();
  const res = await http(`http://127.0.0.1:${gatewayPort}/api/health`, { timeoutMs: 1500 });
  return res.ok && res.status === 200 ? res : null;
}

export async function startGateway() {
  ensureRunDir();
  const cfg = loadConfig();
  const st = gatewayStatus();
  if (st.running) return { already: true, pid: st.pid, port: cfg.gatewayPort };

  removeFiles(files.gwPid);
  if (!validPort(cfg.gatewayPort)) throw new UserError(`GATEWAY_PORT is not a valid port: "${cfg.gatewayPortRaw}".`, "Use a whole number from 1 to 65535.");
  if (await portInUse(cfg.gatewayPort)) {
    throw new UserError(
      `Port ${cfg.gatewayPort} is already in use, so the gateway cannot start.`,
      `${describeHolder(cfg.gatewayPort)}\n${PORT_BUSY_HELP}`,
    );
  }
  const tsx = requireTsx();
  fs.writeFileSync(files.gwLog, "");
  const env = {
    ...process.env,
    GATEWAY_PORT: String(cfg.gatewayPort),
    APPOINTMENTS_API_URL: cfg.appointmentsUrl,
    ELIGIBILITY_API_URL: cfg.eligibilityUrl,
  };
  if (cfg.apiKey) env.GATEWAY_API_KEY = cfg.apiKey;
  const pid = spawnBackground(process.execPath, [tsx, ...gatewayArgs()], { stdout: files.gwLog, env });
  fs.writeFileSync(files.gwPid, String(pid));

  const ready = await waitFor(
    async () => {
      if (!isAlive(pid)) return "dead";
      return (readText(files.gwLog) ?? "").includes("GATEWAY_LISTENING") && (await gatewayHealth()) ? "ready" : null;
    },
    { timeoutMs: 25000, intervalMs: 150 },
  );
  if (ready !== "ready") {
    const log = tailFile(files.gwLog, 20);
    if (ready === null) await killTree(pid, { graceMs: 3000 });
    removeFiles(files.gwPid);
    throw new UserError(
      ready === "dead" ? "The gateway exited while starting." : "The gateway did not answer within the time limit.",
      log ? `Last log lines:\n${log}` : `Look at ${relPath(files.gwLog)} for details.`,
    );
  }
  return { already: false, pid, port: cfg.gatewayPort };
}

// ------------------------------------------------------------------ misc

export function findOnPath(name) {
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const exts = isWin ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";") : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // keep looking
      }
    }
  }
  return null;
}

export function followFile(file, onText) {
  let offset = fs.existsSync(file) ? fs.statSync(file).size : 0;
  const timer = setInterval(() => {
    try {
      const size = fs.statSync(file).size;
      if (size < offset) offset = 0;
      if (size > offset) {
        const fd = fs.openSync(file, "r");
        const buf = Buffer.alloc(size - offset);
        fs.readSync(fd, buf, 0, buf.length, offset);
        fs.closeSync(fd);
        offset = size;
        onText(buf.toString("utf8"));
      }
    } catch {
      // file removed while following
    }
  }, 300);
  return () => clearInterval(timer);
}
