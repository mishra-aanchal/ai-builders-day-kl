// Control the stand-in for the appointments and eligibility services.
//   npm run sim -- start [scenario | path/to/x.sim.yaml] [--engine stub|postman]
// See USAGE below, or run it with no arguments.

import { parseArgs } from "node:util";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_SCENARIO,
  SIM_ENGINES,
  UserError,
  c,
  clearCalls,
  describeSim,
  fetchCalls,
  files,
  followFile,
  formatCallList,
  http,
  loadConfig,
  relPath,
  requireTsx,
  resolveTarget,
  root,
  runMain,
  simStatus,
  startSim,
  stopService,
  switchScenario,
  sym,
  tailFile,
} from "./_lib.mjs";

const USAGE = `Stand-in for the appointments and eligibility services.

Usage: npm run sim -- <command>        (or: scripts/dev-sim.sh <command>, node scripts/dev-sim.mjs <command>)

  start [scenario | file.sim.yaml] [--engine stub|postman]
                       Start the stand-in in the background. Default scenario: ${DEFAULT_SCENARIO}.
                       Default engine: stub (or the SIM_ENGINE variable).
  use <scenario>       Switch scenario without restarting (stub engine). Resets state and the call log.
  calls [--json]       Show every call the gateway made to the stand-in, oldest first.
  clear                Empty the call log.
  reset                Put the current scenario back to its starting data and empty the call log (stub engine).
  status               Is it running? Which engine and scenario?
  list                 Show the scenarios.
  logs [-n 80] [-f]    Show the stand-in's own log. -f keeps following it.
  stop                 Stop it and free the port.`;

