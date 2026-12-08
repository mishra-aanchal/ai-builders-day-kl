// Friendly console output for the test runner.

import type { Case, CaseResult, Check, Tier } from "./types";

const useColor = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
const paint = (code: string) => (text: string) => (useColor ? `\x1b[${code}m${text}\x1b[0m` : text);

export const style = {
  green: paint("32"),
  red: paint("31"),
  yellow: paint("33"),
  dim: paint("2"),
  bold: paint("1"),
};

const TIER_LABEL: Record<Tier, string> = {
  base: "base ",
  core: "core ",
  edit: "edit ",
  bonus: "bonus",
};

export function describeFailures(checks: Check[]): string {
  const failed = checks.filter((c) => !c.ok);
  const shown = failed.slice(0, 3).map((c) => `${c.what}: expected ${c.expected}, got ${c.actual}`);
  if (failed.length > 3) shown.push(`+${failed.length - 3} more`);
  return shown.join("; ");
}

export function printCaseLine(result: CaseResult, blocking: boolean, hint: string, detailOverride?: string): void {
  const { case: c } = result;
  const label = `${TIER_LABEL[c.tier]} ${c.id.padEnd(3)} ${c.name.padEnd(30)}`;
  if (result.ok) {
    console.log(`  ${style.green("✔")} ${label} ${style.dim(c.expect)}`);
    return;
  }
  const mark = blocking ? style.red("✘") : style.yellow("!");
  const paintFail = blocking ? style.red : style.yellow;
  const detail = detailOverride ?? (result.error ? `error: ${result.error}` : describeFailures(result.checks));
  console.log(`  ${mark} ${label} ${paintFail(detail)}`);
  console.log(`      ${style.dim("hint:")} ${hint}`);
}

export function printSummary(results: CaseResult[], strict: boolean): { blocking: number; warnings: number } {
  const tiers: Tier[] = ["base", "core", "edit", "bonus"];
  let blocking = 0;
  let warnings = 0;
  console.log("");
  for (const tier of tiers) {
    const inTier = results.filter((r) => r.case.tier === tier);
    if (inTier.length === 0) continue;
    const passed = inTier.filter((r) => r.ok).length;
    const failed = inTier.length - passed;
    const isBlocking = strict || tier === "base" || tier === "core";
    if (isBlocking) blocking += failed;
    else warnings += failed;
    const text = `${TIER_LABEL[tier]} ${passed}/${inTier.length} passed`;
    console.log(`  ${failed === 0 ? style.green(text) : isBlocking ? style.red(text) : style.yellow(text)}`);
  }
  return { blocking, warnings };
}

export function isBlocking(c: Case, strict: boolean): boolean {
  return strict || c.tier === "base" || c.tier === "core";
}
