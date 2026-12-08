// Starts the stand-in and the gateway on free ports and cleans them up again.

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { Call, Ctx, Reply, SendOptions } from "./types";

export const KIT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const API_KEY = "demo-key";
const START_TIMEOUT_MS = 20_000;
const REQUEST_TIMEOUT_MS = 20_000;

type Managed = { name: string; child: ChildProcess; log: string[] };

export class HarnessError extends Error {}

// Find tsx the same way the kit's own scripts do: from the kit root.
function resolveTsxCli(): string {
  const req = createRequire(path.join(KIT_ROOT, "package.json"));
  try {
    const pkgPath = req.resolve("tsx/package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { bin?: string | Record<string, string> };
    const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.tsx;
    if (bin) return path.join(path.dirname(pkgPath), bin);
  } catch {
    // fall through to the second attempt
  }
  try {
    return req.resolve("tsx/cli");
  } catch {
    throw new HarnessError("Cannot find tsx. Run `npm install` in the kit folder first.");
  }
}

export function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

function killTree(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      // Each child leads its own process group, so this reaches tsx and the node it spawns.
      process.kill(-child.pid, signal);
    }
  } catch {
    // already gone
  }
}

export class Harness {
  private procs: Managed[] = [];
  private stubPort = 0;
  private gatewayPort = 0;
  private cleaned = false;

  constructor() {
    // Last resort: if we are exiting for any reason, do not leave children behind.
    process.on("exit", () => this.killAllNow());
  }

  get gatewayUrl(): string {
    return `http://127.0.0.1:${this.gatewayPort}`;
  }

  get stubUrl(): string {
    return `http://127.0.0.1:${this.stubPort}`;
  }

  async start(): Promise<void> {
    const tsx = resolveTsxCli();

    this.stubPort = await findFreePort();
    await this.spawnAndWait(
      "stand-in",
      tsx,
      ["stub/server.ts", "--port", String(this.stubPort), "--scenario", "checkin-dev"],
      {},
      /STUB_LISTENING\s+(\d+)/,
    );

    this.gatewayPort = await findFreePort();
    await this.spawnAndWait(
      "gateway",
      tsx,
      ["server/dev-server.ts"],
      {
        GATEWAY_PORT: String(this.gatewayPort),
        GATEWAY_API_KEY: API_KEY,
        APPOINTMENTS_API_URL: `${this.stubUrl}/appointments`,
        ELIGIBILITY_API_URL: `${this.stubUrl}/eligibility`,
      },
      /GATEWAY_LISTENING\s+(\d+)/,
    );
  }

  private spawnAndWait(
    name: string,
    tsxCli: string,
    args: string[],
    env: Record<string, string>,
    ready: RegExp,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [tsxCli, ...args], {
        cwd: KIT_ROOT,
        env: { ...process.env, ...env },
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
        windowsHide: true,
      });
      const managed: Managed = { name, child, log: [] };
      this.procs.push(managed);

      let settled = false;
      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve();
      };
      const tail = () => managed.log.join("").split("\n").slice(-15).join("\n").trim();
      const onData = (chunk: Buffer) => {
        managed.log.push(chunk.toString());
        if (ready.test(managed.log.join(""))) finish();
      };
      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);
      child.once("error", (err) => finish(new HarnessError(`Could not start the ${name}: ${err.message}`)));
      child.once("exit", (code) =>
        finish(new HarnessError(`The ${name} exited early (code ${code}).\n${tail()}`)),
      );
      const timer = setTimeout(
        () => finish(new HarnessError(`The ${name} did not report it was listening within ${START_TIMEOUT_MS / 1000} s.\n${tail()}`)),
        START_TIMEOUT_MS,
      );
    });
  }

  /** Context handed to every case. */
  ctx(): Ctx {
    return {
      useScenario: async (name) => {
        const res = await this.fetchJson(`${this.stubUrl}/__scenario`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name }),
        });
        if (res.status !== 200) {
          throw new HarnessError(`The stand-in refused scenario "${name}" (${res.status}): ${res.text}`);
        }
      },
      send: (method, path, opts) => this.send(method, path, opts),
      calls: async () => {
        const res = await this.fetchJson(`${this.stubUrl}/__calls`);
        if (res.status !== 200) throw new HarnessError(`GET /__calls answered ${res.status}`);
        return normalizeCalls(res.body);
      },
    };
  }

  private send(method: string, path: string, opts: SendOptions = {}): Promise<Reply> {
    const headers: Record<string, string> = {};
    const token = opts.token === undefined ? API_KEY : opts.token;
    if (token !== null) headers.authorization = `Bearer ${token}`;
    let body: string | undefined;
    if (opts.json !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(opts.json);
    }
    return this.fetchJson(`${this.gatewayUrl}${path}`, { method, headers, body });
  }

  private async fetchJson(url: string, init: RequestInit = {}): Promise<Reply> {
    const started = performance.now();
    let res: Response;
    try {
      res = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch (err) {
      throw new HarnessError(`No answer from ${url}: ${(err as Error).message}`);
    }
    const text = await res.text();
    const ms = performance.now() - started;
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    return { status: res.status, headers: res.headers, body, text, ms };
  }

  /** Recent output from both servers, for debugging. */
  logs(): string {
    return this.procs.map((p) => `--- ${p.name} ---\n${p.log.join("").trim()}`).join("\n");
  }

  private killAllNow(): void {
    for (const p of this.procs) killTree(p.child, "SIGKILL");
  }

  /** Stop both servers and wait until they are gone. Safe to call twice. */
  async stop(): Promise<void> {
    if (this.cleaned) return;
    this.cleaned = true;
    for (const p of this.procs) killTree(p.child, "SIGTERM");
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && this.procs.some((p) => p.child.exitCode === null && p.child.signalCode === null)) {
      await new Promise((r) => setTimeout(r, 50));
    }
    this.killAllNow();
  }
}

// The stand-in may return a bare array or wrap it as { calls: [...] }.
function normalizeCalls(raw: unknown): Call[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { calls?: unknown }).calls)
      ? (raw as { calls: unknown[] }).calls
      : [];
  return list.map((item) => {
    const c = item as Record<string, unknown>;
    let pathPart = String(c.path ?? "");
    let query = "";
    if (typeof c.query === "string") query = c.query;
    else if (c.query && typeof c.query === "object") query = new URLSearchParams(c.query as Record<string, string>).toString();
    const q = pathPart.indexOf("?");
    if (q >= 0) {
      if (!query) query = pathPart.slice(q + 1);
      pathPart = pathPart.slice(0, q);
    }
    let requestBody = c.requestBody ?? null;
    if (typeof requestBody === "string") {
      try {
        requestBody = JSON.parse(requestBody);
      } catch {
        // keep the raw string
      }
    }
    return {
      routeKey: String(c.routeKey ?? ""),
      method: String(c.method ?? "").toUpperCase(),
      path: pathPart,
      query: query.replace(/^\?/, ""),
      status: typeof c.status === "number" ? c.status : null,
      requestBody,
      injected: c.injected === true,
    };
  });
}
