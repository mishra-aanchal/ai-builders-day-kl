# Prompts and steps for the Kiro and Postman session

Feature: **eligibility-gated check-in.** `POST /api/insurance/appointments/{id}/check-in` checks a patient in only if their coverage is active.

Before you start, finish [SETUP.md](SETUP.md) and keep the stand-in and gateway running (`npm run up`). Every command below runs in the kit folder.

Two things to know about this kit:

- The check-in route does not exist yet. Until Kiro builds it, `POST /api/insurance/appointments/1/check-in` answers `404 not_found`.
- There is no finished version to copy. You and Kiro build it. When something goes wrong, the checker (`npm run verify:checkin`) tells you what, and Kiro can fix it from that output.

## Demo 1: Kiro

### 1. Read the steering file

Open `.kiro/steering/api-conventions.md`. Look at the "Secrets" section: never write keys, use `{{vault:<id>}}` references. The one literal key allowed in this project is `demo-key`, a placeholder for local development.

Steering files are rules Kiro reads on every task. This one covers the routing layout, the handler pattern, the error envelope, how to call upstream services, and the definition of done. Open `.kiro/steering/local-dev.md` too; it explains how to run everything.

### 2. Paste the spec prompt into a new Kiro spec

In the Kiro panel, create a new spec (the Specs section has a plus button; or switch the chat to Spec mode). Paste this:

> Add an eligibility-gated check-in to the healthcare gateway.
>
> Route: `POST /api/insurance/appointments/{id}/check-in`, in `frontend/api/insurance/appointments/[id]/check-in.ts`. Follow the steering file.
>
> Dependencies, both read from environment variables:
> - appointments service (`APPOINTMENTS_API_URL`): `GET /api/appointments/{id}` and `PATCH /api/appointments/{id}`.
> - eligibility service (`ELIGIBILITY_API_URL`): `GET /api/eligibility?patient_id={patient_id}`.
>
> Behavior:
> 1. Check the patient in only if they have an active eligibility record. Then set the appointment status to `checked-in`.
> 2. If coverage is not active, return `422 coverage_inactive`. If there is no eligibility record, return `422 no_coverage`. Don't change the appointment in either case.
> 3. If eligibility is slow (more than 5 seconds) or fails, return `502` naming the upstream. Don't change the appointment.
> 4. If the appointment is already checked in, return `200` with `already_checked_in: true` and make no write.
> 5. Unknown appointment: `404`. Bad id: `400`. No token: `401`. Wrong method: `405`. Status other than `active` or `scheduled`: `409 illegal_transition`.
> 6. Never retry the write.

You should see Kiro write `requirements.md` first, in EARS form (`WHEN … THE SYSTEM SHALL …`). Design and tasks come after you approve each step.

If Kiro does not mention the steering file or the contracts, point it at them: "Read `.kiro/steering/api-conventions.md` and the files in `contracts/` first."

### 3. Edit one requirement live

Before you approve the requirements, add or change one. For example, add this one:

"WHEN the appointment is already checked in THE SYSTEM SHALL return 200 with `already_checked_in: true` and make no upstream call after reading the appointment."

It is stricter than the spec prompt on purpose: after reading the appointment, the route must not call eligibility and must not write. Then approve the requirements, then the design, then the tasks. Read each one before you approve it; five minutes of reading here saves the debugging later.

### 4. Hooks (optional)

The kit ships two hooks in `.kiro/hooks/`, as JSON files. Both are switched off. Turn them on from the hooks section of the Kiro panel (the exact label depends on your Kiro version), or leave them off. If the hooks section does not list them on your version of Kiro, skip this step; nothing later depends on it.

- **Keep checks fresh.** On save of `frontend/api/insurance/**/*.ts`, the agent runs `npm run typecheck` and `npm run verify:checkin` and reports the result. It only reports, and it can be noisy while a task is half done: turn it off if it gets in the way.
- **Block keys.** A guard that stops a tool call whose input looks like an API key. Test it: ask Kiro to put a made-up key into a file and watch the hook stop it. (Use something obviously fake. Never paste a real key to test this.)

### 5. Run the tasks, then check

Run the first task, then the second, from `tasks.md`. When the route file exists, check your work:

```bash
npm run typecheck
npm run verify:checkin
```

