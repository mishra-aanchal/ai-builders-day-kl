// Start the stand-in and the gateway in the background and wait until both answer.
//   npm run up                         default scenario (checkin-dev)
//   npm run up -- checkin-denied       start with another scenario
//   npm run up -- checkin-dev --engine postman

import { parseArgs } from "node:util";
import {
  DEFAULT_SCENARIO,
  SIM_ENGINES,
  UserError,
  c,
  loadConfig,
  requireTsx,
  resolveTarget,
  runMain,
  startGateway,
  startSim,
  stopService,
  switchScenario,
  sym,
} from "./_lib.mjs";

const USAGE = `Start the stand-in and the gateway in the background.

Usage: npm run up -- [scenario | file.sim.yaml] [--engine stub|postman]

Default scenario: ${DEFAULT_SCENARIO}. Stop everything with: npm run down`;

async function main() {
  let parsed;
  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      allowPositionals: true,
      options: { engine: { type: "string" }, help: { type: "boolean", short: "h", default: false } },
    });
  } catch (err) {
    throw new UserError(err.message, USAGE, 2);
  }
  if (parsed.values.help) {
    console.log(USAGE);
    return;
  }
  const engine = parsed.values.engine ?? process.env.SIM_ENGINE ?? "stub";
  if (!SIM_ENGINES.includes(engine)) throw new UserError(`Unknown engine "${engine}".`, `Use one of: ${SIM_ENGINES.join(", ")}`, 2);
  const requested = parsed.positionals[0];
  const { scenario, file } = resolveTarget(requested);
  const cfg = loadConfig();

  requireTsx();
  console.log(`Starting the workshop services (stand-in scenario: ${scenario})`);

  let sim = await startSim({ scenario, file, engine });
  if (sim.already && requested && sim.scenario !== scenario) {
    if (sim.engine === "stub") {
      await switchScenario(scenario);
      sim = { ...sim, scenario };
      console.log(`  Stand-in was already running, switched it to ${scenario}.`);
    } else {
      console.log(`  Stand-in was already running with ${sim.scenario}. Restart it to change: npm run sim -- stop`);
    }
  }
  console.log(`${sym.ok} Stand-in  ${sim.engine} engine, ${sim.scenario}   http://localhost:${sim.port}${sim.already ? c.dim("  (was already running)") : ""}`);

  let gateway;
  try {
    gateway = await startGateway();
  } catch (err) {
    if (!sim.already) await stopService("sim"); // do not leave a half-started setup behind
    throw err;
  }
  console.log(`${sym.ok} Gateway   http://localhost:${gateway.port}${gateway.already ? c.dim("  (was already running)") : ""}`);
  console.log(`  Gateway calls the stand-in at ${cfg.appointmentsUrl.replace(/\/appointments$/, "")}`);

  console.log("\nEverything is up. Try it:");
  console.log("  npm run call -- GET /api/health");
  console.log("When you are done: npm run down");
}

runMain(main);
