// Preflight checklist. Run it before the workshop and whenever something feels off.
//   npm run doctor
//
//   ✔ fine    ✘ blocks you, fix it first    ! worth a look, you can carry on

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  describeHolder,
  describeSim,
  findOnPath,
  freePort,
  gatewayStatus,
  http,
  isWin,
  loadConfig,
  PORT_BUSY_HELP,
  portInUse,
  root,
  runMain,
  spawnWatched,
  sym,
  tsxCli,
  validPort,
  waitFor,
} from "./_lib.mjs";

const results = [];
const add = (level, text, fix) => {
  results.push({ level, text, fix });
  console.log(`${sym[level]} ${text}`);
  if (fix) for (const line of fix.split("\n")) console.log(`    ${line}`);
};
const ok = (text) => add("ok", text);
const bad = (text, fix) => add("bad", text, fix);
const warn = (text, fix) => add("warn", text, fix);

function checkNode() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major > 20 || (major === 20 && minor >= 11)) ok(`Node ${process.version} (needs 20.11 or newer)`);
  else bad(`Node ${process.version} is too old (needs 20.11 or newer)`, "Install a current LTS from https://nodejs.org, then run this again.");
}

function checkDependencies() {
  const missing = [];
  const tsx = tsxCli();
  if (!tsx) missing.push("tsx");
  for (const name of ["typescript", "@types/node"]) {
    if (!fs.existsSync(path.join(root, "node_modules", name, "package.json"))) missing.push(name);
  }
  if (missing.length === 0) {
    const version = JSON.parse(fs.readFileSync(path.join(root, "node_modules", "tsx", "package.json"), "utf8")).version;
    ok(`Dependencies installed (tsx ${version})`);
    return true;
  }
  bad(`Dependencies are missing: ${missing.join(", ")}`, "Run: npm install\nThen run npm run doctor again.");
  return false;
}

async function checkPort(label, port, heldByKit) {
  if (!validPort(port)) return; // reported by the settings check
  if (!(await portInUse(port))) {
    ok(`Port ${port} (${label}) is free`);
  } else if (await heldByKit()) {
    ok(`Port ${port} (${label}) is in use by this kit, which is fine`);
  } else {
    bad(
      `Port ${port} (${label}) is in use by another program`,
      `${describeHolder(port)}\n${PORT_BUSY_HELP}`,
    );
  }
}

function checkSettings(cfg) {
  const problems = [];
  if (!validPort(cfg.gatewayPort)) problems.push(`GATEWAY_PORT "${cfg.gatewayPortRaw}" is not a port number`);
  if (!validPort(cfg.simPort)) problems.push(`SIM_PORT "${cfg.simPortRaw}" is not a port number`);
  if (validPort(cfg.gatewayPort) && cfg.gatewayPort === cfg.simPort) problems.push("GATEWAY_PORT and SIM_PORT are the same");
  if (!cfg.apiKey) problems.push("GATEWAY_API_KEY is empty (the gateway would answer 500 misconfigured)");
  const urls = { APPOINTMENTS_API_URL: [cfg.appointmentsUrl, "/appointments"], ELIGIBILITY_API_URL: [cfg.eligibilityUrl, "/eligibility"] };
  const mismatches = [];
  for (const [name, [value, suffix]] of Object.entries(urls)) {
    let url;
    try {
      url = new URL(value);
    } catch {
      problems.push(`${name} is not a valid URL: ${value}`);
      continue;
    }
    if (!url.pathname.replace(/\/$/, "").endsWith(suffix)) mismatches.push(`${name} should end with ${suffix} (it is ${url.pathname})`);
    if (validPort(cfg.simPort) && Number(url.port || 80) !== cfg.simPort) mismatches.push(`${name} uses port ${url.port || 80} but SIM_PORT is ${cfg.simPort}`);
  }
  const source = cfg.envFile ? `${cfg.envFile}` : "built-in defaults (no .env or .env.example found)";
  if (!cfg.envFile) problems.push("neither .env nor .env.example exists");
  if (problems.length > 0) {
    bad(`Settings have problems (from ${source})`, `${problems.join("\n")}\nFix them in .env (copy .env.example to .env if you have none).`);
  } else if (mismatches.length > 0) {
    warn(`Settings look inconsistent (from ${source})`, `${mismatches.join("\n")}\nThe gateway would call the wrong place. Fix the URLs in .env.`);
  } else {
    ok(`Settings look sane (from ${source}${cfg.envFile === ".env.example" ? ", the defaults" : ""})`);
  }
}

