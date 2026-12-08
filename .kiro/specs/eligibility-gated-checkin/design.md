# Design Document

## Overview

The check-in route lives at `frontend/api/insurance/appointments/[id]/check-in.ts` and serves `POST /api/insurance/appointments/{id}/check-in`. It follows the gateway's fixed handler pattern: method → auth → id validation → upstream work → response. It calls two upstreams in sequence — appointments first, eligibility second — and issues a PATCH only after both reads succeed and coverage is confirmed active.

**Key decisions:**

- The appointments `GET` runs before the eligibility call. If the appointment does not exist, is already checked in, or is in a terminal state, the eligibility service is never contacted. This avoids a wasted call and keeps the response fast.
- The `already_checked_in` short-circuit returns `200` immediately with no further upstream call of any kind — no eligibility GET, no appointments PATCH. This makes the endpoint safe to retry after a network failure without risk of double-writing or unnecessary downstream traffic.
- `timeoutMs: 5000` is used on every call. This matches the requirement: "slower than 5 seconds" means cutting the call off at 5 000 ms.
- Writes are never retried. One PATCH, no loop.
- Upstream bodies are treated as untrusted. Every field is checked for existence and type before use.

## Architecture

```mermaid
sequenceDiagram
    participant Client
    participant CheckInRoute
    participant AppointmentsSvc
    participant EligibilitySvc

    Client->>CheckInRoute: POST /api/insurance/appointments/{id}/check-in
    CheckInRoute->>CheckInRoute: requireMethod(POST)
    CheckInRoute->>CheckInRoute: requireApiKey
    CheckInRoute->>CheckInRoute: parseId(id)
    CheckInRoute->>AppointmentsSvc: GET /api/appointments/{id}
    AppointmentsSvc-->>CheckInRoute: 200 Appointment | 404

    alt 404 → not_found
        CheckInRoute-->>Client: 404 not_found
    else status = checked-in
        CheckInRoute-->>Client: 200 already_checked_in:true (no further upstream calls)
    else status ∉ {active, scheduled, checked-in}
        CheckInRoute-->>Client: 409 illegal_transition
    else status ∈ {active, scheduled}
        CheckInRoute->>EligibilitySvc: GET /api/eligibility?patient_id={patient_id}
        EligibilitySvc-->>CheckInRoute: 200 EligibilityList

        alt data empty → no_coverage
            CheckInRoute-->>Client: 422 no_coverage
        else no active record → coverage_inactive
            CheckInRoute-->>Client: 422 coverage_inactive
        else active record found
            CheckInRoute->>AppointmentsSvc: PATCH /api/appointments/{id} {status:"checked-in"}
            AppointmentsSvc-->>CheckInRoute: 200 Updated Appointment
            CheckInRoute-->>Client: 200 {appointment, already_checked_in:false}
        end
    end
```

## Components and Interfaces

### Route file

**Location:** `frontend/api/insurance/appointments/[id]/check-in.ts`

**Handler skeleton:**

```ts
import { withHandler, requireMethod, parseId } from "../../../_lib/http";
import { requireApiKey } from "../../../_lib/auth";
import { callUpstream } from "../../../_lib/upstream";
import { HttpError } from "../../../_lib/errors";

export default withHandler(async (req, res) => {
  requireMethod(req, ["POST"]);
  requireApiKey(req);
  const id = parseId(req.query.id);

  // 1. Fetch appointment
  // 2. Guard: 404, already checked-in, illegal transition
  // 3. Fetch eligibility
  // 4. Guard: no_coverage, coverage_inactive
  // 5. PATCH appointment to checked-in
  // 6. Return 200
});
```

**Import depth:** the file is one level deeper than `[id].ts`, so helpers are at `../../../_lib/...`.

### Shared helpers used (read-only)

| Helper | Source | Purpose |
|---|---|---|
| `withHandler` | `_lib/http` | Wraps handler; converts `HttpError` to error envelope |
| `requireMethod` | `_lib/http` | Throws `405` if method is not in allowed list |
| `parseId` | `_lib/http` | Validates path segment; throws `400 bad_id` |
| `requireApiKey` | `_lib/auth` | Checks `Authorization: Bearer`; throws `401`/`500` |
| `callUpstream` | `_lib/upstream` | Sole HTTP client; throws `502` on timeout or 5xx |
| `HttpError` | `_lib/errors` | Structured error thrown to `withHandler` |

No new helpers are created. No existing files in `_lib/` are modified.

