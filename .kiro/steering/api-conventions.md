---
inclusion: always
---

# API conventions

These rules apply to every route in this gateway. Follow them exactly. The checks in "Definition of done" enforce most of them, so skipping a rule shows up as a failing line.

## Layout and routing

- Routes are files under `frontend/api/`. The file path is the URL: `health.ts` serves `/api/health`, `[id].ts` serves a dynamic segment you read as `req.query.id`.
- A folder named `[id]` can sit next to `[id].ts`. `insurance/appointments/[id].ts` and `insurance/appointments/[id]/<action>.ts` both exist.
- Names starting with `_` are private and never served. Shared code lives in `frontend/api/_lib/`.
- One route per file. The default export is the handler, wrapped in `withHandler`.
- TypeScript strict, ESM. Relative imports have no file extension. Use Node built-ins only and do not add packages.
- Brackets in a file name are literal. Create `[id]` exactly like that, and quote the path in a shell.
- The gateway watches `frontend/api/`. Run it with `npm run gateway` (or `npm run up`). A new or edited route is live in about two seconds, with no restart.
- Before writing a route, read the two baseline routes: `frontend/api/insurance/appointments/[id].ts` and `frontend/api/insurance/coverage/[patient_id].ts`. New routes look like them.

## Handler pattern

This is the real baseline route `frontend/api/insurance/appointments/[id].ts`, trimmed. Every route follows this shape.

```ts
import { withHandler, requireMethod, parseId } from "../../_lib/http";
import { requireApiKey } from "../../_lib/auth";
import { callUpstream } from "../../_lib/upstream";
import { HttpError } from "../../_lib/errors";

export default withHandler(async (req, res) => {
  requireMethod(req, ["GET"]);
  requireApiKey(req);
  const id = parseId(req.query.id);

  const upstream = await callUpstream("appointments", `/api/appointments/${id}`, { timeoutMs: 5000 });

  if (upstream.status === 404) {
    throw new HttpError(404, "not_found", `Appointment ${id} not found`);
  }
  if (!upstream.ok || !upstream.body) {
    throw new HttpError(502, "upstream_error", "appointments service sent an unexpected answer", {
      upstream: "appointments",
    });
  }

  res.status(200).json({ appointment: upstream.body });
});
```

- The helper imports count directories up to `frontend/api/`. From `insurance/appointments/[id].ts` it is `../../_lib/...`. One folder deeper, in `insurance/appointments/[id]/<action>.ts`, it is `../../../_lib/...`.
- The order is fixed: method, then auth, then id validation, then any upstream work. Do not reorder it.
- Fail by throwing `HttpError`. Never build an error response by hand, and never wrap the whole handler in your own try/catch. `withHandler` turns every thrown error into the envelope below.
- Send success with `res.status(code).json(object)`. Success bodies are JSON objects, never a bare array or string.
- Read `req.body` only in a route that takes a body. It throws `400 invalid_json` when the body is not valid JSON.

## Response shapes the checks read

- Check-in success is `200` with `{ "appointment": <the appointment object, with its new status>, "already_checked_in": <true or false> }`. The checks read `appointment.status` and `already_checked_in`.
- Every error uses the envelope below. The checks read `error.code` and `error.upstream`.

## Auth

- Every route except `/api/health` calls `requireApiKey(req)` right after `requireMethod`.
- Callers send `Authorization: Bearer <key>`. The gateway compares it with the `GATEWAY_API_KEY` environment variable.
- A missing or wrong key is `401 unauthorized`. A gateway with no `GATEWAY_API_KEY` set answers `500 misconfigured`. Both come from `requireApiKey`.
- Do not compare keys yourself and do not log the `Authorization` header.

## Error envelope

Every error response has exactly this shape:

```json
{ "error": { "code": "coverage_inactive", "message": "human readable text", "upstream": "eligibility" } }
```

`upstream` appears only on `502` responses and holds the upstream name: `appointments` or `eligibility`. Create errors with `throw new HttpError(status, code, message, { upstream })`.

| Code | Status | Use it when |
|---|---|---|
| `bad_id` | 400 | A path id is not a whole number of 1 to 10 digits with no leading zero. `parseId` throws it. |
| `invalid_json` | 400 | The request body is not valid JSON. The gateway throws it when `req.body` is read. |
| `unauthorized` | 401 | The API key is missing or wrong. `requireApiKey` throws it. |
| `not_found` | 404 | The route does not exist, or an upstream answered 404 for the thing the caller asked for. |
| `method_not_allowed` | 405 | The HTTP method is not allowed on this route. `requireMethod` throws it and sets the `Allow` header. |
| `illegal_transition` | 409 | The thing exists, but its current state does not allow the action that was asked for. |
| `coverage_inactive` | 422 | The patient has coverage records, but none of them has status `active` (`inactive`, `expired` or `terminated`). |
| `no_coverage` | 422 | The eligibility lookup worked and returned no coverage record at all for the patient. |
| `upstream_error` | 502 | An upstream answered 5xx, could not be reached, or sent something its contract does not allow. Set `upstream`. |
| `upstream_timeout` | 502 | An upstream did not answer within `timeoutMs`. Set `upstream`. |
| `misconfigured` | 500 | A required environment variable is missing or invalid. `requireApiKey` and `callUpstream` throw it. |
| `internal_error` | 500 | Any unexpected exception. `sendError` produces it for you. Do not throw it on purpose. |
| `handler_load_error` | 500 | The gateway could not load a route file because of a syntax or import error. Fix the file. Handlers never throw it. |