// Starts a stand-in and a gateway on free ports, in their own processes, and asks them two questions.
async function smokeTest(cfg) {
  const tsx = tsxCli();
  const stubPort = await freePort();
  const gatewayPort = await freePort();
  const stub = spawnWatched([tsx, "stub/server.ts", "--port", String(stubPort), "--scenario", "checkin-dev"], process.env);
  let gateway = null;
  try {
    const stubUp = await waitFor(async () => (stub.exited() ? "dead" : stub.output().includes("STUB_LISTENING") ? "up" : null), { timeoutMs: 15000 });
    if (stubUp !== "up") {
      bad("Smoke test: the stand-in did not start", stub.output().trim().split("\n").slice(-6).join("\n") || "No output. Try: npm run stub");
      return;
    }
    const env = {
      ...process.env,
      GATEWAY_PORT: String(gatewayPort),
      APPOINTMENTS_API_URL: `http://127.0.0.1:${stubPort}/appointments`,
      ELIGIBILITY_API_URL: `http://127.0.0.1:${stubPort}/eligibility`,
      GATEWAY_API_KEY: cfg.apiKey || "demo-key",
    };
    gateway = spawnWatched([tsx, "server/dev-server.ts"], env);
    const gwUp = await waitFor(async () => (gateway.exited() ? "dead" : gateway.output().includes("GATEWAY_LISTENING") ? "up" : null), { timeoutMs: 15000 });
    if (gwUp !== "up") {
      bad("Smoke test: the gateway did not start", gateway.output().trim().split("\n").slice(-8).join("\n") || "No output. Try: npm run gateway");
      return;
    }
    const base = `http://127.0.0.1:${gatewayPort}`;
    const health = await http(`${base}/api/health`);
    const coverage = await http(`${base}/api/insurance/coverage/101`, { headers: { Authorization: `Bearer ${env.GATEWAY_API_KEY}` } });
    if (health.status === 200 && coverage.status === 200) {
      ok("Smoke test: stand-in and gateway started, GET /api/health and a coverage read both answered 200");
    } else {
      bad(
        `Smoke test: health answered ${health.status || "nothing"}, coverage read answered ${coverage.status || "nothing"}`,
        `${(coverage.text ?? "").slice(0, 300)}\n${gateway.output().trim().split("\n").slice(-6).join("\n")}`,
      );
    }
  } finally {
    if (gateway) await gateway.stop();
    await stub.stop();
  }
}

function checkKiro() {
  const found = findOnPath("kiro");
  if (found) ok("Kiro command found on PATH");
  else warn("The kiro command is not on PATH (optional)", "You can still open this folder from the Kiro app. Install it from https://kiro.dev if you have not yet.");
}

function checkPostmanCli() {
  const run = (args) => spawnSync("postman", args, { encoding: "utf8", shell: isWin, timeout: 15000 });
  const version = run(["--version"]);
  if (version.error || version.status !== 0) {
    warn("Postman CLI is not installed (needed to run Kiro's collection from the terminal)", "Only the simulation engine and collection runs from the terminal need it. The default stand-in works without it.\nSee SETUP.md step 11 for the install command.");
    return;
  }
  const who = run(["whoami", "--json"]);
  let status = "";
  try {
    status = JSON.parse(who.stdout).status;
  } catch {
    // older CLI or unexpected output
  }
  if (status === "authenticated") ok(`Postman CLI ${version.stdout.trim()} is installed and signed in`);
  else warn(`Postman CLI ${version.stdout.trim()} is installed but not signed in (needed to run Kiro's collection from the terminal)`, "Run: postman login\nThe default stand-in and the Postman MCP server in Kiro do not need this, but the collection Kiro creates is a cloud collection and the CLI needs a sign-in to run it.");
}

async function checkMcp() {
  const res = await http("https://mcp.postman.com/minimal", { headers: { Accept: "application/json, text/event-stream" }, timeoutMs: 8000 });
  if (!res.ok) {
    warn("Could not reach https://mcp.postman.com/minimal (optional)", "Check your network or VPN. You need it for the Postman part of the workshop.");
  } else if (res.status === 401) {
    ok("Postman MCP server is reachable (it answered 401, which is right: you sign in from Kiro)");
  } else if (res.status < 500) {
    ok(`Postman MCP server is reachable (it answered ${res.status})`);
  } else {
    warn(`Postman MCP server answered ${res.status} (optional)`, "It may be having a bad moment. Try again in a few minutes.");
  }
}

async function main() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log("Preflight checklist.\n\nUsage: npm run doctor\n\n  ✔ fine   ✘ blocks you   ! worth a look");
    return;
  }
  console.log("Workshop doctor\n");
  const cfg = loadConfig();
  checkNode();
  const depsOk = checkDependencies();
  await checkPort("stand-in", cfg.simPort, async () => (await describeSim()).running);
  await checkPort("gateway", cfg.gatewayPort, async () => gatewayStatus().running);
  checkSettings(cfg);
  if (depsOk) await smokeTest(cfg);
  else warn("Smoke test skipped until the dependencies are installed");
  checkKiro();
  checkPostmanCli();
  await checkMcp();

  const blockers = results.filter((r) => r.level === "bad");
  const warnings = results.filter((r) => r.level === "warn");
  console.log("");
  if (blockers.length > 0) {
    console.log(`${blockers.length} blocking problem${blockers.length > 1 ? "s" : ""}. Next step: fix the ✘ item${blockers.length > 1 ? "s" : ""} above, then run npm run doctor again.`);
    process.exitCode = 1;
    return;
  }
  const running = (await describeSim()).running || gatewayStatus().running;
  const next = running ? "npm run call -- GET /api/health" : "npm run up";
  console.log(`You are ready${warnings.length > 0 ? ` (${warnings.length} optional item${warnings.length > 1 ? "s" : ""} marked ! above can wait)` : ""}. Next step: ${next}`);
}

runMain(main);
