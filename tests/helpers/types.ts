// Shared types for the test runner.

// base  = health and sibling-route checks (always expected to pass)
// core  = every behavior the spec prompt names
// edit  = needs the live requirement edit
// bonus = extra credit
export type Tier = "base" | "core" | "edit" | "bonus";

// One upstream call the gateway made, as recorded by the stand-in.
export type Call = {
  routeKey: string;
  method: string;
  path: string;
  query: string;
  status: number | null;
  requestBody: unknown;
  injected: boolean;
};

export type Reply = {
  status: number;
  headers: Headers;
  body: unknown;
  text: string;
  ms: number;
};

export type Check = {
  what: string;
  expected: string;
  actual: string;
  ok: boolean;
};

// Everything a case needs to talk to the running gateway and stand-in.
export type Ctx = {
  /** Switch the stand-in to a scenario (this also resets its state and call log). */
  useScenario(name: string): Promise<void>;
  /** Send a request to the gateway. `token: null` sends no Authorization header. */
  send(method: string, path: string, opts?: SendOptions): Promise<Reply>;
  /** Read the upstream calls recorded since the last scenario switch. */
  calls(): Promise<Call[]>;
};

export type SendOptions = {
  token?: string | null;
  json?: unknown;
};

export type Case = {
  id: string;
  name: string;
  tier: Tier;
  scenario: string;
  /** One-line description of the expected result, shown on a pass. */
  expect: string;
  /** One-line hint, shown on a fail. */
  hint: string;
  /** Wait until this many ms have passed since the case started before moving on. */
  settleMs?: number;
  run(ctx: Ctx): Promise<Check[]>;
};

export type CaseResult = {
  case: Case;
  checks: Check[];
  error?: string;
  ok: boolean;
  ms: number;
};
