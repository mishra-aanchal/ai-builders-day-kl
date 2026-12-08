// Local stand-in for the two upstream services the gateway calls.
//
//   /appointments/**   the appointments service
//   /eligibility/**    the eligibility service
//
// Dependency-free: only node:http. Run it with tsx:
//
//   tsx stub/server.ts [--port 4300] [--scenario checkin-dev]
//
// Control endpoints (never routed to a service):
//   GET    /__health      identity and current scenario
//   GET    /__scenarios   all scenarios
//   POST   /__scenario    {"name": "checkin-denied"}  switches and resets state and call log
//   GET    /__calls       every upstream call so far, oldest first
//   DELETE /__calls       clear the call log (appointment state stays)

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnv } from "../server/env";
import {
  DEFAULT_SCENARIO,
  SCENARIOS,
  VALID_APPOINTMENT_STATUSES,
  appointmentLabel,
  baseAppointment,
  eligibilityLabel,
  findScenario,
  type Appointment,
  type AppointmentStatus,
  type Fault,
  type Scenario,
} from "./scenarios";

// ---------------------------------------------------------------- types

type CallEntry = {
  seq: number;
  ts: string;
  routeKey: string;
  method: string;
  path: string; // path after the routeKey, no query string
  query: string; // raw query string without the leading "?"
  status: number | null; // null while pending, or when the caller hung up before the answer
  durationMs: number | null;
  requestBody: unknown; // parsed JSON, the raw text when it was not JSON, null when empty
  injected: boolean; // a scenario failure or delay was applied to this call
};

type Reply = { status: number; body: unknown };

type Body = { raw: string; json: unknown; invalid: boolean };

// ---------------------------------------------------------------- state

let current: Scenario = requireScenario(DEFAULT_SCENARIO);
let appointments = new Map<string, Appointment>();
let calls: CallEntry[] = [];
let nextSeq = 1;
let listeningPort = 0;
const timers = new Set<NodeJS.Timeout>();
const MAX_CALLS = 2000;

function requireScenario(name: string): Scenario {
  const found = findScenario(name);
  if (!found) throw new Error(`unknown scenario: ${name}`);
  return found;
}

function switchScenario(s: Scenario): void {
  current = s;
  appointments = new Map([["1", baseAppointment(s.appointmentStatus)]]);
  calls = [];
  nextSeq = 1;
}

// ---------------------------------------------------------------- helpers

function errorBody(code: string, message: string): { error: { code: string; message: string } } {
  return { error: { code, message } };
}

function sendJson(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  if (res.destroyed || res.writableEnded) return;
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store",
    ...extra,
  });
  res.end(text);
}

function readBody(req: IncomingMessage, limit = 1_000_000): Promise<Body> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= limit) chunks.push(chunk);
    });
    req.on("error", () => resolve({ raw: "", json: undefined, invalid: false }));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (raw.trim() === "") return resolve({ raw, json: undefined, invalid: false });
      try {
        resolve({ raw, json: JSON.parse(raw) as unknown, invalid: false });
      } catch {
        resolve({ raw, json: undefined, invalid: true });
      }
    });
  });
}

// Resolves true when the delay elapsed, false when the caller hung up first.
function wait(ms: number, res: ServerResponse): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      res.off("close", onClose);
      resolve(true);
    }, ms);
    timers.add(timer);
    const onClose = (): void => {
      clearTimeout(timer);
      timers.delete(timer);
      resolve(false);
    };
    res.once("close", onClose);
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------- the two services

function notImplemented(method: string, routeKey: string, path: string): Reply {
  return {
    status: 501,
    body: errorBody(
      "not_implemented",
      `The stand-in does not model ${method} /${routeKey}${path}. Check the path and the base URL.`,
    ),
  };
}

function appointmentsService(method: string, path: string, body: Body): Reply {
  const match = /^\/api\/appointments\/([^/]+)$/.exec(path);
  const id = match?.[1];
  if (id === undefined || (method !== "GET" && method !== "PATCH")) {
    return notImplemented(method, "appointments", path);
  }
  const appointment = appointments.get(id);
  if (!appointment) {
    return { status: 404, body: errorBody("not_found", `Appointment ${id} does not exist.`) };
  }
  if (method === "GET") return { status: 200, body: appointment };

  if (body.invalid) return { status: 400, body: errorBody("invalid_json", "The request body is not valid JSON.") };
  const next = isRecord(body.json) ? body.json.status : undefined;
  if (typeof next !== "string" || !VALID_APPOINTMENT_STATUSES.includes(next as AppointmentStatus)) {
    return {
      status: 400,
      body: errorBody("bad_request", `status must be one of: ${VALID_APPOINTMENT_STATUSES.join(", ")}.`),
    };
  }
  appointment.status = next as AppointmentStatus;
  return { status: 200, body: appointment };
}

