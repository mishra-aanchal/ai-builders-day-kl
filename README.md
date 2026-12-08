# Healthcare check-in workshop: starter kit

You will build one feature live, with Kiro and Postman, on your own laptop: an eligibility-gated check-in. `POST /api/insurance/appointments/{id}/check-in` checks a patient in only when their insurance coverage is active, and it fails safely when the services behind it are slow or down.

The kit gives you a small API gateway, two stand-in upstream services (appointments and eligibility), a set of steering files for Kiro, and a checker that tells you which behaviors work. Everything runs on `localhost`. There is nothing to host and no account is needed to run the code.

## Quick start

Do the full checklist in [SETUP.md](SETUP.md) before the workshop. If you only have a minute, these six lines get you to a working gateway:

```bash
cd workshop-attendee
npm install
npm run doctor
npm run up
npm run call -- GET /api/health
kiro .
```

The folder name in the first line is whatever you unpacked the kit into. If `kiro .` says the command is not found, open the folder from Kiro with File, then Open Folder.

You should see something like: `npm run doctor` prints a tick (✔) per line and a next step, and the health call answers `200` with `{"status":"ok"}`. Stop everything with `npm run down` when you are done.

## What is in the box

```text
.env.example                  default ports and the local dev key (demo-key); copy to .env only if you must change something
.kiro/steering/               api-conventions.md and local-dev.md: the rules Kiro follows in this project
.kiro/settings/mcp.json       the Postman MCP server entry (OAuth in the browser, no key in the file)
.kiro/hooks/                  two optional hooks, disabled by default
contracts/                    OpenAPI files for the two upstream services (appointments, eligibility)
frontend/api/                 the gateway routes
  _lib/                       shared helpers: errors, auth, http, upstream calls
  health.ts                   GET /api/health
  insurance/coverage/         GET /api/insurance/coverage/{patient_id}
  insurance/appointments/     GET /api/insurance/appointments/{id}
server/dev-server.ts          the local gateway server (port 4400)
stub/                         the default stand-in for the upstream services (port 4300)
postman/                      collections, mocks, simulations, environments, run-matrix.json
scripts/                      npm run helpers: up, down, call, sim, gw, doctor, postman-run
tests/                        the checkers behind npm run verify:baseline and verify:checkin
.github/workflows/            a lint-and-test workflow for the Postman collections
```

The route you build in the workshop does not exist yet. It goes here:

```text
frontend/api/insurance/appointments/[id]/check-in.ts
```

Until it exists, `POST /api/insurance/appointments/1/check-in` answers `404 not_found`. That is the right answer for now.

## The order of the session

1. **Steering.** Read `.kiro/steering/api-conventions.md`, especially the Secrets section.
2. **Spec prompt.** Paste the spec prompt into a new Kiro spec. Kiro writes requirements, design and tasks.
3. **Edit one requirement live.** Then approve the requirements, the design and the tasks.
4. **Hooks (optional).** Turn on "keep checks fresh" and "block keys".
5. **Run the tasks.** Let Kiro build the route, then run `npm run verify:checkin`.
6. **Connect Postman.** Authorize the Postman MCP server in Kiro.
7. **Three Postman prompts.** Create the collection, add tests, run it against each scenario.
8. **CI.** Look at the workflow and lint the collection.

Every prompt, in the order you paste them, is in [PROMPTS.md](PROMPTS.md).

## Commands you will use

| Command | What it does |
|---|---|
| `npm run up` | Starts the stand-in (scenario `checkin-dev`) and the gateway in the background |
| `npm run down` | Stops both |
| `npm run call -- METHOD PATH` | Calls the gateway with the local dev key added (`--no-auth` leaves it off) |
| `npm run sim -- list` | Lists the scenarios |
| `npm run sim -- use <scenario>` | Switches the stand-in to another scenario |
| `npm run sim -- calls` | Shows which upstream calls the gateway made |
| `npm run typecheck` | TypeScript check |
| `npm run verify:baseline` | Checks the parts that already work |
| `npm run verify:checkin` | Checks your check-in route, case by case |
| `npm run doctor` | Preflight checklist |

## Other docs

- [SETUP.md](SETUP.md): the pre-workshop checklist, step by step.
- [PROMPTS.md](PROMPTS.md): the workshop flow and every prompt.
- [TROUBLESHOOTING.md](TROUBLESHOOTING.md): when something does not behave.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md): how the pieces fit.
