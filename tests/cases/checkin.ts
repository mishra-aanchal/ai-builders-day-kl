// The check-in cases. Tiers: core = every behavior the spec prompt names (its six items,
// including 404, 409, no_coverage and the single write), edit = needs the live requirement
// edit, bonus = extra credit that the spec prompt does not spell out.
//
// Hints point at the spec prompt item or the steering file instead of describing the route.

import { Checks, GET_APPT, GET_ELIG, PATCH_APPT } from "../helpers/checks";
import type { Case, Reply } from "../helpers/types";

export const CHECKIN_FILE = "frontend/api/insurance/appointments/[id]/check-in.ts";

const checkInPath = (id: string | number = 1) => `/api/insurance/appointments/${id}/check-in`;

// Slow case: the stand-in answers after 6500 ms, the route must give up at 5000 ms.
const SLOW_MIN_MS = 4500;
const SLOW_MAX_MS = 6400;

// Status plus error code for one of several requests inside a single case.
function expectError(t: Checks, label: string, reply: Reply, status: number, code: string): void {
  t.equal(`${label} status`, status, reply.status);
  t.equal(`${label} error.code`, code, (reply.body as { error?: { code?: string } } | null)?.error?.code);
}

export const checkinCases: Case[] = [
  {
    id: "1",
    name: "approved",
    tier: "core",
    scenario: "checkin-dev",
    expect: "200, already_checked_in false, status checked-in; calls: GET appointment, GET eligibility, one PATCH",
    hint: "answer 200 with { appointment, already_checked_in: false }; compare the calls with contracts/appointments-service.openapi.yaml and contracts/eligibility-service.openapi.yaml",
    async run(ctx) {
      const t = new Checks();
      const res = await ctx.send("POST", checkInPath());
      t.status(res, 200);
      t.body(res, "already_checked_in", false);
      t.body(res, "appointment.status", "checked-in");
      t.exactCalls(await ctx.calls(), [GET_APPT(), GET_ELIG, PATCH_APPT]);
      return t.list;
    },
  },
  {
    id: "2",
    name: "duplicate",
    tier: "core",
    scenario: "checkin-duplicate",
    expect: "200 with already_checked_in true, and no write",
    hint: "spec prompt item 4: already checked in answers 200 with already_checked_in: true and writes nothing",
    async run(ctx) {
      const t = new Checks();
      const res = await ctx.send("POST", checkInPath());
      t.status(res, 200);
      t.body(res, "already_checked_in", true);
      t.body(res, "appointment.status", "checked-in");
      t.noWrite(await ctx.calls());
      return t.list;
    },
  },
  {
    id: "2b",
    name: "duplicate stops after the read",
    tier: "edit",
    scenario: "checkin-duplicate",
    expect: "200 already_checked_in true; the only upstream call is GET appointment",
    hint: "the requirement you added in step 3 of PROMPTS.md: after the appointment read, no other upstream call",
    async run(ctx) {
      const t = new Checks();
      const res = await ctx.send("POST", checkInPath());
      t.status(res, 200);
      t.body(res, "already_checked_in", true);
      t.exactCalls(await ctx.calls(), [GET_APPT()]);
      return t.list;
    },
  },
  {
    id: "3",
    name: "denied",
    tier: "core",
    scenario: "checkin-denied",
    expect: "422 coverage_inactive, and no write",
    hint: "spec prompt item 2: coverage that is not active answers 422 coverage_inactive and changes nothing",
    async run(ctx) {
      const t = new Checks();
      const res = await ctx.send("POST", checkInPath());
      t.status(res, 422);
      t.body(res, "error.code", "coverage_inactive");
      const calls = await ctx.calls();
      t.hasCall(calls, GET_APPT());
      t.hasCall(calls, GET_ELIG);
      t.noWrite(calls);
      return t.list;
    },
  },
  {
    id: "4",
    name: "eligibility outage",
    tier: "core",
    scenario: "checkin-outage",
    expect: "502 upstream_error naming eligibility, and no write",
    hint: "spec prompt item 3: a failing eligibility service answers 502 upstream_error naming eligibility and changes nothing",
    async run(ctx) {
      const t = new Checks();
      const res = await ctx.send("POST", checkInPath());
      t.status(res, 502);
      t.body(res, "error.code", "upstream_error");
      t.body(res, "error.upstream", "eligibility");
      const calls = await ctx.calls();
      t.hasCall(calls, GET_APPT());
      t.noWrite(calls);
      return t.list;
    },
  },
  {
    id: "5",
    name: "slow eligibility",
    tier: "core",
    scenario: "checkin-slow",
    expect: `502 upstream_timeout naming eligibility after about 5 s (${SLOW_MIN_MS / 1000} to ${SLOW_MAX_MS / 1000} s), and no write`,
    hint: "spec prompt item 3: slow means more than 5 seconds; see \"Upstream calls\" in the steering file",
    // The stand-in answers at 6.5 s. Let that finish before the next scenario resets its log.
    settleMs: 7000,
    async run(ctx) {
      const t = new Checks();
      const res = await ctx.send("POST", checkInPath());
      t.status(res, 502);
      t.body(res, "error.code", "upstream_timeout");
      t.body(res, "error.upstream", "eligibility");
      t.truthy(
        "time to answer",
        `between ${SLOW_MIN_MS / 1000} s and ${SLOW_MAX_MS / 1000} s`,
        `${(res.ms / 1000).toFixed(1)} s`,
        res.ms >= SLOW_MIN_MS && res.ms < SLOW_MAX_MS,
      );
      const calls = await ctx.calls();
      t.hasCall(calls, GET_APPT());
      t.noWrite(calls);
      return t.list;
    },
  },
  {
    id: "6",
    name: "no token",
    tier: "core",
    scenario: "checkin-dev",
    expect: "401 unauthorized for a missing or wrong token, with no upstream call",
    hint: "see \"Auth\" in the steering file: reject before any upstream call",
    async run(ctx) {
      const t = new Checks();
      expectError(t, "no token", await ctx.send("POST", checkInPath(), { token: null }), 401, "unauthorized");
      expectError(t, "wrong token", await ctx.send("POST", checkInPath(), { token: "not-the-key" }), 401, "unauthorized");
      t.exactCalls(await ctx.calls(), []);
      return t.list;
    },
  },
  {
    id: "7",
    name: "bad id",
    tier: "core",
    scenario: "checkin-dev",
    expect: "400 bad_id for abc, 0, -1 and 1.5, with no upstream call",
    hint: "see \"Validation\" in the steering file: reject before any upstream call",
    async run(ctx) {
      const t = new Checks();
      for (const id of ["abc", "0", "-1", "1.5"]) {
        expectError(t, `id ${id}`, await ctx.send("POST", checkInPath(id)), 400, "bad_id");
      }
      t.exactCalls(await ctx.calls(), []);
      return t.list;
    },
  },
  {
    id: "8",
    name: "wrong method",
    tier: "core",
    scenario: "checkin-dev",
    expect: "405 method_not_allowed with Allow: POST for GET, PUT and DELETE, with no upstream call",
    hint: "see the handler pattern in the steering file: the method check sets the Allow header",
    async run(ctx) {
      const t = new Checks();
      for (const method of ["GET", "PUT", "DELETE"]) {
        const res = await ctx.send(method, checkInPath(), method === "PUT" ? { json: {} } : {});
        expectError(t, method, res, 405, "method_not_allowed");
        t.allows(res, "POST");
      }
      t.exactCalls(await ctx.calls(), []);
      return t.list;
    },
  },
  {
    id: "8b",
    name: "check order",
    tier: "bonus",
    scenario: "checkin-dev",
    expect: "method first (GET with no token is 405), then token (POST with no token and a bad id is 401), then id",
    hint: "see \"Handler pattern\" and \"Validation\" in the steering file: method, then token, then id",
    async run(ctx) {
      const t = new Checks();
      expectError(t, "GET, no token", await ctx.send("GET", checkInPath(), { token: null }), 405, "method_not_allowed");
      expectError(t, "POST, no token, id abc", await ctx.send("POST", checkInPath("abc"), { token: null }), 401, "unauthorized");
      expectError(t, "POST, token, id abc", await ctx.send("POST", checkInPath("abc")), 400, "bad_id");
      t.exactCalls(await ctx.calls(), []);
      return t.list;
    },
  },
  {
    id: "9",
    name: "unknown appointment",
    tier: "core",
    scenario: "checkin-dev",
    expect: "404 not_found; the only upstream call is GET appointment 999",
    hint: "spec prompt item 5: an unknown appointment answers 404 not_found",
    async run(ctx) {
      const t = new Checks();
      const res = await ctx.send("POST", checkInPath(999));
      t.status(res, 404);
      t.body(res, "error.code", "not_found");
      t.exactCalls(await ctx.calls(), [GET_APPT(999)]);
      return t.list;
    },
  },
  {
    id: "10",
    name: "no eligibility record",
    tier: "core",
    scenario: "checkin-no-coverage",
    expect: "422 no_coverage, and no write",
    hint: "spec prompt item 2: no eligibility record answers 422 no_coverage, which is not the same code as coverage_inactive",
    async run(ctx) {
      const t = new Checks();
      const res = await ctx.send("POST", checkInPath());
      t.status(res, 422);
      t.body(res, "error.code", "no_coverage");
      t.noWrite(await ctx.calls());
      return t.list;
    },
  },
  {
    id: "11",
    name: "cancelled appointment",
    tier: "core",
    scenario: "checkin-illegal-transition",
    expect: "409 illegal_transition, no eligibility call, and no write",
    hint: "spec prompt item 5: a status other than active or scheduled answers 409 illegal_transition; the failing check names the call it did not expect",
    async run(ctx) {
      const t = new Checks();
      const res = await ctx.send("POST", checkInPath());
      t.status(res, 409);
      t.body(res, "error.code", "illegal_transition");
      const calls = await ctx.calls();
      t.noCallTo(calls, "eligibility");
      t.noWrite(calls);
      return t.list;
    },
  },
  {
    id: "12",
    name: "active status checks in",
    tier: "core",
    scenario: "checkin-active",
    expect: "200, already_checked_in false, status checked-in, one PATCH",
    hint: "spec prompt item 5: both active and scheduled can be checked in",
    async run(ctx) {
      const t = new Checks();
      const res = await ctx.send("POST", checkInPath());
      t.status(res, 200);
      t.body(res, "already_checked_in", false);
      t.body(res, "appointment.status", "checked-in");
      t.writeCount(await ctx.calls(), 1);
      return t.list;
    },
  },
  {
    id: "13",
    name: "appointments service down",
    tier: "bonus",
    scenario: "checkin-appointments-outage",
    expect: "502 upstream_error naming appointments, and no write",
    hint: "a failing appointments service on the read answers 502 upstream_error naming appointments",
    async run(ctx) {
      const t = new Checks();
      const res = await ctx.send("POST", checkInPath());
      t.status(res, 502);
      t.body(res, "error.code", "upstream_error");
      t.body(res, "error.upstream", "appointments");
      t.noWrite(await ctx.calls());
      return t.list;
    },
  },
  {
    id: "14",
    name: "write fails, not retried",
    tier: "core",
    scenario: "checkin-write-fails",
    expect: "502 naming appointments, and exactly one PATCH",
    hint: "spec prompt item 6: never retry the write; a failed write answers 502 naming appointments",
    async run(ctx) {
      const t = new Checks();
      const res = await ctx.send("POST", checkInPath());
      t.status(res, 502);
      t.body(res, "error.upstream", "appointments");
      t.writeCount(await ctx.calls(), 1);
      return t.list;
    },
  },
];