function eligibilityService(method: string, path: string, query: URLSearchParams): Reply {
  if (method !== "GET" || path !== "/api/eligibility") return notImplemented(method, "eligibility", path);
  const raw = query.get("patient_id");
  if (raw === null || raw.trim() === "") {
    return { status: 400, body: errorBody("bad_request", "patient_id is required.") };
  }
  if (!/^[0-9]+$/.test(raw)) {
    return { status: 400, body: errorBody("bad_request", "patient_id must be a whole number.") };
  }
  const patientId = Number(raw);
  return { status: 200, body: { data: current.eligibility.filter((r) => r.patient_id === patientId) } };
}

function findFault(routeKey: string, method: string, path: string): Fault | undefined {
  return current.faults.find((f) => f.routeKey === routeKey && f.method === method && f.path === path);
}

// ---------------------------------------------------------------- request handling

async function handleUpstreamCall(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const started = performance.now();
  const method = req.method ?? "GET";
  const segments = url.pathname.split("/").filter((s) => s !== "");
  const routeKey = segments[0] ?? "";
  const path = segments.length > 1 ? `/${segments.slice(1).join("/")}` : "/";

  const body = await readBody(req);
  const entry: CallEntry = {
    seq: nextSeq++,
    ts: new Date().toISOString(),
    routeKey,
    method,
    path,
    query: url.search.startsWith("?") ? url.search.slice(1) : "",
    status: null,
    durationMs: null,
    requestBody: body.invalid ? body.raw : body.json === undefined ? null : body.json,
    injected: false,
  };
  calls.push(entry);
  if (calls.length > MAX_CALLS) calls.shift();

  const elapsed = (): number => Math.round(performance.now() - started);
  let note = "";
  let logged = false;
  const logLine = (): void => {
    if (logged) return;
    logged = true;
    const target = `${method} /${routeKey}${path}${entry.query ? `?${entry.query}` : ""}`;
    const outcome = entry.status === null ? `no answer, caller hung up after ${elapsed()} ms` : `${entry.status} (${elapsed()} ms)`;
    console.log(`${target} -> ${outcome}${note}`);
  };
  res.once("close", () => {
    if (entry.status === null) entry.durationMs = elapsed();
    logLine();
  });

  const finish = (reply: Reply): void => {
    if (res.destroyed) return;
    entry.status = reply.status;
    entry.durationMs = elapsed();
    sendJson(res, reply.status, reply.body);
    logLine();
  };

  try {
    const fault = findFault(routeKey, method, path);
    if (fault?.status !== undefined) {
      entry.injected = true;
      note = ` [injected ${fault.status}]`;
      finish({
        status: fault.status,
        body: errorBody("service_unavailable", `The ${routeKey} service is unavailable (scenario ${current.name}).`),
      });
      return;
    }
    if (fault?.delayMs !== undefined) {
      entry.injected = true;
      note = ` [injected delay ${fault.delayMs} ms]`;
      const stillThere = await wait(fault.delayMs, res);
      if (!stillThere) return; // the close handler records the outcome
    }

    if (routeKey === "appointments") return finish(appointmentsService(method, path, body));
    if (routeKey === "eligibility") return finish(eligibilityService(method, path, url.searchParams));
    return finish(notImplemented(method, routeKey, path));
  } catch (err) {
    console.error(err);
    finish({ status: 500, body: errorBody("internal_error", "The stand-in hit an unexpected error.") });
  }
}

async function handleControl(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> {
  const method = req.method ?? "GET";
  const allow = (methods: string): void =>
    sendJson(res, 405, errorBody("method_not_allowed", `Use ${methods}.`), { Allow: methods });

  switch (url.pathname) {
    case "/__health":
      if (method !== "GET") return allow("GET");
      return sendJson(res, 200, {
        status: "ok",
        service: "workshop-stub",
        scenario: current.name,
        port: listeningPort,
        pid: process.pid,
        calls: calls.length,
      });

    case "/__scenarios":
      if (method !== "GET") return allow("GET");
      return sendJson(res, 200, { current: current.name, scenarios: SCENARIOS.map(describe) });

    case "/__scenario": {
      if (method !== "POST") return allow("POST");
      const body = await readBody(req);
      const name = isRecord(body.json) ? body.json.name : undefined;
      if (body.invalid || typeof name !== "string") {
        return sendJson(res, 400, errorBody("bad_request", 'Send JSON like {"name":"checkin-dev"}.'));
      }
      const next = findScenario(name);
      if (!next) {
        return sendJson(res, 400, {
          error: {
            code: "unknown_scenario",
            message: `No scenario named "${name}".`,
            scenarios: SCENARIOS.map((s) => s.name),
          },
        });
      }
      switchScenario(next);
      console.log(`scenario -> ${next.name} (state and call log reset)`);
      return sendJson(res, 200, { scenario: next.name, reset: true });
    }

    case "/__calls":
      if (method === "GET") return sendJson(res, 200, calls);
      if (method === "DELETE") {
        const cleared = calls.length;
        calls = [];
        nextSeq = 1;
        return sendJson(res, 200, { cleared });
      }
      return allow("GET, DELETE");

    default:
      return sendJson(res, 404, errorBody("not_found", `No control endpoint ${url.pathname}.`));
  }
}

function describe(s: Scenario): Record<string, unknown> {
  return {
    name: s.name,
    tier: s.tier,
    summary: s.summary,
    appointment: appointmentLabel(s),
    eligibility: eligibilityLabel(s),
  };
}

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname.startsWith("/__")) return await handleControl(req, res, url);
    return await handleUpstreamCall(req, res, url);
  } catch (err) {
    console.error(err);
    sendJson(res, 500, errorBody("internal_error", "The stand-in hit an unexpected error."));
  }
}

