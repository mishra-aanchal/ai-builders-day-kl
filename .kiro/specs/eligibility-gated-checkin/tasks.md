# Implementation Plan: Eligibility-Gated Check-In

## Overview

Implement the `POST /api/insurance/appointments/{id}/check-in` route in `frontend/api/insurance/appointments/[id]/check-in.ts`. The route checks active coverage before writing the appointment status. All work is in the new route file; no existing files are modified.

## Tasks

- [x] 1. Create the route file skeleton
  - [x] 1.1. Create the directory `frontend/api/insurance/appointments/[id]/` if it does not exist
  - [x] 1.2. Create `frontend/api/insurance/appointments/[id]/check-in.ts` with the `withHandler` wrapper and the fixed import block (`../../../_lib/http`, `../../../_lib/auth`, `../../../_lib/upstream`, `../../../_lib/errors`)
  - [x] 1.3. Add `requireMethod(req, ["POST"])` as the first statement inside the handler
  - [x] 1.4. Add `requireApiKey(req)` as the second statement
  - [x] 1.5. Add `const id = parseId(req.query.id)` as the third statement
  _Requirements: 1.1, 2.1, 2.2, 3.1_

- [x] 2. Fetch and validate the appointment
  - [x] 2.1. Call `callUpstream("appointments", \`/api/appointments/${id}\`, { timeoutMs: 5000 })` and assign the result
  - [x] 2.2. If `upstream.status === 404`, throw `new HttpError(404, "not_found", \`Appointment ${id} not found\`)`
  - [x] 2.3. If `!upstream.ok || !upstream.body`, throw `new HttpError(502, "upstream_error", "appointments service sent an unexpected answer", { upstream: "appointments" })`
  - [x] 2.4. Narrow the body type and check that `typeof body.patient_id === "number"` and `typeof body.status === "string"`; throw `502 upstream_error` with `upstream: "appointments"` if either check fails
  _Requirements: 4.1, 4.2, 4.3_

- [x] 3. Apply appointment-state guards before calling eligibility
  - [x] 3.1. If `body.status === "checked-in"`, respond `res.status(200).json({ appointment: body, already_checked_in: true })` and return immediately — no eligibility call, no PATCH, no further upstream call of any kind
  - [x] 3.2. If `body.status` is not `"active"` and not `"scheduled"`, throw `new HttpError(409, "illegal_transition", \`Appointment ${id} cannot be checked in from status ${body.status}\`)`
  _Requirements: 5.1, 6.1_

- [x] 4. Check eligibility
  - [x] 4.1. Call `callUpstream("eligibility", "/api/eligibility", { query: { patient_id: body.patient_id }, timeoutMs: 5000 })` and assign the result
  - [x] 4.2. If `!eligibility.ok || !eligibility.body`, throw `new HttpError(502, "upstream_error", "eligibility service sent an unexpected answer", { upstream: "eligibility" })`
  - [x] 4.3. Check that `eligibility.body.data` is an array; throw `502 upstream_error` with `upstream: "eligibility"` if not
  - [x] 4.4. If `eligibility.body.data.length === 0`, throw `new HttpError(422, "no_coverage", "No coverage record found for this patient")`
  - [x] 4.5. If no element in `eligibility.body.data` has `status === "active"`, throw `new HttpError(422, "coverage_inactive", "Patient coverage is not active")`
  _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5_

- [x] 5. Write the check-in status
  - [x] 5.1. Call `callUpstream("appointments", \`/api/appointments/${id}\`, { method: "PATCH", body: { status: "checked-in" }, timeoutMs: 5000 })` and assign the result — no retry, no loop
  - [x] 5.2. If `!patch.ok || !patch.body`, throw `new HttpError(502, "upstream_error", "appointments service failed to update the appointment", { upstream: "appointments" })`
  - [x] 5.3. Respond `res.status(200).json({ appointment: patch.body, already_checked_in: false })`
  _Requirements: 8.1, 8.2, 8.3, 8.4, 9.1_

- [x] 6. Verify call ordering and run checks
  - [x] 6.1. Confirm by reading the file that: (a) the appointments GET happens before the eligibility GET, (b) the eligibility GET happens before the appointments PATCH, and (c) the `already_checked_in` early-return in task 3.1 is unreachable by any path that would issue a further upstream call
  - [x] 6.2. Run `npm run typecheck` and fix every reported error
  - [x] 6.3. Run `npm run verify:checkin` and confirm every `core` line passes; fix the route for any failing `core` line
  _Requirements: 10.1, 10.2, 10.3_

## Notes

- Do not modify any file in `frontend/api/_lib/` or `tests/` or `contracts/`.
- `timeoutMs: 5000` is used on every upstream call; never raise it.
- The PATCH in task 5.1 is a single call with no retry under any circumstances.
- Import depth from `[id]/check-in.ts` to `_lib/` is `../../../_lib/...` (three levels up).

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2"] },
    { "id": 1, "tasks": ["1.3", "1.4", "1.5"] },
    { "id": 2, "tasks": ["2.1"] },
    { "id": 3, "tasks": ["2.2", "2.3", "2.4"] },
    { "id": 4, "tasks": ["3.1", "3.2"] },
    { "id": 5, "tasks": ["4.1"] },
    { "id": 6, "tasks": ["4.2", "4.3", "4.4", "4.5"] },
    { "id": 7, "tasks": ["5.1"] },
    { "id": 8, "tasks": ["5.2", "5.3"] },
    { "id": 9, "tasks": ["6.1", "6.2", "6.3"] }
  ]
}
```