The route file must land at `frontend/api/insurance/appointments/[id]/check-in.ts`. The gateway watches `frontend/api`, so a new file is live within a couple of seconds. No restart.

#### Reading `verify:checkin`

The checker starts its own stand-in and gateway on free ports, runs one case at a time, and prints one line per case. You should see something like the following. The numbers and wording will differ, but each line has a pass mark, a tier tag and expected-versus-actual, and the run ends with a count per tier:

```text
  ✔ core  1   approved                       200, already_checked_in false
  ✘ core  3   denied                         got 404 not_found, no upstream call
      hint: route not found: create frontend/api/insurance/appointments/[id]/check-in.ts
  ! edit  2b  duplicate stops after the read
      hint: ...
  ! bonus 8b  check order                    ...

  core  8/13 passed
  edit  0/1 passed
  bonus 0/2 passed
```

The marks:

- `✔` the case passes.
- `✘` the case fails. It comes with a one-line hint.
- `!` a warning for a case that is not core.

The tier tags:

| Tag | Meaning | If it fails |
|---|---|---|
| `core` | Everything the spec prompt asks for: approved, duplicate, denied, no coverage record, eligibility outage and slow, unknown appointment, bad id, no token, wrong method, a status that cannot be checked in, and a write that is never retried. | The command exits with an error. |
| `edit` | Needs the live requirement edit from step 3. | A `!` warning only. |
| `bonus` | Extra cases the spec prompt implies but does not spell out: the appointments service failing on the read, and the order of the method, token and id checks (the steering file states it). | A `!` warning only. |

Aim for no `✘`. When core is green, the last lines of the run name any `edit` or `bonus` case that still fails. If you want every case green, run `npm test`; it treats every case as required.

When a case fails, paste the failing line and its hint into the Kiro chat and ask it to fix the route. Run `npm run verify:checkin` again.

To look at one case by hand:

```bash
npm run call -- POST /api/insurance/appointments/1/check-in
npm run sim -- calls
```

The first prints the status and body. The second lists the upstream calls the gateway made, oldest first. You should see something like this for an approved check-in in the default scenario:

```text
appointments  GET    /api/appointments/1             -> 200
eligibility   GET    /api/eligibility?patient_id=101 -> 200
appointments  PATCH  /api/appointments/1             -> 200   {"status":"checked-in"}
```

Run `npm run sim -- clear` to empty the log between tries. Note that a second approved call finds the appointment already checked in, and the stand-in remembers that until you switch scenarios (`npm run sim -- use checkin-dev`) or restart it.

## Demo 2: Kiro and Postman

### Connect

The Postman server entry already lives in `.kiro/settings/mcp.json`. Authorize it in the Kiro MCP panel (a browser tab opens for the sign-in). If you prefer the Postman power, add it from Kiro Powers instead. [SETUP.md](SETUP.md) step 10 has the default route, and [docs/MCP-ROUTES.md](docs/MCP-ROUTES.md) has the others. No Postman key goes into any file.

Check the connection with: "List my Postman workspaces."

### Prompts

Paste these three into Kiro chat, one at a time, in this order. Read what Kiro proposes before you approve its tool calls. The read-only Postman tools (who am I, list workspaces, read a collection) are pre-approved in `.kiro/settings/mcp.json`. Every tool that creates or changes something still asks, so expect a run of approval prompts during the second prompt.

> Create a Postman collection named "Check-in with eligibility" from this route. Variables: `baseUrl` = `http://localhost:4400`, `apiKey` = `demo-key` (local dev key). Bearer auth with `{{apiKey}}`. Add one folder per case: approved, denied, duplicate, slow eligibility, eligibility outage, bad id, no token, wrong method.

> Add a test to every request. Assert the status and the `error.code` or `already_checked_in` value shown in the table below. Keep failing-dependency cases in their own folders.

> Run the collection against the simulation for each case and show which upstream calls were made.

The second prompt says "the table below". Give Kiro the table in the next section so it knows what to assert. Paste it into the chat, or tell it to read this file.

For the third prompt, Kiro follows `.kiro/steering/local-dev.md`. It starts one scenario at a time, runs the matching folder, reads the call log and stops. The folder-to-scenario map lives in `postman/run-matrix.json`.

