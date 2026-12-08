import { statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { sendError, HttpError } from "../frontend/api/_lib/errors";
import type { ApiRequest, ApiResponse } from "../frontend/api/_lib/types";
import { loadEnv } from "./env";
import { matchRoute } from "./router";

// Local gateway: serves every file under frontend/api as a route. See router.ts for the rules.
// Run it with `npm run gateway` (restarts when a route file changes) or `tsx server/dev-server.ts`.

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const apiRoot = join(root, "frontend", "api");
const MAX_BODY_BYTES = 1024 * 1024;

const envFile = loadEnv(root); // process env wins over the file

// A stray rejected promise in a handler should be logged, not kill the server.
process.on("unhandledRejection", (err) => console.error("Unhandled rejection:", err));

function errorBody(code: string, message: string) {
  return { error: { code, message } };
}

// Reads the request body (up to MAX_BODY_BYTES) and parses it as JSON.
// A bad body is reported lazily: req.body throws 400 invalid_json only when a handler reads it,
// so the check order stays method -> auth -> id -> work.
function readBody(req: IncomingMessage): Promise<{ value?: unknown; error?: HttpError }> {
  return new Promise((done) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) tooLarge = true;
      else chunks.push(chunk);
    });
    req.on("error", () => done({}));
    req.on("end", () => {
      if (tooLarge) return done({ error: new HttpError(400, "invalid_json", "Request body is larger than 1 MiB") });
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text.trim()) return done({});
      try {
        done({ value: JSON.parse(text) });
      } catch {
        done({ error: new HttpError(400, "invalid_json", "Request body is not valid JSON") });
      }
    });
  });
}

function decorate(res: ServerResponse): ApiResponse {
  const api = res as ApiResponse;
  api.status = (code: number) => {
    res.statusCode = code;
    return api;
  };
  api.json = (body: unknown) => {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify(body ?? null));
  };
  return api;
}

async function handle(rawReq: IncomingMessage, rawRes: ServerResponse): Promise<void> {
  const started = Date.now();
  const method = rawReq.method ?? "GET";
  const url = rawReq.url ?? "/";
  // One log line per request, written when the response is done (or the client went away).
  rawRes.on("close", () => {
    const outcome = rawRes.writableFinished ? rawRes.statusCode : "aborted";
    console.log(`${method} ${url} -> ${outcome} (${Date.now() - started} ms)`);
  });

  const res = decorate(rawRes);
  const body = await readBody(rawReq);

  // Split by hand: new URL("//x/y", base) would treat "x" as a host.
  const queryStart = url.indexOf("?");
  const pathname = queryStart === -1 ? url : url.slice(0, queryStart);
  const search = queryStart === -1 ? "" : url.slice(queryStart + 1);

  const match = matchRoute(apiRoot, pathname);
  if (!match) {
    res.status(404).json(errorBody("not_found", `No route for ${method} ${pathname}`));
    return;
  }

  const query: Record<string, string | string[] | undefined> = Object.create(null);
  for (const [key, value] of new URLSearchParams(search)) {
    const previous = query[key];
    query[key] = previous === undefined ? value : ([] as string[]).concat(previous, value);
  }
  Object.assign(query, match.params); // path params beat query-string params of the same name

  const req = rawReq as ApiRequest;
  req.query = query;
  Object.defineProperty(req, "body", {
    enumerable: false,
    get() {
      if (body.error) throw body.error;
      return body.value;
    },
  });

  const file = relative(root, match.file);
  let handler: unknown;
  try {
    // The version suffix makes an edited route file load fresh even before the watcher restarts us.
    const { mtimeMs, size } = statSync(match.file);
    handler = (await import(`${pathToFileURL(match.file).href}?v=${mtimeMs}-${size}`)).default;
    if (typeof handler !== "function") throw new Error("the file must default-export a handler function");
  } catch (err) {
    console.error(`Could not load ${file}:`, err);
    const reason = (err instanceof Error ? err.message : String(err))
      .split(root + sep).join("") // show project-relative paths
      .split(pathToFileURL(root).href + "/").join("")
      .replace(/\s*\n\s*/g, " ");
    res.status(500).json(errorBody("handler_load_error", `Could not load ${file}: ${reason}`));
    return;
  }

  try {
    await (handler as (req: ApiRequest, res: ApiResponse) => unknown)(req, res);
  } catch (err) {
    sendError(res, err); // handlers not wrapped in withHandler still get the envelope
  }
}

function listen(server: Server, port: number, host: string): Promise<number> {
  return new Promise((resolvePort, reject) => {
    server.once("error", reject);
    server.listen({ port, host, ipv6Only: host === "::1" }, () => {
      server.off("error", reject);
      resolvePort((server.address() as { port: number }).port);
    });
  });
}

async function main(): Promise<void> {
  const port = Number(process.env.GATEWAY_PORT ?? 4400);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`GATEWAY_PORT must be a whole number from 0 to 65535, got "${process.env.GATEWAY_PORT}".`);
    process.exit(1);
  }

  const onRequest = (req: IncomingMessage, res: ServerResponse) => {
    handle(req, res).catch((err) => sendError(decorate(res), err));
  };

  // Loopback only: nothing is exposed to the network. IPv4 first, then IPv6 when the machine has it.
  let actualPort: number;
  try {
    actualPort = await listen(createServer(onRequest), port, "127.0.0.1");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    console.error(
      code === "EADDRINUSE"
        ? `Port ${port} is already in use. Stop the other process or set GATEWAY_PORT to a free port.`
        : `Could not start the gateway: ${(err as Error).message}`,
    );
    process.exit(1);
  }
  try {
    await listen(createServer(onRequest), actualPort, "::1");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EADDRINUSE") console.warn(`Warning: port ${actualPort} is busy on ::1, so "localhost" may reach another process.`);
    // Any other error (no IPv6 on this machine) is fine: 127.0.0.1 is enough.
  }

  console.log(`Routes from ${relative(root, apiRoot)}/, config from ${envFile ?? "the process environment only"}`);
  if (!process.env.GATEWAY_API_KEY) console.warn("Warning: GATEWAY_API_KEY is not set, so protected routes answer 500 misconfigured.");
  console.log(`GATEWAY_LISTENING ${actualPort}`);
}

main();
