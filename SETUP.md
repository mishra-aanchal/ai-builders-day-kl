# Setup: do this before the workshop

Plan for about 20 minutes. You need a laptop (macOS, Linux or Windows), an internet connection for `npm install`, and a free Postman account. Every step has a command to copy, what you should see, and what to do if it looks different.

Commands are shown for macOS and Linux. Windows users: the same `npm run …` commands work in PowerShell. Anything that differs is called out in the step, and there is a short [Windows section](#windows-notes) at the end.

What needs what, at a glance:

| You want to | You need |
|---|---|
| Run the gateway and the stand-in, call routes, run `verify:*` | Node and `npm install`. No account. |
| Build the route with Kiro | Kiro, signed in |
| Let Kiro create the Postman collection | A Postman account and the Postman MCP server authorized in Kiro |
| Run the collection Kiro creates from the terminal (the third Postman prompt) | The Postman CLI, signed in (steps 11 and 12 below). Skip them only if you will run the cases by hand, without assertions |
| Use the Postman simulation engine instead of the default stub | The Postman CLI (step 11), optional |

## 1. Check Node

You need Node 20.11 or newer.

```bash
node --version
```

You should see something like `v22.11.0`. Anything from `v20.11.0` up is fine.

If it is older or the command is not found: install the current LTS from nodejs.org, then open a new terminal. If you use nvm, run `nvm use` inside the kit folder (the `.nvmrc` file names the version). On Windows with nvm-windows, run `nvm install lts` then `nvm use lts`.

## 2. Install Kiro and sign in

Download Kiro from kiro.dev, run the installer, and sign in on first launch (Google, GitHub, AWS Builder ID or your organization's sign-in all work). On Windows, the User Installer is the one most people need; it does not ask for admin rights.

```bash
kiro --version
```

You should see something like a version number on the first line (for example `1.6.42`), then a commit hash and your CPU type.

If the command is not found, open a new terminal; the installers add `kiro` to your PATH, but terminals that were already open do not see it. If it still fails, skip it. You can open the kit from inside Kiro (File, then Open Folder) and `npm run doctor` will only warn about it.

## 3. Open the kit in Kiro

Open the kit folder itself, not its parent. The `.kiro` folder has to sit at the root of the workspace or Kiro will not find the steering files.

```bash
cd workshop-attendee
kiro .
```

You should see the Explorer list `frontend`, `server`, `stub`, `scripts`, `postman` and the rest. Expand `.kiro/steering` and you should find `api-conventions.md` and `local-dev.md`.

If Explorer shows a single folder with the kit inside it, you opened the parent. Close the window and open the inner folder.

## 4. Install the dependencies

Run this in the kit folder, in any terminal (Kiro's built-in terminal is fine).

```bash
npm install
```

You should see something like `added NN packages` and no red `npm ERR!` lines. A `node_modules` folder appears. The only packages are `tsx`, `typescript` and `@types/node`, all dev tools.

If it fails: check step 1 first. Behind a proxy, set `npm config set proxy` and `npm config set https-proxy` to your proxy address, or switch to a different network and try again. After a half-finished install, delete the `node_modules` folder and run `npm install` again.

## 5. Run the doctor

```bash
npm run doctor
```

You should see something like this. Version numbers and the `!` lines will differ on your machine; what matters is the first character of each line:

```text
✔ Node v22.11.0 (needs 20.11 or newer)
✔ Dependencies installed (tsx 4.23.15)
✔ Port 4300 (stand-in) is free
✔ Port 4400 (gateway) is free
✔ Settings look sane (from .env.example, the defaults)
✔ Smoke test: stand-in and gateway started, GET /api/health and a coverage read both answered 200
! Kiro command not found on PATH (optional)
! Postman CLI is not installed (needed to run Kiro's collection from the terminal)
✔ Postman MCP server is reachable (it answered 401, which is right: you sign in from Kiro)

You are ready (2 optional items marked ! above can wait). Next step: npm run up
```

`✔` is good. `!` is a warning and never blocks you. `✘` blocks you, and the last line tells you what to do next. Fix every `✘` before you go on.

If a port is busy: another program (or an older run of this kit) holds 4300 or 4400. Run `npm run down`, then `npm run doctor` again. If something else owns the port, see [TROUBLESHOOTING.md](TROUBLESHOOTING.md).

## 6. Start the stand-in and the gateway

```bash
npm run up
```

You should see the command return to your prompt after a few seconds, once both servers are healthy. They keep running in the background.

If it hangs or fails: run `npm run doctor` and read the first `✘`. Then `npm run gw -- logs` and `npm run sim -- logs` show what each server printed.

## 7. Make your first call

```bash
npm run call -- GET /api/health
```

You should see `HTTP 200 OK` and a body with `"status": "ok"`. This route needs no key.

If you get a connection error, the gateway is not up. Run `npm run gw -- status`, then `npm run up` again.

Now try the two routes that already exist. Both need the key, and `npm run call` adds the local dev key (`demo-key`) for you.

```bash
npm run call -- GET /api/insurance/coverage/101
npm run call -- GET /api/insurance/appointments/1
```

You should see `200` for both. The first returns patient 101's coverage, and its status is `active` in the default scenario. The second returns appointment 1.

Then try the route you will build:

```bash
npm run call -- POST /api/insurance/appointments/1/check-in
```

You should see `404` with the error code `not_found`. That is correct. The route does not exist yet. Kiro builds it in the workshop.

To see the auth failure, leave the key off:

```bash
npm run call -- GET /api/insurance/coverage/101 --no-auth
```

You should see `401` with the error code `unauthorized`.

## 8. Run the baseline check

```bash
npm run verify:baseline
```

You should see one line per check, each starting with `✔`: health, coverage, appointment read, auth, bad id, unknown route, wrong method. This checker starts its own stand-in and gateway on free ports, so it works whether or not `npm run up` is running.

If a line starts with `✘`: run `npm run doctor`, then see [TROUBLESHOOTING.md](TROUBLESHOOTING.md). If the baseline is red, nothing you build later will be trustworthy.

Do not run `npm run verify:checkin` yet and be alarmed by it. It will fail until you build the route. That is how you will know when you are done.

## 9. Create a Postman account

Go to postman.com, sign up (free) and sign in once in your browser. Note which workspace is your default; the collection Kiro creates will land there.

You should see the Postman home page with your name in the corner.

If sign-up asks for a team name, any name works.

## 10. Authorize the Postman MCP server in Kiro

The kit ships `.kiro/settings/mcp.json`. It points at the remote Postman server `https://mcp.postman.com/minimal`. You sign in through your browser (OAuth). No Postman key goes into any file. Route A below is the default.

### Route A: the MCP panel (default)

1. Open the kit folder in Kiro (step 3).
2. Open the Kiro panel and find the list of MCP servers. The Postman server is already in it because the workspace config declares it. The label for this panel varies a little between Kiro versions.
3. If the server shows as disconnected or asks you to sign in, start the connection from there. Kiro opens your browser on a Postman sign-in page.
4. Sign in to Postman and approve access. Your browser sends you back to Kiro.

You should see the Postman server listed as connected, with a set of Postman tools under it (collections, workspaces and so on).

To prove it works, type this in Kiro chat:

```text
List my Postman workspaces.
```

Kiro asks you to approve a tool call. Approve it. You should see your workspace names.

If it differs: the browser did not open, you are signed in to a different Postman account, or the page hangs. Toggle the server off and on in the panel, reload the Kiro window and try again. More fixes are in [TROUBLESHOOTING.md](TROUBLESHOOTING.md) under "MCP sign-in is stuck".

Other routes (Kiro Powers, or an API key kept in an environment variable) are in [docs/MCP-ROUTES.md](docs/MCP-ROUTES.md). Try them only if Route A does not work for you.

## 11. Install the Postman CLI

The third Postman prompt asks Kiro to run the collection it created. That collection lives in your Postman workspace, and the CLI can only fetch it when it is signed in. So install the CLI here and sign in in step 12. If you skip both, the rest of the workshop still works: you check each case by hand with `npm run call` (see the end of step 12), but nothing runs the assertions Kiro adds. The CLI is also what the Postman simulation engine uses.

Use whichever of these three fits your machine. The npm one works everywhere you already have Node:

```bash
npm install -g postman-cli
```

macOS, Linux or WSL, with Postman's own installer:

```bash
curl -o- "https://dl-cli.pstmn.io/install/unix.sh" | sh
```

Windows PowerShell, with Postman's own installer:

```powershell
powershell -NoP -c "irm https://dl-cli.pstmn.io/install/win64.ps1 | iex"
```

Open a new terminal, then:

```bash
postman --version
```

You should see a version number such as `1.97.2`. If the command is not found, open a new terminal; on Windows, check that the install folder is on your PATH.

## 12. Sign in to the Postman CLI

```bash
postman login
```

Follow the prompt it gives you. If you have an EU account, run `postman login --region eu` instead. If it asks for an API key and you have put one in `POSTMAN_API_KEY` (see [docs/MCP-ROUTES.md](docs/MCP-ROUTES.md), Route C), you can pass it without typing it:

```bash
postman login --with-api-key "$POSTMAN_API_KEY"
```

On PowerShell the same line is `postman login --with-api-key $env:POSTMAN_API_KEY`.

Check it:

```bash
npm run doctor
```

You should see the postman line now start with `✔` instead of `!`.

Which parts need the CLI and a sign-in:

| Part of the workshop | Postman CLI | Signed in |
|---|---|---|
| Gateway, stand-in, `npm run call`, `npm run verify:*` | no | no |
| Kiro spec and the route | no | no |
| Kiro creates the collection and tests through Postman MCP | no | MCP authorized in Kiro (step 10) |
| `npm run postman:run` (runs the collection folder by folder against its scenario and prints the upstream calls) | yes | yes, for the collection Kiro creates, because it lives in your Postman workspace and you run it by id. A collection folder on disk runs signed out (checked with CLI 1.97.2) |
| The Postman simulation engine (`--engine postman`, the `.sim.yaml` files) | yes | no. `postman simulation run` and `--engine postman` worked signed out with CLI 1.97.2 |
| `postman collection lint "postman/collections/Healthcare gateway" -f error` | yes | no. Linting works signed out with CLI 1.97.2 |

Without the CLI or the sign-in, you can still check each scenario by hand, with the stub. This checks status codes and the upstream calls by eye; it runs no assertions:

```bash
npm run sim -- use checkin-denied
npm run call -- POST /api/insurance/appointments/1/check-in
npm run sim -- calls
```

That is the same check the third Postman prompt automates.

## 13. Stop everything

```bash
npm run down
```

You should see two lines starting with `✔`, saying both ports are free. After that, `npm run doctor` lists ports 4300 and 4400 as free. Start again on the day with `npm run up`.

You are done. Next, read [PROMPTS.md](PROMPTS.md) once so the flow is familiar.

## Windows notes

- Use PowerShell or the terminal inside Kiro. `npm run up`, `down`, `call`, `doctor`, `sim` and `gw` are Node scripts and behave the same on every OS.
- The `.sh` scripts in `scripts/` are one-line shims for macOS and Linux. On Windows, ignore them: write `npm run sim -- calls` (or `node scripts/dev-sim.mjs calls`) wherever a doc shows `scripts/dev-sim.sh calls`.
- Use `npm run call -- …` instead of `curl`. It works the same on every shell and adds the key for you.
- Environment variables: `$env:NAME = "value"` in PowerShell, `set NAME=value` in cmd, and `export NAME=value` everywhere else.
- If PowerShell says that running scripts is disabled on this system, call the cmd shim instead: `npm.cmd run doctor`. [TROUBLESHOOTING.md](TROUBLESHOOTING.md) has the longer fix.
- In Git Bash, a path argument like `/api/health` can be rewritten into a Windows path before it reaches the script. Use PowerShell, or put `MSYS_NO_PATHCONV=1` in front of the command.
- Folder names with square brackets (`[id]`) need quotes in most shells. In PowerShell use `-LiteralPath`.