## Data Models

### Appointment (from appointments service)

Fields read by the route:

| Field | Type | Use |
|---|---|---|
| `id` | `number` | Echoed in response |
| `patient_id` | `number` | Passed as `patient_id` query param to eligibility service |
| `status` | `string` | Checked against `"checked-in"`, `"active"`, `"scheduled"` |

The route checks `typeof appointment.patient_id === "number"` and `typeof appointment.status === "string"` before use. If either check fails, it throws `502 upstream_error` with `upstream: "appointments"`.

### EligibilityList (from eligibility service)

Fields read by the route:

| Field | Type | Use |
|---|---|---|
| `data` | `array` | Checked for length; each record's `status` is inspected |
| `data[n].status` | `string` | Must equal `"active"` for at least one record |

The route checks that `body` is an object, `body.data` is an array, and each element has a string `status` field. If the shape is wrong, it throws `502 upstream_error` with `upstream: "eligibility"`.

## Error Handling

| Scenario | Response |
|---|---|
| Wrong method | `405 method_not_allowed` (from `requireMethod`) |
| Missing or wrong API key | `401 unauthorized` (from `requireApiKey`) |
| `GATEWAY_API_KEY` not set | `500 misconfigured` (from `requireApiKey`) |
| `{id}` not a valid integer | `400 bad_id` (from `parseId`) |
| Appointments GET → 404 | `404 not_found` |
| Appointments GET → 5xx / network | `502 upstream_error`, `upstream: "appointments"` (thrown by `callUpstream`) |
| Appointments GET → timeout | `502 upstream_timeout`, `upstream: "appointments"` (thrown by `callUpstream`) |
| Appointments GET → unexpected body shape | `502 upstream_error`, `upstream: "appointments"` |
| Appointment status = `checked-in` | `200` with `already_checked_in: true`, no further upstream calls of any kind |
| Appointment status ∉ {active, scheduled, checked-in} | `409 illegal_transition` |
| Eligibility GET → 5xx / network | `502 upstream_error`, `upstream: "eligibility"` (thrown by `callUpstream`) |
| Eligibility GET → timeout | `502 upstream_timeout`, `upstream: "eligibility"` (thrown by `callUpstream`) |
| Eligibility GET → unexpected body shape | `502 upstream_error`, `upstream: "eligibility"` |
| Eligibility `data` is empty | `422 no_coverage` |
| Eligibility `data` has records, none active | `422 coverage_inactive` |
| Appointments PATCH → non-200 | `502 upstream_error`, `upstream: "appointments"` |
| Appointments PATCH → unexpected body shape | `502 upstream_error`, `upstream: "appointments"` |
| Appointments PATCH → timeout | `502 upstream_timeout`, `upstream: "appointments"` |

`callUpstream` already throws `502 upstream_timeout` and `502 upstream_error` for network and 5xx cases, so the route only handles the 2xx and 4xx cases explicitly.

## Testing Strategy

The steering file defines the definition of done:

1. `npm run typecheck` with no errors.
2. `npm run verify:checkin` with no failing `core` lines.

`verify:checkin` starts its own stub and gateway on free ports, so no manual server startup is needed. Each check line is tagged `core`, `edit`, or `bonus`. All `core` lines must pass. The scenarios the stub supplies cover:

| Scenario | What it tests |
|---|---|
| `checkin-dev` (default) | Happy path: active eligibility, scheduled appointment → 200 |
| `checkin-duplicate` | Appointment already `checked-in` → 200 `already_checked_in: true` |
| `checkin-denied` | Coverage `inactive` → 422 `coverage_inactive` |
| `checkin-no-coverage` | Empty `data` array → 422 `no_coverage` |
| `checkin-outage` | Eligibility service 503 → 502 `upstream_error` |
| `checkin-slow` | Eligibility service answers after 6 500 ms → 502 `upstream_timeout` |
| `checkin-illegal-transition` | Appointment `cancelled` → 409 `illegal_transition` |
| `checkin-active` | Appointment status `active` (not `scheduled`) → same happy path |
| `checkin-appointments-outage` | Appointments GET 503 → 502 `upstream_error` |
| `checkin-write-fails` | Appointments PATCH 503 → 502 `upstream_error` |

Property-based testing does not apply here. The behavior is a fixed decision tree over a small set of discrete status values and two boolean flags (data empty, any active). Example-based tests through `verify:checkin` cover all branches exhaustively.
