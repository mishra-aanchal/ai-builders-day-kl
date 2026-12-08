# Postman assets

Everything here runs on your laptop. The Postman CLI (`postman`) reads these files straight from disk.

```text
postman/
  collections/
    Healthcare gateway/            three requests, no tests on purpose
    (your own collection lands here if you save it to disk)
  environments/Local.environment.yaml
  mocks/                           stand-in services for the Postman engine (see below)
  simulations/                     one .sim.yaml per scenario
  run-matrix.json                  which scenario each collection folder runs against
```

## Collections

`Healthcare gateway` uses the variables `baseUrl` (`http://localhost:4400`) and `apiKey` (`demo-key`, a local placeholder) and sends `Authorization: Bearer {{apiKey}}`. It has three requests and no tests on purpose.

During the workshop, Kiro and the Postman MCP server build a second collection, "Check-in with eligibility", in your Postman workspace. Give it one folder per case: `approved`, `denied`, `duplicate`, `slow eligibility`, `eligibility outage`, `bad id`, `no token`, `wrong method`. Those names are the keys in `run-matrix.json`.

Lint a collection before you trust it:

```bash
postman collection lint "postman/collections/Healthcare gateway" -f error
```

## Run a folder against one scenario

Each folder is meant to run against one scenario, and `run-matrix.json` says which. One command runs every folder of a collection, starts and stops the stand-in for each, and prints the upstream calls. Pass a path on disk, or the collection id from your Postman workspace (an id needs `postman login`):

```bash
npm run up
npm run postman:run -- --collection "<path or collection id>"
```

Useful flags: `--engine postman` (use the simulation files instead of the stub), `--bonus` (also run the bonus folders), `--folder "denied"` (one folder), `--list` (show the folder to scenario map and stop; add `--collection` to list the folders of a real collection). The upstream calls it prints are for you to read. Whether a case made no write is enforced by `npm test`, not by this run.

By hand, for one folder of a collection saved on disk:

```bash
npm run sim -- start postman/simulations/checkin-denied.sim.yaml --engine postman
postman collection run "<path to your collection>" -i "denied"
npm run sim -- calls
npm run sim -- stop
```

The folder flag of `postman collection run` is `-i`. It takes a folder name, or a path such as `bonus/no coverage`.

The Postman CLI can also start the simulation itself for the length of one run:

```bash
postman collection run "<path to your collection>" -i "denied" \
  --simulation postman/simulations/checkin-denied.sim.yaml --port 4300
```

## Do I need to sign in?

| Command | Signed out |
|---|---|
| `postman collection lint <path>` | works |
| `postman collection run <path>` and `-i <folder>` | works |
| `postman simulation run <file>` | works (use `--no-history`) |
| `postman collection run <path> --simulation <file> --port 4300` | works |
| `postman mock run <folder>` | works |
| `postman collection run <collection id>` (a collection that lives in Postman) | needs `postman login` |

The stub stand-in (`npm run up`) never needs an account.

## Mocks and simulations

A simulation serves several mocks on one port. The first path segment picks the mock, so the gateway calls `http://localhost:4300/appointments/...` and `http://localhost:4300/eligibility/...`. Every simulation has exactly two members, with the route keys `appointments` and `eligibility`.

A mock is a folder with a `config.yaml` and one `default.js`. The handler cannot `require` other files, so the scenario data differs per folder, and only the `CONFIG` block at the top of each file changes.

| Mock folder | What differs |
|---|---|
| `appointments` | appointment 1 starts as `scheduled` |
| `appointments-checked-in` | starts as `checked-in` |
| `appointments-cancelled` | starts as `cancelled` |
| `appointments-active` | starts as `active` |
| `appointments-write-fails` | reads work, every `PATCH` answers 503 |
| `eligibility` | patient 101 has an active plan |
| `eligibility-inactive` | patient 101's plan ended in the past |
| `eligibility-none` | patient 101 has no record |

Failures and delay are not in the mocks. They are conditions on a member in the `.sim.yaml`:

| Simulation | Appointments | Eligibility |
|---|---|---|
| `checkin-dev` | `appointments` | `eligibility` |
| `checkin-duplicate` | `appointments-checked-in` | `eligibility` |
| `checkin-denied` | `appointments` | `eligibility-inactive` |
| `checkin-outage` | `appointments` | `eligibility`, condition `error` 503 |
| `checkin-slow` | `appointments` | `eligibility`, condition `latency` 6500 ms |
| `checkin-no-coverage` (bonus) | `appointments` | `eligibility-none` |
| `checkin-illegal-transition` (bonus) | `appointments-cancelled` | `eligibility` |
| `checkin-active` (bonus) | `appointments-active` | `eligibility` |
| `checkin-appointments-outage` (bonus) | `appointments`, condition `error` 503 | `eligibility` |
| `checkin-write-fails` (bonus) | `appointments-write-fails` | `eligibility` |

In this table, "bonus" means the collection's `bonus` group of folders. `npm run verify:checkin` counts most of these scenarios as `core` cases, because the spec prompt asks for them.

Things to know:

- Appointment state lives in the simulation process, so a `PATCH` is visible to the next `GET`. Stop and start the simulation to reset it. Without a restart, `POST /appointments/__reset` puts appointment 1 back to its starting status.
- A route a mock does not model answers `501 not_implemented`, never `404`, so a wiring mistake does not look like "not found".
- An injected failure never reaches the mock and the simulation does not log it. With the Postman engine, `calls` shows no line for the failing or slow eligibility call. Judge those cases by what the gateway returned.
- The 503 body for an injected failure is written by the Postman CLI, not by the mock. The gateway only reads the status.
- In `checkin-appointments-outage` the 503 covers every appointments route, not only the read. The check-in route reads first, so the outcome is the same.