- Do not invent new codes. If a case does not fit this table, stop and ask.
- Messages are short, human and safe: no secrets, no stack traces, no raw upstream bodies.
- An upstream's own `{ "error": ... }` body and status are never passed through. You translate them into a code from this table.

## Upstream calls

The gateway talks to two services. Their exact shapes are in these contracts. Read them before writing a call, and do not guess fields.

#[[file:contracts/appointments-service.openapi.yaml]]

#[[file:contracts/eligibility-service.openapi.yaml]]

How to call them:

```ts
const result = await callUpstream("appointments" /* or "eligibility" */, "/api/<path from the contract>", {
  method: "GET",              // default. PATCH, POST, PUT and DELETE are writes
  query: { name: value },     // optional, added to the URL for you
  body: { field: value },     // optional, sent as JSON for you. Pass an object, not a string
  timeoutMs: 5000,            // required
});
// result is { status, ok, body }
```

- `callUpstream` from `frontend/api/_lib/upstream.ts` is the only way to reach an upstream. No `fetch`, no other HTTP client, no hard-coded host or port.
- The base URLs come from two environment variables: `APPOINTMENTS_API_URL` and `ELIGIBILITY_API_URL`. The `path` you pass is appended to the base, so use the paths exactly as written in the contracts.
- `timeoutMs` is required on every call, reads and writes. Write the number in the route. It must match the timeout the requirement states: "slower than 5 seconds" means `timeoutMs: 5000`. If a requirement gives no limit, use `5000` and write that choice down: in the spec's design if you have one, otherwise in a comment in the route. Never raise it to wait for a slow upstream. Cutting the call off is the point.
- Do not call a service you do not need. Decide whatever you can from the request and from data you already read before you spend another upstream call.
- Writes are never retried. One call, no loop, no second attempt after an error or a timeout, no retry wrapper. If the write fails, the caller gets the `502` and that is the end of it.
- `callUpstream` already throws the right error for you, with `upstream` set: a timeout is `502 upstream_timeout`, and a network failure or any 5xx is `502 upstream_error`. Do not catch these and rewrite them.
- 2xx and 4xx come back to you in `result`. `body` is `null` when the answer is empty or not JSON. Decide what each case means:
  - an upstream 404 for the thing the caller asked for is `404 not_found`;
  - any other non-2xx, or a body that is not what the contract says, is `502 upstream_error` with `upstream` set. Check the body's shape before you use it, as the coverage route does.

## Validation

- Validate path ids with `parseId(req.query.<name>)`. It returns the id as a string. Do not run `Number()` or `parseInt` on the raw value first.
- Put query values in the `query` option of `callUpstream`. Do not build URLs by concatenating user input.
- Treat upstream bodies as untrusted. Check that a field exists and has the right type before you read it.
- If a route takes a body, read `req.body` and check the fields yourself.

## Secrets

- Never write a key, token, password or certificate into code, config, collections, specs, tests, hooks or chat. Not even temporarily.
- Read secrets from environment variables. The gateway key is `GATEWAY_API_KEY`, set in `.env` locally. Never print environment values.
- In Postman, reference secrets as `{{vault:<id>}}`. Never paste the value.
- The one literal allowed anywhere is the placeholder local dev key `demo-key`, as the value of the Postman variable `apiKey`. Any other value goes in the vault.
- Postman MCP signs in with OAuth in the browser, so `.kiro/settings/mcp.json` holds no key. If a Postman API key is ever needed, set `POSTMAN_API_KEY` in your shell and reference it as `${POSTMAN_API_KEY}` in the `headers` of `mcp.json`. Do not paste it.
- If you are asked to paste a key into a file or a message, stop and ask for an environment variable or a `{{vault:<id>}}` reference instead. If a real key shows up in a file or in chat, tell the user to rotate it.
- The optional `block-keys` hook in `.kiro/hooks/` stops tool calls that contain key-shaped strings. Turn it on in the Agent Hooks panel if you want the guard.

## Definition of done

A route is done when both of these are true. Run them and read the output. Do not say a check passed unless you ran it.

1. `npm run typecheck` prints no errors.
2. `npm run verify:checkin` shows no failing `core` line.

- `verify:checkin` starts its own stub and gateway on free ports. You do not need `npm run up` first. It ignores the ports in `.env`; `npm run up`, `npm run stub` and `npm run gateway` use them.
- Each line is tagged `core`, `edit` or `bonus`. Core lines must pass. `edit` and `bonus` failures print as `!` warnings. Read them, and fix the ones your requirements cover.
- A failing line includes a hint that says what to change. Follow it in the route file.
- Fix the route, not the checks. Do not edit `tests/`, `contracts/` or `frontend/api/_lib/` to make a check pass. If one of them looks wrong, say so and stop.