async function main() {
  let parsed;
  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      allowPositionals: true,
      options: {
        engine: { type: "string" },
        json: { type: "boolean", default: false },
        follow: { type: "boolean", short: "f", default: false },
        lines: { type: "string", short: "n" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    throw new UserError(err.message, USAGE, 2);
  }
  const [command, ...rest] = parsed.positionals;
  const { values } = parsed;
  if (!command || values.help) {
    console.log(USAGE);
    return;
  }

  switch (command) {
    case "start":
      return start(rest[0], values.engine);
    case "use":
      return use(rest[0]);
    case "calls":
      return calls(values.json);
    case "clear":
      return clear();
    case "reset":
      return reset();
    case "status":
      return status();
    case "list":
      return list();
    case "logs":
      return logs(Number(values.lines ?? 80), values.follow);
    case "stop":
      return stop();
    default:
      throw new UserError(`Unknown command "${command}".`, USAGE, 2);
  }
}

async function start(targetArg, engineArg) {
  const engine = engineArg ?? process.env.SIM_ENGINE ?? "stub";
  if (!SIM_ENGINES.includes(engine)) throw new UserError(`Unknown engine "${engine}".`, `Use one of: ${SIM_ENGINES.join(", ")}`, 2);
  const { scenario, file } = resolveTarget(targetArg);
  const result = await startSim({ scenario, file, engine });
  const where = `http://localhost:${result.port}`;
  if (result.already) {
    console.log(`${sym.ok} Stand-in is already running: ${result.engine} engine, ${result.scenario}, ${where} (pid ${result.pid}).`);
    if (targetArg && result.scenario !== scenario) {
      console.log(`  You asked for ${scenario}. To switch: npm run sim -- use ${scenario}   (or stop it first: npm run sim -- stop)`);
    }
    return;
  }
  console.log(`${sym.ok} Stand-in started: ${engine} engine, ${scenario}, ${where} (pid ${result.pid}).`);
  console.log(`  See what the gateway calls with: npm run sim -- calls`);
}

async function use(name) {
  if (!name) throw new UserError("Say which scenario to use.", "Example: npm run sim -- use checkin-denied\nList them: npm run sim -- list", 2);
  await switchScenario(name);
  console.log(`${sym.ok} Switched to ${name}. Appointment data and the call log are reset.`);
}

async function calls(asJson) {
  const list = await fetchCalls();
  if (asJson) {
    console.log(JSON.stringify(list, null, 2));
    return;
  }
  if (list.length === 0) {
    console.error(c.dim("(no upstream calls recorded yet)"));
    return;
  }
  for (const line of formatCallList(list)) console.log(line);
  const injected = list.filter((x) => x.injected).length;
  if (injected > 0) {
    console.error(c.dim(`(${injected} of these calls had a failure or delay injected by the scenario. Use --json to see which.)`));
  }
}

async function clear() {
  await clearCalls();
  const st = simStatus();
  console.log(`${sym.ok} Call log cleared.`);
  if (st.engine === "stub") console.log("  Appointment data is unchanged. To reset that too: npm run sim -- reset");
}

async function reset() {
  const st = simStatus();
  if (!st.running) throw new UserError("The stand-in is not running.", "Start it: npm run sim -- start");
  const info = await describeSim();
  await switchScenario(info.scenario);
  console.log(`${sym.ok} ${info.scenario} reset to its starting data. Call log emptied.`);
}

async function status() {
  const info = await describeSim();
  if (!info.running) {
    console.log("Stand-in: stopped");
    console.log("  Start it with: npm run sim -- start");
    return;
  }
  console.log(`Stand-in: running${info.healthy ? "" : c.yellow(" (not answering yet)")}`);
  console.log(`  engine    ${info.engine}`);
  console.log(`  scenario  ${info.scenario}`);
  console.log(`  url       http://localhost:${info.port}   (pid ${info.pid})`);
  try {
    console.log(`  calls     ${(await fetchCalls()).length} so far`);
  } catch {
    // not answering, already reported above
  }
  console.log(`  log       ${relPath(info.engine === "stub" ? files.simLog : files.simNdjson)}`);
}

async function list() {
  const st = simStatus();
  let data = null;
  if (st.running && st.engine === "stub") {
    const { simPort } = loadConfig();
    const res = await http(`http://127.0.0.1:${simPort}/__scenarios`);
    if (res.ok && res.json?.scenarios) data = { current: res.json.current, scenarios: res.json.scenarios };
  }
  if (!data) {
    const run = spawnSync(process.execPath, [requireTsx(), "stub/server.ts", "--list"], { cwd: root, encoding: "utf8" });
    if (run.status !== 0) throw new UserError("Could not read the scenario list.", run.stderr || run.stdout);
    data = { current: null, scenarios: JSON.parse(run.stdout).scenarios };
  }
  const simsDir = path.join(root, "postman", "simulations");
  const hasSim = (name) => fs.existsSync(path.join(simsDir, `${name}.sim.yaml`)) || fs.existsSync(path.join(simsDir, name, `${name}.sim.yaml`));
  const rows = data.scenarios.map((s) => [s.name === data.current ? `${s.name} *` : s.name, s.tier, s.appointment, s.eligibility, hasSim(s.name) ? "yes" : "no"]);
  const head = ["scenario", "tier", "appointment 1", "eligibility, patient 101", "postman file"];
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (cells) => cells.map((cell, i) => cell.padEnd(widths[i])).join("  ").trimEnd();
  console.log(line(head));
  for (const row of rows) console.log(line(row));
  if (data.current) console.log(`\n* running now. Switch with: npm run sim -- use <scenario>`);
}

async function logs(lines, follow) {
  const st = simStatus();
  const logFile = files.simLog;
  const ndjson = st.engine === "postman" && fs.existsSync(files.simNdjson);
  const text = tailFile(logFile, lines);
  const events = ndjson ? tailFile(files.simNdjson, lines) : "";
  if (!text && !events && !st.running) throw new UserError("There is no stand-in log yet.", "Start it: npm run sim -- start");
  if (text) console.log(text);
  if (events) console.log(events);
  if (!follow) return;
  if (!st.running) {
    console.error(c.dim("(stand-in is not running, nothing new to follow)"));
    return;
  }
  const watched = [followFile(logFile, (t) => process.stdout.write(t))];
  if (ndjson) watched.push(followFile(files.simNdjson, (t) => process.stdout.write(t)));
  process.on("SIGINT", () => {
    for (const stop of watched) stop();
    process.exit(0);
  });
  await new Promise(() => {});
}

async function stop() {
  const result = await stopService("sim");
  if (!result.freed) {
    throw new UserError(`Stopped the stand-in, but port ${result.port} is still in use.`, result.detail);
  }
  console.log(result.was === "stopped" ? `${sym.ok} Stand-in stopped. Port ${result.port} is free.` : `${sym.ok} Stand-in was not running. Port ${result.port} is free.`);
}

runMain(main);
