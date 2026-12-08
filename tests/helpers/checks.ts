// Small assertion helpers. Cases collect Check results instead of throwing, so a failing
// case can show everything that was wrong at once.

import type { Call, Check, Reply } from "./types";

export function show(value: unknown): string {
  if (value === undefined) return "(missing)";
  if (value === null) return "null";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

// Read a dotted path out of a parsed JSON body: field(body, "error.code").
export function field(body: unknown, dotted: string): unknown {
  let cur: unknown = body;
  for (const key of dotted.split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}

export class Checks {
  readonly list: Check[] = [];

  equal(what: string, expected: unknown, actual: unknown): void {
    this.list.push({ what, expected: show(expected), actual: show(actual), ok: expected === actual });
  }

  truthy(what: string, expected: string, actual: string, ok: boolean): void {
    this.list.push({ what, expected, actual, ok });
  }

  /** HTTP status of a reply. */
  status(reply: Reply, expected: number): void {
    this.equal("status", expected, reply.status);
  }

  /** A JSON field in the reply body. */
  body(reply: Reply, dotted: string, expected: unknown): void {
    this.equal(dotted, expected, field(reply.body, dotted));
  }

  /** The Allow header lists a method. */
  allows(reply: Reply, method: string): void {
    const allow = (reply.headers.get("allow") ?? "")
      .split(",")
      .map((m) => m.trim().toUpperCase())
      .filter(Boolean);
    this.truthy("Allow header", method, allow.length ? allow.join(", ") : "(missing)", allow.includes(method));
  }

  /** The gateway made no write (anything but GET) to any upstream. */
  noWrite(calls: Call[]): void {
    const writes = calls.filter((c) => c.method !== "GET");
    this.truthy("upstream writes", "none", writes.length ? writes.map(describe).join(", ") : "none", writes.length === 0);
  }

  /** The gateway made no upstream call to this service. */
  noCallTo(calls: Call[], routeKey: string): void {
    const hits = calls.filter((c) => c.routeKey === routeKey);
    this.truthy(`calls to ${routeKey}`, "none", hits.length ? hits.map(describe).join(", ") : "none", hits.length === 0);
  }

  /** At least one matching call was made. */
  hasCall(calls: Call[], want: CallSpec): void {
    this.truthy(
      "upstream calls",
      `includes ${describeSpec(want)}`,
      calls.length ? calls.map(describe).join(" > ") : "none",
      calls.some((c) => matches(c, want)),
    );
  }

  /** The upstream calls were exactly this list, in this order. */
  exactCalls(calls: Call[], want: CallSpec[]): void {
    const ok = calls.length === want.length && want.every((w, i) => matches(calls[i]!, w));
    this.truthy(
      "upstream calls",
      want.length ? want.map(describeSpec).join(" > ") : "none",
      calls.length ? calls.map(describe).join(" > ") : "none",
      ok,
    );
  }

  /** Exactly this many writes to the appointments service. */
  writeCount(calls: Call[], n: number): void {
    const writes = calls.filter((c) => c.routeKey === "appointments" && c.method === "PATCH");
    this.equal("PATCH calls to appointments", n, writes.length);
  }

  get ok(): boolean {
    return this.list.every((c) => c.ok);
  }
}

export type CallSpec = {
  routeKey: "appointments" | "eligibility";
  method: "GET" | "PATCH";
  path: string;
  query?: string;
  body?: unknown;
};

function matches(call: Call, want: CallSpec): boolean {
  if (call.routeKey !== want.routeKey || call.method !== want.method || call.path !== want.path) return false;
  if (want.query !== undefined && call.query !== want.query) return false;
  if (want.body !== undefined && JSON.stringify(call.requestBody) !== JSON.stringify(want.body)) return false;
  return true;
}

// Same shape as `npm run sim -- calls`: routeKey, method, path and query.
function describe(call: Call): string {
  const q = call.query ? `?${call.query}` : "";
  return `${call.routeKey} ${call.method} ${call.path}${q}`;
}

function describeSpec(spec: CallSpec): string {
  const q = spec.query ? `?${spec.query}` : "";
  const body = spec.body !== undefined ? ` ${JSON.stringify(spec.body)}` : "";
  return `${spec.routeKey} ${spec.method} ${spec.path}${q}${body}`;
}

// Shorthand call specs used by the check-in cases.
export const GET_APPT = (id = 1): CallSpec => ({
  routeKey: "appointments",
  method: "GET",
  path: `/api/appointments/${id}`,
});
export const GET_ELIG: CallSpec = {
  routeKey: "eligibility",
  method: "GET",
  path: "/api/eligibility",
  query: "patient_id=101",
};
export const PATCH_APPT: CallSpec = {
  routeKey: "appointments",
  method: "PATCH",
  path: "/api/appointments/1",
  body: { status: "checked-in" },
};
