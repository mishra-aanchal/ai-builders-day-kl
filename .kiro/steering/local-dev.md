---
inclusion: always
---

# Local development

Everything runs on this laptop. Nothing is hosted and nothing needs a cloud account to run the gateway and its upstream stand-in.

## Ports and environment

| What | Port | Variable |
|---|---|---|
| Gateway (the code you edit) | 4400 | `GATEWAY_PORT` |
| Upstream stand-in (appointments and eligibility) | 4300 | `SIM_PORT` |

- Settings come from `.env`. When there is no `.env`, the defaults in `.env.example` apply.
- The gateway key is `demo-key` (`GATEWAY_API_KEY`). It is a local placeholder.
- The stand-in serves both upstreams on one port, split by the first path segment: `http://localhost:4300/appointments` and `http://localhost:4300/eligibility`. These are the values of `APPOINTMENTS_API_URL` and `ELIGIBILITY_API_URL`.
- Changing a port means editing `.env` (ports and both upstream URLs together). A variable typed before one command applies to that command only. `npm run verify:checkin` ignores `.env` ports and picks free ports of its own.
- Only one thing can hold port 4300. Stop the stand-in before starting another one.

## Start, call, stop

```bash
npm run up                       # stand-in (scenario checkin-dev) and gateway, in the background
npm run up -- checkin-denied     # same, with another scenario
npm run call -- GET /api/health  # expect 200 {"status":"ok"}
npm run down                     # stop both
```

- `npm run call -- METHOD PATH [jsonBody]` sends a request to the gateway with `Authorization: Bearer demo-key` and prints the status and body. Add `--no-auth` to leave the header out. It works on Windows, so use it instead of `curl`.
- `npm run doctor` runs a preflight check. Run it first when something does not start.
- Foreground alternatives, one terminal each: `npm run stub` and `npm run gateway`.
- Run `npm run down` when you are done. Never leave the stand-in or the gateway running.

## Scenarios

A scenario is a preset answer for the upstream stand-in. Appointment `1` belongs to patient `101`. On the stub engine, unknown ids answer 404 in every scenario. (The Postman simulation `checkin-appointments-outage` fails every appointments call with 503, unknown ids included.)

| Scenario | Appointment 1 status | Eligibility for patient 101 |
|---|---|---|
| `checkin-dev` | scheduled | active |
| `checkin-duplicate` | checked-in | active |
| `checkin-denied` | scheduled | inactive, coverage ended in the past |
| `checkin-outage` | scheduled | the eligibility call fails with 503 |
| `checkin-slow` | scheduled | the eligibility call answers after 6.5 seconds |
| `checkin-no-coverage` | scheduled | no record at all |
| `checkin-illegal-transition` | cancelled | active |
| `checkin-active` | active | active |
| `checkin-appointments-outage` | the appointment read fails with 503 | active |
| `checkin-write-fails` | scheduled, and the write fails with 503 | active |

## Stand-in commands

Use `npm run sim -- <command>`. On macOS and Linux, `scripts/dev-sim.sh <command>` does the same. On Windows always use `npm run sim --`.

```bash
npm run sim -- list                                   # scenario names
npm run sim -- start checkin-denied                   # start the stand-in with one scenario
npm run sim -- start postman/simulations/checkin-denied.sim.yaml --engine postman   # same scenario, served from the simulation file (without --engine postman it still runs the stub)
npm run sim -- use checkin-duplicate                  # switch scenario without a restart (stub engine only)
npm run sim -- calls                                  # the upstream calls the gateway made, oldest first
npm run sim -- calls --json                           # the same, as JSON
npm run sim -- clear                                  # empty the call log only
npm run sim -- reset                                  # appointment back to its starting data, and empty the call log (stub engine)
npm run sim -- status                                 # what is running
npm run sim -- logs                                   # stand-in output
npm run sim -- stop                                   # stop it and free port 4300
```

- The default engine is the Node stub. `--engine postman` (or `SIM_ENGINE=postman`) runs the Postman simulation file instead and needs the Postman CLI.
- `use <scenario>` and `reset` put the appointment back to the scenario's starting status and empty the call log. `clear` only empties the log and leaves the appointment as it is.
- `start` on a stand-in that is already running changes nothing. It tells you what is running. To change scenario, use `use <scenario>` or `stop` first.
- The gateway has to be running too. `npm run gw -- start` starts just the gateway, and `npm run gw -- stop` stops it.

### Reading `calls`

```text
appointments  GET    /api/appointments/1             -> 200
eligibility   GET    /api/eligibility?patient_id=101 -> 200
appointments  PATCH  /api/appointments/1             -> 200   {"status":"checked-in"}
```

