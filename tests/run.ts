// Friendly test runner for the healthcare gateway.
//
//   npm run verify:baseline   baseline checks only
//   npm run verify:checkin    check-in cases (core fails the run; edit and bonus only warn)
//   npm test                  everything, and every case must pass (--strict)
//
// It starts its own stand-in and gateway on free ports, so it never clashes with
// `npm run up` on 4300 and 4400. Both are stopped again when it finishes or you press Ctrl+C.

import { baselineCases } from "./cases/baseline";
import { CHECKIN_FILE, checkinCases } from "./cases/checkin";
import { Harness, HarnessError } from "./helpers/harness";
import { isBlocking, printCaseLine, printSummary, style } from "./helpers/report";
import type { Case, CaseResult, Check, Ctx } from "./helpers/types";

const USAGE = `Usage: tsx tests/run.ts [baseline|checkin|all] [--strict] [--only <ids>] [--logs]

  baseline|checkin|all   which cases to run (default: all)
  --strict               edit and bonus failures fail the run too (npm test uses this)
  --only <ids>           run only these case ids, for example --only 1,5,2b
  --logs                 print the stand-in and gateway output at the end

Exit codes: 0 all required cases passed, 1 a required case failed, 2 the test setup itself broke.`;

type Mode = "baseline" | "checkin" | "all";
type Args = { mode: Mode; strict: boolean; only: string[] | null; logs: boolean };

function parseArgs(argv: string[]): Args | null {
  const args: Args = { mode: "all", strict: false, only: null, logs: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "baseline" || a === "checkin" || a === "all") args.mode = a;
    else if (a === "--strict") args.strict = true;
    else if (a === "--logs") args.logs = true;
    else if (a === "--only") args.only = (argv[++i] ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
    else if (a === "--help" || a === "-h") return null;
    else {
      console.error(`Unknown argument: ${a}\n\n${USAGE}`);
      process.exit(2);
    }
  }
  return args;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function runCase(c: Case, ctx: Ctx): Promise<CaseResult> {
  const started = performance.now();
  let checks: Check[] = [];
  let error: string | undefined;
  try {
    await ctx.useScenario(c.scenario);
    checks = await c.run(ctx);
  } catch (err) {
    error = (err as Error).message;
  }
  const ms = performance.now() - started;
  // Only a case that really sat waiting on the stand-in (the slow one) needs to let it finish.
  if (c.settleMs && ms > 1000) await sleep(Math.max(0, c.settleMs - ms));
  return { case: c, checks, error, ok: !error && checks.every((check) => check.ok), ms };
}

// What state is the check-in route in? "missing" means POST check-in answers 404 not_found without
// touching any upstream. "load-error" means the file exists but the gateway could not load it
// (a syntax error, a wrong import path), which answers 500 handler_load_error with the reason.
type RouteState = { kind: "ok" } | { kind: "missing" } | { kind: "load-error"; message: string };

async function probeCheckInRoute(ctx: Ctx): Promise<RouteState> {
  try {
    await ctx.useScenario("checkin-dev");
    const res = await ctx.send("POST", "/api/insurance/appointments/1/check-in");
    const error = (res.body as { error?: { code?: string; message?: string } } | null)?.error;
    if (res.status === 500 && error?.code === "handler_load_error") {
      return { kind: "load-error", message: error.message ?? "no message" };
    }
    const calls = await ctx.calls();
    if (res.status === 404 && error?.code === "not_found" && calls.length === 0) return { kind: "missing" };
  } catch {
    // fall through: let the cases report what they see
  }
  return { kind: "ok" };
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  if (!args) {
    console.log(USAGE);
    return 0;
  }

  let cases: Case[] = [];
  if (args.mode !== "checkin") cases = cases.concat(baselineCases);
  if (args.mode !== "baseline") cases = cases.concat(checkinCases);
  if (args.only) {
    cases = cases.filter((c) => args.only!.includes(c.id.toLowerCase()));
    if (cases.length === 0) {
      console.error(`No case matches --only ${args.only.join(",")}`);
      return 2;
    }
  }

  const harness = new Harness();
  const onSignal = () => {
    console.log("\nStopping the stand-in and gateway...");
    harness.stop().finally(() => process.exit(130));
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  try {
    console.log(style.bold("Healthcare gateway checks"));
    console.log(style.dim("  starting a private stand-in and gateway on free ports..."));
    await harness.start();
    console.log(style.dim(`  stand-in ${harness.stubUrl}  gateway ${harness.gatewayUrl}`));
    const ctx = harness.ctx();

    const needsCheckIn = cases.some((c) => c.tier !== "base");
    const route: RouteState = needsCheckIn ? await probeCheckInRoute(ctx) : { kind: "ok" };

    const results: CaseResult[] = [];
    let section: "base" | "checkin" | null = null;
    for (const c of cases) {
      const which = c.tier === "base" ? "base" : "checkin";
      if (which !== section) {
        section = which;
        console.log(`\n${style.bold(which === "base" ? "Baseline" : "Check-in")}`);
        if (which === "checkin" && route.kind === "load-error") {
          console.log(`  ${style.red("The route file could not be loaded:")} ${route.message}`);
          console.log(`  ${style.yellow("Fix the syntax or import error, then run this again. The gateway log has the full stack: npm run gw -- logs")}`);
        }
        if (which === "checkin" && route.kind === "missing") {
          console.log(`  ${style.yellow("The check-in route does not exist yet.")} POST /api/insurance/appointments/1/check-in answers 404 and calls no upstream.`);
          console.log(`  ${style.yellow("Create")} ${CHECKIN_FILE} ${style.yellow("(Kiro builds it in the workshop), then run this again.")}`);
        }
      }
      const result = await runCase(c, ctx);
      results.push(result);
      const checkIn = c.tier !== "base";
      let hint = c.hint;
      let detail: string | undefined;
      if (checkIn && route.kind === "missing") {
        hint = `route not found: create ${CHECKIN_FILE}`;
        detail = "got 404 not_found, no upstream call";
      } else if (checkIn && route.kind === "load-error") {
        hint = "the route file does not load; fix that first (see the message above)";
        detail = "got 500 handler_load_error";
      }
      printCaseLine(result, isBlocking(c, args.strict), hint, detail);
    }

    const { blocking, warnings } = printSummary(results, args.strict);
    const total = results.length;
    const passed = results.filter((r) => r.ok).length;
    console.log("");
    if (blocking === 0 && warnings === 0) {
      console.log(style.green(`All ${total} cases passed.`));
    } else if (blocking === 0) {
      const open = results.filter((r) => !r.ok).map((r) => `${r.case.id} ${r.case.name} (${r.case.tier})`);
      console.log(style.yellow(`Core cases pass. Still failing: ${open.join(", ")}.`));
      console.log(style.yellow(`Fix ${warnings === 1 ? "it" : "them"} too; npm test (--strict) requires every case.`));
    } else {
      console.log(style.red(`${passed}/${total} cases passed. Fix the ${blocking} case${blocking === 1 ? "" : "s"} marked ✘ first.`));
    }

    if (args.logs || results.some((r) => r.error)) {
      console.log(`\n${style.dim(harness.logs())}`);
    }
    return blocking === 0 ? 0 : 1;
  } catch (err) {
    if (err instanceof HarnessError) {
      console.error(style.red(`\nTest setup problem: ${err.message}`));
      console.error("Try `npm run doctor` for a checklist of what the kit needs.");
    } else {
      console.error(style.red(`\nUnexpected error: ${(err as Error).stack ?? err}`));
    }
    return 2;
  } finally {
    await harness.stop();
  }
}

process.exitCode = await main();