// ---------------------------------------------------------------- listening

function listen(server: Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error): void => {
      server.off("listening", onListening);
      reject(err);
    };
    const onListening = (): void => {
      server.off("error", onError);
      server.on("error", (err) => console.error("server error:", err.message)); // later errors are logged, not fatal
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen({ port, host });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

function makeServer(): Server {
  return createServer((req, res) => {
    void handle(req, res);
  });
}

// 127.0.0.1 always; ::1 as well when this machine has IPv6 loopback, so "localhost" works either way.
async function listenLoopback(wanted: number): Promise<{ servers: Server[]; port: number }> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const v4 = makeServer();
    await listen(v4, wanted, "127.0.0.1");
    const port = (v4.address() as AddressInfo).port;
    const v6 = makeServer();
    try {
      await listen(v6, port, "::1");
      return { servers: [v4, v6], port };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "EADDRINUSE") {
        await close(v4);
        if (wanted === 0) continue; // try another ephemeral port
        throw Object.assign(new Error(`port ${port} is in use on ::1`), { code });
      }
      return { servers: [v4], port }; // no IPv6 loopback here
    }
  }
  throw new Error("could not find a port that is free on both 127.0.0.1 and ::1");
}

// ---------------------------------------------------------------- CLI

type Options = { port: number; scenario: string; list: boolean; help: boolean };

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

function parseArgs(argv: string[]): Options {
  // Read SIM_PORT from .env (or .env.example) the same way the gateway does. A real environment variable wins.
  loadEnv(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
  const fromEnv = process.env.SIM_PORT;
  const opts: Options = { port: fromEnv === undefined || fromEnv === "" ? 4300 : Number(fromEnv), scenario: DEFAULT_SCENARIO, list: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    const [flag, inline] = arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, undefined];
    const value = (): string => {
      if (inline !== undefined) return inline;
      const next = argv[++i];
      if (next === undefined) fail(`${flag} needs a value`);
      return next;
    };
    if (flag === "--port") opts.port = Number(value());
    else if (flag === "--scenario") opts.scenario = value();
    else if (flag === "--list") opts.list = true;
    else if (flag === "--help" || flag === "-h") opts.help = true;
    else fail(`Unknown option: ${arg}\nUse --help to see the options.`);
  }
  if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) {
    fail(`Invalid port. Use a whole number from 0 to 65535 (0 picks a free port).`);
  }
  return opts;
}

const USAGE = `Local stand-in for the appointments and eligibility services.

Usage: tsx stub/server.ts [--port <n>] [--scenario <name>]

  --port <n>         port to listen on (default: SIM_PORT or 4300, 0 picks a free port)
  --scenario <name>  scenario to start with (default: ${DEFAULT_SCENARIO})
  --list             print the scenarios as JSON and exit

Scenarios: ${SCENARIOS.map((s) => s.name).join(", ")}`;

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(USAGE);
    return;
  }
  if (opts.list) {
    console.log(JSON.stringify({ default: DEFAULT_SCENARIO, scenarios: SCENARIOS.map(describe) }, null, 2));
    return;
  }
  const scenario = findScenario(opts.scenario);
  if (!scenario) {
    fail(`Unknown scenario "${opts.scenario}".\nChoose one of: ${SCENARIOS.map((s) => s.name).join(", ")}`);
  }
  switchScenario(scenario);

  let started: { servers: Server[]; port: number };
  try {
    started = await listenLoopback(opts.port);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EADDRINUSE") {
      console.error(`Port ${opts.port} is already in use. Stop whatever holds it, or pick another port with --port or SIM_PORT.`);
    } else {
      console.error(`Could not start the stand-in: ${(err as Error).message}`);
    }
    process.exit(1);
  }
  listeningPort = started.port;
  const where = started.servers.length === 2 ? "127.0.0.1 and ::1" : "127.0.0.1";
  console.log(`stand-in ready on ${where}, port ${started.port}, scenario ${scenario.name}`);
  console.log(`STUB_LISTENING ${started.port}`);

  let stopping = false;
  const stop = (): void => {
    if (stopping) return;
    stopping = true;
    for (const t of timers) clearTimeout(t);
    void Promise.all(started.servers.map(close)).then(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  process.on("SIGHUP", stop);
}

void main();
