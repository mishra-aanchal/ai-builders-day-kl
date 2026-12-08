// Run the gateway in the background, with the same file watching as `npm run gateway`.
//   npm run gw -- start | stop | restart | status | logs

import { parseArgs } from "node:util";
import {
  UserError,
  c,
  files,
  followFile,
  gatewayHealth,
  gatewayStatus,
  loadConfig,
  relPath,
  runMain,
  startGateway,
  stopService,
  sym,
  tailFile,
} from "./_lib.mjs";

const USAGE = `Gateway in the background. Edits to frontend/api/** are picked up automatically.

Usage: npm run gw -- <command>        (or: scripts/dev-gateway.sh <command>)

  start      Start it (does nothing if it is already running)
  stop       Stop it and free the port
  restart    Stop, then start
  status     Is it running, and does it answer?
  logs       Show the log. -n 80 sets the number of lines, -f keeps following.`;

async function main() {
  let parsed;
  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      allowPositionals: true,
      options: {
        follow: { type: "boolean", short: "f", default: false },
        lines: { type: "string", short: "n" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    throw new UserError(err.message, USAGE, 2);
  }
  const [command] = parsed.positionals;
  if (!command || parsed.values.help) {
    console.log(USAGE);
    return;
  }
  switch (command) {
    case "start":
      return start();
    case "stop":
      return stop();
    case "restart":
      await stop();
      return start();
    case "status":
      return status();
    case "logs":
      return logs(Number(parsed.values.lines ?? 80), parsed.values.follow);
    default:
      throw new UserError(`Unknown command "${command}".`, USAGE, 2);
  }
}

async function start() {
  const result = await startGateway();
  const where = `http://localhost:${result.port}`;
  console.log(
    result.already
      ? `${sym.ok} Gateway is already running: ${where} (pid ${result.pid}).`
      : `${sym.ok} Gateway started: ${where} (pid ${result.pid}). It reloads when you save a file in frontend/api.`,
  );
}

async function stop() {
  const result = await stopService("gateway");
  if (!result.freed) throw new UserError(`Stopped the gateway, but port ${result.port} is still in use.`, result.detail);
  console.log(result.was === "stopped" ? `${sym.ok} Gateway stopped. Port ${result.port} is free.` : `${sym.ok} Gateway was not running. Port ${result.port} is free.`);
}

async function status() {
  const { gatewayPort } = loadConfig();
  const st = gatewayStatus();
  if (!st.running) {
    console.log("Gateway: stopped");
    console.log("  Start it with: npm run gw -- start   (or npm run up to start everything)");
    return;
  }
  const health = await gatewayHealth();
  console.log(`Gateway: running${health ? "" : c.yellow(" (not answering yet)")}`);
  console.log(`  url     http://localhost:${gatewayPort}   (pid ${st.pid})`);
  console.log(`  health  ${health ? `GET /api/health -> ${health.status}` : "no answer"}`);
  console.log(`  log     ${relPath(files.gwLog)}`);
}

async function logs(lines, follow) {
  const st = gatewayStatus();
  const text = tailFile(files.gwLog, lines);
  if (!text && !st.running) throw new UserError("There is no gateway log yet.", "Start it: npm run gw -- start");
  if (text) console.log(text);
  if (!follow) return;
  if (!st.running) {
    console.error(c.dim("(gateway is not running, nothing new to follow)"));
    return;
  }
  const stopFollowing = followFile(files.gwLog, (t) => process.stdout.write(t));
  process.on("SIGINT", () => {
    stopFollowing();
    process.exit(0);
  });
  await new Promise(() => {});
}

runMain(main);