### Cases, simulations, and expected results

Checked against this kit's stand-ins on 2026-12-09.

| Case | Simulation | Result | Upstream calls |
|---|---|---|---|
| Approved | `checkin-dev` | `200`, `appointment.status` is `checked-in`, `already_checked_in: false` | GET appointment, GET eligibility, PATCH appointment |
| Duplicate | `checkin-duplicate` | `200`, `already_checked_in: true` (and `appointment.status` is `checked-in`) | GET appointment only |
| Coverage denied | `checkin-denied` | `422 coverage_inactive` | GET appointment, GET eligibility. **No PATCH** |
| Eligibility outage (503) | `checkin-outage` | `502 upstream_error` | GET appointment. **No PATCH** |
| Eligibility slow (6.5 s) | `checkin-slow` | `502 upstream_timeout` after about 5 s | GET appointment. **No PATCH** |
| No token | any | `401 unauthorized` | none |
| Bad id (`abc`) | any | `400 bad_id` | none |
| Wrong method (GET) | any | `405 method_not_allowed` | none |

Three notes on the call column:

- In the outage and slow cases, the eligibility call never completes normally, so what you see in the log depends on the engine. The stub logs the failed eligibility call (marked as injected). A Postman simulation does not log failures it injects. In both engines, the two things to check are the GET for the appointment and the absence of a PATCH.
- The call column is something you read in the printed call log. The run does not fail a folder because of it: whether a case made no write is enforced by `npm test` and `npm run verify:checkin`, not by the Postman run.
- "Any" means any scenario works, because the gateway rejects these requests before it calls an upstream. The call log stays empty.

Not in the table: unknown appointment (`404`), `no_coverage` and `409 illegal_transition`. The stub has scenarios for them (`npm run sim -- list` shows all of them). The `verify:checkin` checker runs them as `core` cases, because the spec prompt asks for them.

### Run commands

Each scenario needs its own stand-in setup. Start one, run, read the calls, go back to the default.

With the default engine (the Node stub), you can switch scenarios without restarting:

```bash
npm run sim -- use checkin-denied
npm run call -- POST /api/insurance/appointments/1/check-in
npm run sim -- calls
```

You should see `422` with `coverage_inactive`, and a call log with the appointment GET and the eligibility GET, and no PATCH.

With the Postman simulation engine (needs the Postman CLI, see [SETUP.md](SETUP.md) step 11), stop the stand-in, start the simulation file, call, read the log and stop:

```bash
npm run sim -- stop
npm run sim -- start postman/simulations/checkin-denied.sim.yaml --engine postman
npm run call -- POST /api/insurance/appointments/1/check-in
npm run sim -- calls
npm run sim -- stop
```

Then start the default stand-in again:

```bash
npm run sim -- start
```

On macOS and Linux, `scripts/dev-sim.sh <command>` does the same as `npm run sim -- <command>`. On Windows, use `npm run sim -- …` or `node scripts/dev-sim.mjs …`.

To run the Postman collection folder by folder, each against its scenario, and print the upstream calls for each folder:

```bash
npm run postman:run -- --collection "<path or id of your collection>"
```

This needs the Postman CLI, signed in ([SETUP.md](SETUP.md) steps 11 and 12), because the collection Kiro creates lives in your Postman workspace and you run it by id. Ask Kiro for the collection id of "Check-in with eligibility". The run ends with a summary table. If you cannot sign in, ask Kiro to check each case by hand with `npm run call` and `npm run sim -- calls`; that shows the same calls but runs no assertions.

When you finish, stop everything: `npm run down`.

### CI

The kit has `.github/workflows/postman-integration-tests.yml`. It installs the dependencies, starts the kit, lints the collections and runs them. Open it and read it. The collections in the repository lint and run without signing in. If you want the run to fetch a collection by id from your workspace, add a repository secret named `POSTMAN_API_KEY`; the key never goes in a file.

To lint a collection locally:

```bash
postman collection lint "postman/collections/Healthcare gateway" -f error
```

The baseline collection "Healthcare gateway" has no assertions on purpose, so a CI gate built on it cannot fail. Adding assertions is the point of the Postman step: once your "Check-in with eligibility" collection has tests, a regression turns the gate red.
