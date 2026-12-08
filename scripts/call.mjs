// Call the gateway from the terminal, the same way on every OS.
//   npm run call -- GET /api/health
//   npm run call -- POST /api/insurance/appointments/1/check-in
//   npm run call -- POST /api/some/route '{"name":"value"}'

import fs from "node:fs";
import { parseArgs } from "node:util";
import { UserError, c, http, loadConfig, runMain } from "./_lib.mjs";

const USAGE = `Call the gateway. Adds "Authorization: Bearer <GATEWAY_API_KEY>" unless you say otherwise.

Usage: npm run call -- METHOD PATH [jsonBody] [--no-auth] [--token <value>]

  METHOD     GET, POST, PUT, PATCH, DELETE ...
  PATH       for example /api/health (a full http:// URL also works)
  jsonBody   a JSON string, or @file.json to read it from a file. Sent as application/json.
  --no-auth  send no Authorization header
  --token    send this bearer token instead of the configured key

Put the -- after "npm run call" so npm does not swallow the flags.
Examples:
  npm run call -- GET /api/health
  npm run call -- GET /api/insurance/coverage/101
  npm run call -- POST /api/insurance/appointments/1/check-in
  npm run call -- POST /api/insurance/appointments/1/check-in --no-auth`;

const colorStatus = (status, text) => (status >= 500 ? c.red(text) : status >= 400 ? c.yellow(text) : c.green(text));

async function main() {
  let parsed;
  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      allowPositionals: true,
      options: {
        "no-auth": { type: "boolean", default: false },
        token: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (err) {
    throw new UserError(err.message, USAGE, 2);
  }
  const { values, positionals } = parsed;
  if (values.help) {
    console.log(USAGE);
    return;
  }
  const [methodArg, pathArg, bodyArg] = positionals;
  if (!methodArg || !pathArg) {
    const example = "Example: npm run call -- GET /api/health   (npm run call -- --help shows all options)";
    if (methodArg?.startsWith("/")) throw new UserError(`Missing the method. Did you mean: GET ${methodArg}`, example, 2);
    throw new UserError("Give a method and a path.", example, 2);
  }
  const method = methodArg.toUpperCase();
  if (!/^[A-Z]+$/.test(method)) throw new UserError(`"${methodArg}" is not an HTTP method.`, "Example: npm run call -- GET /api/health", 2);

  const cfg = loadConfig();
  const base = `http://localhost:${cfg.gatewayPort}`;
  const url = /^https?:\/\//i.test(pathArg) ? pathArg : `${base}${pathArg.startsWith("/") ? "" : "/"}${pathArg}`;

  const headers = {};
  let note = "no Authorization header";
  if (!values["no-auth"]) {
    const token = values.token ?? cfg.apiKey;
    if (token) {
      headers.Authorization = `Bearer ${token}`;
      note = values.token ? "bearer token from --token" : "bearer key from GATEWAY_API_KEY";
    } else {
      note = "no Authorization header (GATEWAY_API_KEY is empty)";
    }
  }

  let body;
  if (bodyArg !== undefined) {
    body = bodyArg.startsWith("@") ? readBodyFile(bodyArg.slice(1)) : bodyArg;
    headers["Content-Type"] = "application/json";
  }

  console.log(c.bold(`${method} ${url}`) + c.dim(`   (${note})`));
  let res = await http(url, { method, headers, body, timeoutMs: 30000 });
  // The gateway restarts for about 100 ms each time a route file is saved. Give it a second, once.
  if (!res.ok && refused(res)) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    res = await http(url, { method, headers, body, timeoutMs: 30000 });
  }
  if (!res.ok) {
    const code = res.error?.cause?.code ?? res.error?.code;
    if (res.error?.name === "TimeoutError") throw new UserError("No answer within 30 seconds.", "Check the gateway log: npm run gw -- logs");
    if (code === "ECONNREFUSED" || code === "ECONNRESET" || code === "EADDRNOTAVAIL" || code === "ENOTFOUND" || res.error?.message === "fetch failed") {
      throw new UserError(
        `Could not reach ${url.startsWith(base) ? `the gateway at ${base}` : url} (${code ?? "connection failed"}).`,
        "The gateway is not running. Start everything with: npm run up\nIf you just saved a route file, wait a second and try again.",
      );
    }
    throw new UserError(`Request failed: ${res.error?.message ?? res.error}`);
  }

  console.log(colorStatus(res.status, `HTTP ${res.status} ${res.statusText}`) + c.dim(`   (${res.ms} ms)`));
  for (const name of ["Allow", "Content-Type", "WWW-Authenticate", "Retry-After"]) {
    const value = res.headers.get(name);
    if (value) console.log(`${name}: ${value}`);
  }
  console.log("");
  if (res.json !== null) console.log(JSON.stringify(res.json, null, 2));
  else if (res.text) console.log(res.text);
  else console.log(c.dim("(empty body)"));
}

function refused(res) {
  return (res.error?.cause?.code ?? res.error?.code) === "ECONNREFUSED";
}

function readBodyFile(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    throw new UserError(`Could not read the body file: ${file}`, undefined, 2);
  }
}

runMain(main);
