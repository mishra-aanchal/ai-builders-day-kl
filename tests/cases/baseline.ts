// Baseline checks: the routes that ship with the starter kit. These do not need the check-in route.

import { Checks } from "../helpers/checks";
import type { Case } from "../helpers/types";

export const baselineCases: Case[] = [
  {
    id: "b1",
    name: "health",
    tier: "base",
    scenario: "checkin-dev",
    expect: "GET /api/health answers 200 with status ok, no token needed",
    hint: "check frontend/api/health.ts and that the gateway is running (npm run up)",
    async run(ctx) {
      const t = new Checks();
      const res = await ctx.send("GET", "/api/health", { token: null });
      t.status(res, 200);
      t.body(res, "status", "ok");
      return t.list;
    },
  },
  {
    id: "b2",
    name: "coverage read",
    tier: "base",
    scenario: "checkin-dev",
    expect: "GET /api/insurance/coverage/101 answers 200 and shows an active record",
    hint: "the coverage route reads the eligibility stand-in; run npm run doctor to check the wiring",
    async run(ctx) {
      const t = new Checks();
      const res = await ctx.send("GET", "/api/insurance/coverage/101");
      t.status(res, 200);
      t.truthy("body mentions status active", "active", res.text.includes('"active"') ? "active" : "not found", res.text.includes('"active"'));
      return t.list;
    },
  },
  {
    id: "b3",
    name: "coverage without token",
    tier: "base",
    scenario: "checkin-dev",
    expect: "GET /api/insurance/coverage/101 with no token answers 401 unauthorized",
    hint: "the coverage route should call requireApiKey(req)",
    async run(ctx) {
      const t = new Checks();
      const res = await ctx.send("GET", "/api/insurance/coverage/101", { token: null });
      t.status(res, 401);
      t.body(res, "error.code", "unauthorized");
      return t.list;
    },
  },
  {
    id: "b4",
    name: "appointment read",
    tier: "base",
    scenario: "checkin-dev",
    expect: "GET /api/insurance/appointments/1 answers 200 with the appointment",
    hint: "the route reads the appointments stand-in; run npm run doctor to check the wiring",
    async run(ctx) {
      const t = new Checks();
      const res = await ctx.send("GET", "/api/insurance/appointments/1");
      t.status(res, 200);
      t.truthy("body mentions status scheduled", "scheduled", res.text.includes('"scheduled"') ? "scheduled" : "not found", res.text.includes('"scheduled"'));
      return t.list;
    },
  },
  {
    id: "b5",
    name: "bad appointment id",
    tier: "base",
    scenario: "checkin-dev",
    expect: "GET /api/insurance/appointments/abc answers 400 bad_id",
    hint: "ids are validated with parseId(req.query.id)",
    async run(ctx) {
      const t = new Checks();
      const res = await ctx.send("GET", "/api/insurance/appointments/abc");
      t.status(res, 400);
      t.body(res, "error.code", "bad_id");
      return t.list;
    },
  },
  {
    id: "b6",
    name: "unknown route",
    tier: "base",
    scenario: "checkin-dev",
    expect: "GET /api/nope answers 404 not_found",
    hint: "unknown paths should answer with the not_found error envelope",
    async run(ctx) {
      const t = new Checks();
      const res = await ctx.send("GET", "/api/nope");
      t.status(res, 404);
      t.body(res, "error.code", "not_found");
      return t.list;
    },
  },
  {
    id: "b7",
    name: "wrong method",
    tier: "base",
    scenario: "checkin-dev",
    expect: "POST /api/insurance/coverage/101 answers 405 method_not_allowed with Allow: GET",
    hint: "the coverage route should call requireMethod(req, [\"GET\"])",
    async run(ctx) {
      const t = new Checks();
      const res = await ctx.send("POST", "/api/insurance/coverage/101", { json: {} });
      t.status(res, 405);
      t.body(res, "error.code", "method_not_allowed");
      t.allows(res, "GET");
      return t.list;
    },
  },
];
