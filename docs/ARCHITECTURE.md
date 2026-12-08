# Architecture

Everything runs on your laptop. Two small servers and the editor:

```text
 Kiro (IDE) ──edits──▶ frontend/api/insurance/appointments/[id]/check-in.ts
      │
      │  Postman MCP (minimal, OAuth)           Postman CLI (optional, signed in)
      ▼                                                ▼
 Postman cloud workspace                       postman collection run … --simulation …
 (collection created by the agent)

 caller (curl / Postman / tests)
      │  Authorization: Bearer demo-key
      ▼
 ┌──────────────────────────────┐   APPOINTMENTS_API_URL  http://localhost:4300/appointments
 │ gateway  :4400               │ ─────────────────────────────────────────────┐
 │ server/dev-server.ts         │   ELIGIBILITY_API_URL   http://localhost:4300/eligibility
 │ file routes: frontend/api/** │ ─────────────────────────────────────────────┤
 └──────────────────────────────┘                                              ▼
                                            ┌─────────────────────────────────────────────┐
                                            │ upstream stand-in  :4300                    │
                                            │ engine A: stub/server.ts   (default)        │
                                            │ engine B: postman simulation run *.sim.yaml │
                                            │ routeKeys: /appointments  /eligibility      │
                                            └─────────────────────────────────────────────┘
```

## Walk through

A caller (`npm run call`, Postman, a test) sends a request with `Authorization: Bearer demo-key` to the **gateway** on port 4400. The gateway is a small Node server in `server/dev-server.ts`. It has no router config: the files under `frontend/api/` are the routes. `health.ts` becomes `/api/health`, and a folder named `[id]` is a path parameter, so `frontend/api/insurance/appointments/[id]/check-in.ts` serves `/api/insurance/appointments/{id}/check-in`. That is the file Kiro writes in the workshop. The gateway watches the folder, so a new file is live in a couple of seconds.

Each route follows the same pattern from `frontend/api/_lib/`: check the method, check the key, validate the id, do the work, and send either a result or the error envelope (`{ "error": { "code": "…", "message": "…" } }`). The work is calls to two upstream services through one helper, `callUpstream`, which takes its base URLs from `APPOINTMENTS_API_URL` and `ELIGIBILITY_API_URL` and requires an explicit timeout on every call.

The two upstream services are **stand-ins** on port 4300, answering under `/appointments` and `/eligibility`. There are two interchangeable engines behind that port. Engine A is the Node stub in `stub/server.ts`: the default, no account needed, it knows every scenario (`checkin-dev`, `checkin-denied`, `checkin-slow`, and others) and keeps a log of every call. Engine B runs the Postman simulation files in `postman/simulations/` with the Postman CLI, so you see the same scenarios as Postman simulations. Both answer exactly as the OpenAPI files in `contracts/` describe, and both serve the same call log through `npm run sim -- calls`.

Kiro sits beside all of this. It reads the steering files in `.kiro/steering/` and the contracts in `contracts/`, writes the route, and, once the Postman MCP server is authorized, creates and runs a collection in your Postman workspace. Servers bind to the loopback address only, so nothing is reachable from other machines.

## The two stand-in engines

Your gateway never talks to real services. It calls two stand-ins on port 4300: `http://localhost:4300/appointments` and `http://localhost:4300/eligibility`. The two environment variables `APPOINTMENTS_API_URL` and `ELIGIBILITY_API_URL` point at them, and you will see them in `.env.example`. The stand-ins answer exactly as the OpenAPI files in `contracts/` describe.

There are two engines behind port 4300, and they behave the same way for the gateway. **The Node stub** (`stub/server.ts`) is the default. It needs no account, it knows all the scenarios (`checkin-dev`, `checkin-denied`, `checkin-slow` and the rest; `npm run sim -- list` prints them), and it logs every call the gateway makes, including failures it injected on purpose. **The Postman simulation** engine runs the files in `postman/simulations/` with the Postman CLI. Use it if you want to see Postman simulations at work. You start it with `npm run sim -- start <scenario> --engine postman`. It needs the Postman CLI (step 11), and its call log does not record the failures it injects (503s and the slow answer), so those two cases only show the calls that went through. If you skip the CLI, nothing in the workshop breaks.
