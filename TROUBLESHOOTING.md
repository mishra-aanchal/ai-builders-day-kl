# Troubleshooting

Start with the two commands that answer most questions:

```bash
npm run doctor
npm run gw -- logs
```

`doctor` prints a tick, cross or bang per check and ends with a next step. `gw -- logs` shows what the gateway printed, including one line per request and the stack trace behind any `500`. The stand-in has the same: `npm run sim -- logs`.

Find your symptom below.

## A port is already in use (4300 or 4400)

Symptoms: `npm run up` or `npm run doctor` says port 4300 or 4400 is busy.

Most of the time it is an older run of this kit:

```bash
npm run down
npm run doctor
```

If the port is still busy, something else owns it. Find it:

```bash
lsof -i :4400
```

On Windows PowerShell:

```powershell
netstat -ano | findstr :4400
```

Close that program (on Windows, `taskkill /PID <pid> /F` with the number from the last column). Do the same for 4300.

If you cannot free a port, change it in a `.env` file. A variable typed in front of one command only lasts for that command, and the other commands (`npm run call`, `npm run down`, Kiro's steering) would still look at 4300 and 4400. Create `.env` in the kit folder (copy `.env.example`) and change the ports and the two upstream URLs together, so they stay in step:

```bash
GATEWAY_API_KEY=demo-key
GATEWAY_PORT=4401
SIM_PORT=4301
APPOINTMENTS_API_URL=http://localhost:4301/appointments
ELIGIBILITY_API_URL=http://localhost:4301/eligibility
```

Then `npm run down` and `npm run up`. Every script reads `.env`, including `npm run stub`. `npm run verify:*` ignores it and picks free ports of its own. If you change the gateway port, the Postman collection variable `baseUrl` must change to match, and so must any prompt that says `4400`. Keep `demo-key` as the key.

## `tsx: command not found` or `Cannot find module`

You have not installed the dependencies, or the install broke halfway.

```bash
npm install
```

You should see `added NN packages`. Run the scripts through `npm run …`, not by typing `tsx` yourself; npm puts the local `tsx` on the path for you. If it still fails, delete the `node_modules` folder and run `npm install` again, then check `node --version` (20.11 or newer).

## Could not reach the gateway (ECONNREFUSED)

Symptoms: `npm run call` says `Could not reach the gateway` or `ECONNREFUSED`. This is common after your laptop slept or a terminal was closed.

```bash
npm run gw -- status
```

If it says stopped, start everything again. This reuses a stand-in that is already running:

```bash
npm run up
```

If the gateway keeps stopping, read why: `npm run gw -- logs`. A route file with a syntax error answers `500 handler_load_error` instead of stopping it, so a crash here is rarer and the log will say what happened.

It can also happen for about a second right after you save a route file, while the gateway restarts to pick it up. `npm run call` waits a second and tries once more by itself. If you used another client, try again.

## The stand-in is not answering

Symptoms: calls through the gateway return `502` with `upstream_error` for every request, or `npm run up` waits and gives up.

```bash
npm run sim -- status
npm run sim -- logs
```

If it is not running, start it. If it is running but wedged, restart it:

```bash
npm run sim -- stop
npm run sim -- start
```

You should see the stand-in come up on port 4300 with scenario `checkin-dev`. To ask it directly (the stub has a health endpoint):

```bash
curl -sS http://localhost:4300/__health
```

On PowerShell: `Invoke-RestMethod http://localhost:4300/__health`.

Other causes:

- **A scenario you forgot about.** A previous run left it on `checkin-slow` or `checkin-outage`. `npm run sim -- use checkin-dev` puts it back, and resets its state.
- **`localhost` resolves to the wrong address family.** If you see `ECONNREFUSED` in the logs, set both upstream URLs in `.env` to use `127.0.0.1` instead of `localhost`.
- **A Postman simulation is on the port.** `npm run sim -- stop` frees it. If the simulation was started in another terminal, close that terminal.

## 401 `unauthorized`

The gateway wants `Authorization: Bearer demo-key` on every route except `/api/health`.

- With `npm run call`, the key is added for you. A `401` there means you passed `--no-auth`, or you changed `GATEWAY_API_KEY` in `.env` and the gateway has not picked it up. Run `npm run down`, then `npm run up`.
- With curl, add the header yourself: `-H "Authorization: Bearer demo-key"`.
- In the Postman collection, check that the collection variable `apiKey` is `demo-key` and that the auth type is Bearer with `{{apiKey}}`.
- A `500` with code `misconfigured` means the gateway has no key set at all. Check that `.env.example` is still in the folder, or create `.env` with `GATEWAY_API_KEY=demo-key`.

## 404 on the new check-in route

Before Kiro builds the route, a `404 not_found` is correct. After Kiro builds it, a `404` means the gateway cannot find the file. Check the exact path, character by character:

```text
frontend/api/insurance/appointments/[id]/check-in.ts
```

Common mistakes:

- The folder is named `id` or `{id}` instead of `[id]`. The square brackets are part of the name.
- The file landed in `frontend/api/insurance/appointments/check-in.ts` (no `[id]` folder), or in a `src/` or `pages/` folder.
- The file name is `checkin.ts` or `check_in.ts`. The URL uses a hyphen and the file must too.
- The file name starts with an underscore. Names starting with `_` are private and never served.
- The route is in the right place but the gateway is a second copy you forgot. Run `npm run gw -- status`; there must be one gateway, and it must be the one in this folder.

The gateway picks up new files within a couple of seconds. If you do not trust that, run `npm run gw -- restart`.

A `405 method_not_allowed` on the route is a good sign: the file exists and it only accepts `POST`. A `500` with code `handler_load_error` means the file exists but has a syntax or import error; the message is in the response body, and the stack is in `npm run gw -- logs`. Paste it to Kiro.

## `verify:checkin` fails in ways you do not expect

- Run `npm run verify:baseline` first. If the baseline fails, the problem is the setup, not the route.
- The checker starts its own stand-in and gateway on free ports. It does not use the ones from `npm run up`, so the scenario you set with `npm run sim -- use …` does not affect it.
- Every `✘` line has a hint. Read the hint before you read the code.
- If the checker prints `The route file could not be loaded` with a message, the route file has a syntax error or a wrong import path (count the `../` up to `frontend/api/`). Fix that first; every case fails until the file loads.
- `edit` and `bonus` failures are warnings. Only a `✘` on a `core` line makes the command exit with an error. The closing lines name the `edit` and `bonus` cases that still fail.

## The slow case timing looks wrong

The `checkin-slow` scenario answers the eligibility call after 6.5 seconds. A correct route gives up at 5 seconds and returns `502` with `upstream_timeout`. Time it:

```bash
npm run sim -- use checkin-slow
time npm run call -- POST /api/insurance/appointments/1/check-in
```

On PowerShell: `Measure-Command { npm run call -- POST /api/insurance/appointments/1/check-in }`.

You should see `502 upstream_timeout` after about 5 seconds. What other results mean:

| What you see | Likely cause |
|---|---|
| `200` after about 6.5 seconds | The route does not set a timeout, or sets one longer than the delay. The upstream call must pass `timeoutMs: 5000`. |
| `502 upstream_error` immediately | The scenario is `checkin-outage`, not `checkin-slow`. Run `npm run sim -- status`. |
| `502 upstream_timeout` after 10 seconds or more | The route set a longer timeout than 5 seconds. |
| `422 coverage_inactive` | The scenario is `checkin-denied`. |
| `200` with `already_checked_in: true` | An earlier approved run already checked appointment 1 in. Switch scenarios with `npm run sim -- use checkin-slow`; that resets the state. |

Run the slow case on its own and when the laptop is not busy; the 5 second cut-off has a little slack, but a machine under heavy load can stretch it.

## Postman MCP sign-in is stuck

Symptoms: the browser tab never opens, opens and hangs, or Kiro keeps showing the server as disconnected.

1. Check that you are on the right folder in Kiro. The server entry comes from `.kiro/settings/mcp.json` of the open workspace.
2. In the MCP panel, toggle the Postman server off, then on. That restarts the sign-in.
3. If a browser tab did open, finish it. Make sure you sign in to the Postman account you want to use, not a different one from an old session. Try a private window if the wrong account keeps showing up.
4. Reload the Kiro window, and try again.
5. If the browser sign-in is blocked on your network, or your account is in the EU region, use the API-key route in [docs/MCP-ROUTES.md](docs/MCP-ROUTES.md) (Route C). Keep the key in an environment variable. Never paste it into `mcp.json` or the chat.
6. If you also installed the Postman power, turn off one of the two so Kiro does not list duplicate tools.

You can check whether the endpoint is reachable:

```bash
curl -sS -o /dev/null -w "%{http_code}\n" https://mcp.postman.com/minimal
```

You should see `401`. That is the expected answer: the server is there and wants you to sign in. A timeout or a connection error means the network is blocking it.

## The Postman CLI says you are signed out

Symptoms: `postman collection run <collection id>` or `npm run postman:run -- --collection <id>` says to sign in, or `npm run doctor` shows a `!` for the Postman CLI. Collections saved on disk, `postman collection lint` and the simulation engine do not need a sign-in. Only a collection id from your Postman workspace does.

```bash
postman whoami
postman login
```

If you use the EU region, `postman login --region eu`. To sign in with an API key from an environment variable, without typing it, see [SETUP.md](SETUP.md) step 12 and [docs/MCP-ROUTES.md](docs/MCP-ROUTES.md).

The CLI is optional. Without it, use the default engine, which needs no account:

```bash
npm run sim -- use checkin-denied
npm run call -- POST /api/insurance/appointments/1/check-in
npm run sim -- calls
```

If the Postman simulation engine fails to start (`--engine postman`), run `npm run sim -- stop`, then `npm run sim -- start <scenario>` with no engine flag. The stub covers every scenario.

If a leftover simulation still holds port 4300 after a crash, `npm run sim -- stop` frees it, and `npm run down` stops both servers. If neither does, use the port steps at the top of this file.

## Windows shell differences

- **`.sh` scripts.** `scripts/dev-sim.sh` and the other `.sh` files are one-line shims for macOS and Linux. On Windows, run `npm run sim -- <command>` or `node scripts/dev-sim.mjs <command>`.
- **curl.** PowerShell's `curl` is an alias for `Invoke-WebRequest` with different flags. Use `npm run call -- METHOD PATH` instead; it works the same everywhere. For a raw request, use `curl.exe`, not `curl`.
- **Running scripts is disabled.** If PowerShell refuses to run `npm`, use `npm.cmd run doctor`, or allow scripts for your user once: `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.
- **Git Bash rewrites paths.** An argument like `/api/health` can become a Windows path before it reaches the script. Use PowerShell, or put `MSYS_NO_PATHCONV=1` in front of the command.
- **Quotes.** A folder name with a space, such as `postman/collections/Healthcare gateway`, needs double quotes in every shell. Use double quotes around JSON bodies in cmd, and escape the inner quotes.
- **Environment variables.** `$env:NAME = "value"` in PowerShell, `set NAME=value` in cmd, `export NAME=value` elsewhere.
- **Line endings.** If you edit scripts and see `\r` errors, save them with LF line endings.
- **Long paths.** Unpack the kit near the drive root (`C:\workshop`) if `npm install` complains about path length.

## Still stuck

Run `npm run doctor`, copy the whole output and the last 30 lines of `npm run gw -- logs`, and ask a facilitator. Those two things answer most questions.