One line per upstream call, oldest first: which upstream, the method, the path with its query, the status the upstream answered, and the request body when there is one. A write shows up as a `PATCH` line. No `PATCH` line means the appointment was not changed.

The stub also logs failures it injects (the 503 and the slow answer) and marks them `injected: true` in `--json`. The Postman engine does not log injected failures. So for the outage and slow cases, check only that the appointment read is present and that there is no `PATCH` line. Do not expect an exact list.

## Run one collection folder against one scenario

Each case needs its own scenario. A scenario holds state, and every case expects the appointment to start fresh, so start the scenario, run one folder, read the calls and stop. Never run two cases against the same running scenario.

| Folder | Scenario |
|---|---|
| `approved` | `checkin-dev` |
| `duplicate` | `checkin-duplicate` |
| `denied` | `checkin-denied` |
| `eligibility outage` | `checkin-outage` |
| `slow eligibility` | `checkin-slow` |
| `bad id`, `no token`, `wrong method` | `checkin-dev` (these make no upstream call) |

The same map is in `postman/run-matrix.json`. A folder that is not in it runs against `checkin-dev`.

### One case, step by step

```bash
npm run up -- checkin-denied                                          # 1. scenario plus gateway
postman collection run "<collection id or path>" -i "denied" \
  --env-var baseUrl=http://localhost:4400                             # 2. run one folder
npm run sim -- calls                                                  # 3. read the upstream calls
npm run down                                                          # 4. stop everything
```

- Select the folder with `-i "<folder name>"`. The Postman CLI has no `--folder` flag. `-i` takes a request or folder id, name or path, and you can repeat it. Use a path such as `-i "denied/<request name>"` when a request has the same name as a folder.
- `--env-var key=value` overrides a collection variable for the run. Repeat it for more. The collection already sets `baseUrl` to `http://localhost:4400`, so you only need it when your ports differ.
- A collection that the agent created through the Postman MCP server is a cloud collection. It exists in the user's Postman workspace, not on disk, and the way to run it is by its id. Do not hand-write collection files into `postman/collections/` to get a local copy. Ask for the collection id (the create step returns it) and run it by id.
- A collection id (a cloud collection) needs a signed-in CLI. Check with `postman whoami`. If it says there is no account, ask the user to run `postman login` themselves. Do not ask for an API key in chat. While the CLI is signed out, a cloud collection cannot run, so use the by-hand fallback below.
- A local collection path (a folder under `postman/collections/`) runs without signing in.
- After a failed run, still run steps 3 and 4.

### Every case in one command

```bash
npm run postman:run -- --collection "<collection id or path>"
```

This walks the folders one by one. For each folder it starts that folder's scenario, runs the folder, prints the upstream calls and stops the scenario. It ends with a summary table. This is the command for "run the collection against the simulation for each case and show which upstream calls were made".

- `--folder "<name>"` runs only that folder. This is the script's own flag, and you can repeat it. It is not a Postman CLI flag.
- `--list --collection "<path or id>"` shows the collection's folders and their scenarios without running anything. `--list` alone prints the folder-to-scenario map from `postman/run-matrix.json`.
- `--bonus` also runs the folders in the `bonus` group, if the collection has one.
- `--matrix <file>` uses another folder-to-scenario map. `--engine postman` serves the Postman simulation files instead of the stub.
- It starts the gateway for you when it is not running, and stops what it started. It prints instructions when the Postman CLI is missing or signed out.

### Postman simulation inside the run

`postman collection run` can also start a simulation for the length of the run:

```bash
npm run gw -- start                                                   # gateway only, on 4400
postman collection run "<collection id or path>" -i "denied" \
  --simulation postman/simulations/checkin-denied.sim.yaml --port 4300
npm run gw -- stop
```

`--simulation` takes a `.sim.yaml` path (or a cloud simulation id), and `--port` is only valid together with it. The CLI starts the mocks, runs the folder and stops them. Make sure nothing else holds port 4300, which means `npm run up` must not be running. This form prints only a summary of the mock answers, not the upstream call list, so use the step-by-step recipe above when you need `calls`.

### When the Postman CLI is not available

Do the same by hand with the gateway. For each case, `npm run up -- <scenario>`, then:

```bash
npm run call -- POST /api/insurance/appointments/1/check-in
npm run sim -- calls
npm run down
```

Add `--no-auth` to test a missing token, change the path for a bad id, and change `POST` to `GET` for a wrong method. This gives the same results and calls, without the assertions.

### Show the result

Report one row per case: the case, the scenario, the HTTP status and `error.code` (or `already_checked_in`), and the upstream calls from `calls`. State plainly which cases made no `PATCH`. The slow case takes about 5 seconds, because the gateway cuts the call off at its timeout. That is expected and not a hang.
