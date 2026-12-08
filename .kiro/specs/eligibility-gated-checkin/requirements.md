# Requirements Document

## Introduction

This feature adds an eligibility-gated check-in endpoint to the healthcare gateway. The route `POST /api/insurance/appointments/{id}/check-in` checks whether a patient has active insurance coverage before updating the appointment status to `checked-in`. It enforces all existing gateway conventions: standard method, auth, id validation, and upstream-call ordering. The route is implemented as `frontend/api/insurance/appointments/[id]/check-in.ts`.

## Glossary

| Term | Definition |
|---|---|
| **Gateway** | The Next.js API layer in `frontend/api/` that proxies requests to upstream services. |
| **Check-in route** | The new `POST /api/insurance/appointments/{id}/check-in` handler. |
| **Appointments service** | The upstream at `APPOINTMENTS_API_URL`. Exposes `GET /api/appointments/{id}` and `PATCH /api/appointments/{id}`. |
| **Eligibility service** | The upstream at `ELIGIBILITY_API_URL`. Exposes `GET /api/eligibility?patient_id={patient_id}`. |
| **Eligibility record** | A coverage record returned in the `data` array by the eligibility service. |
| **Active coverage** | An eligibility record whose `status` field equals `"active"`. |
| **Inactive coverage** | One or more eligibility records exist for the patient, but none has `status: "active"`. |
| **No coverage** | The eligibility service returns `200` with an empty `data` array for the patient. |
| **Idempotent read** | A `GET` call that observes state without changing it. |
| **Write** | The `PATCH /api/appointments/{id}` call that sets `status: "checked-in"`. |
| **withHandler** | Gateway wrapper that catches thrown `HttpError` and formats the error envelope. |
| **parseId** | Helper that validates a path segment as a positive integer of 1–10 digits. |
| **requireMethod** | Helper that enforces the allowed HTTP methods and throws `405 method_not_allowed`. |
| **requireApiKey** | Helper that checks the `Authorization: Bearer` token against `GATEWAY_API_KEY`. |
| **callUpstream** | The only allowed HTTP client for reaching upstream services. |

## Requirements

### Requirement 1: Method Enforcement

**User Story:** As an API consumer, I want the check-in endpoint to reject requests that use the wrong HTTP method so that I get a clear error instead of unexpected behavior.

#### Acceptance Criteria

1.1 WHEN a request is received at `/api/insurance/appointments/{id}/check-in` with any method other than `POST`, THE check-in route SHALL respond with `405 method_not_allowed`.

---

### Requirement 2: Authentication

**User Story:** As a system operator, I want unauthenticated requests to be rejected immediately so that only authorised callers can trigger a check-in.

#### Acceptance Criteria

2.1 WHEN a request arrives at the check-in route with no `Authorization` header or with a value that does not match `GATEWAY_API_KEY`, THE check-in route SHALL respond with `401 unauthorized`.

2.2 WHEN no `GATEWAY_API_KEY` environment variable is set, THE check-in route SHALL respond with `500 misconfigured`.

---

### Requirement 3: Appointment ID Validation

**User Story:** As an API consumer, I want malformed appointment ids to be rejected before any upstream call is made so that I get immediate feedback on bad input.

#### Acceptance Criteria

3.1 WHEN the `{id}` path segment is not a positive integer with 1 to 10 digits and no leading zero, THE check-in route SHALL respond with `400 bad_id` without calling any upstream service.

---

### Requirement 4: Appointment Lookup

**User Story:** As an API consumer, I want unknown appointment ids to return a clear 404 so that I can distinguish a bad id from a coverage problem.

#### Acceptance Criteria

4.1 WHEN the appointments service returns `404` for the given id, THE check-in route SHALL respond with `404 not_found` without calling the eligibility service.

4.2 IF the appointments service responds with a status code other than `200` or `404`, or responds with a body that does not match the Appointment schema, THEN THE check-in route SHALL respond with `502 upstream_error` with `upstream: "appointments"` without calling the eligibility service.

4.3 IF the appointments service does not respond within 5 000 ms, THEN THE check-in route SHALL respond with `502 upstream_timeout` with `upstream: "appointments"` without calling the eligibility service.

---

### Requirement 5: Duplicate Check-In Guard

**User Story:** As an API consumer, I want check-in to be idempotent so that retrying a completed check-in does not raise an error.

#### Acceptance Criteria

5.1 WHEN the appointment retrieved from the appointments service has `status: "checked-in"`, THE check-in route SHALL respond with `200` and `{ "appointment": <appointment object>, "already_checked_in": true }` and SHALL make no further upstream call after the appointment read.

---

### Requirement 6: Illegal-Transition Guard

**User Story:** As an API consumer, I want the gateway to reject check-in attempts on appointments that are in a terminal state so that I cannot put an appointment into an inconsistent lifecycle state.

#### Acceptance Criteria

6.1 WHEN the appointment status is not `"active"`, `"scheduled"`, or `"checked-in"`, THE check-in route SHALL respond with `409 illegal_transition` without calling the eligibility service and without issuing a PATCH to the appointments service.

---

### Requirement 7: Eligibility Check

**User Story:** As a system operator, I want check-in to be blocked for patients without active coverage so that only covered patients are admitted.

#### Acceptance Criteria

7.1 WHEN the eligibility service returns a `data` array containing at least one record with `status: "active"`, THE check-in route SHALL proceed to update the appointment status.

7.2 WHEN the eligibility service returns a `data` array where no record has `status: "active"` and the array is non-empty, THE check-in route SHALL respond with `422 coverage_inactive` without issuing a PATCH to the appointments service.

7.3 WHEN the eligibility service returns `200` with an empty `data` array, THE check-in route SHALL respond with `422 no_coverage` without issuing a PATCH to the appointments service.

7.4 IF the eligibility service does not respond within 5 000 ms, THEN THE check-in route SHALL respond with `502 upstream_timeout` with `upstream: "eligibility"` without issuing a PATCH to the appointments service.

7.5 IF the eligibility service responds with a status code other than `200`, or returns a body that does not conform to the EligibilityList schema, THEN THE check-in route SHALL respond with `502 upstream_error` with `upstream: "eligibility"` without issuing a PATCH to the appointments service.

---

### Requirement 8: Appointment Write

**User Story:** As a clinician, I want the appointment status to be updated to `checked-in` when eligibility is confirmed so that the system reflects the patient's arrival.

#### Acceptance Criteria

8.1 WHEN the patient has active coverage, THE check-in route SHALL issue exactly one `PATCH /api/appointments/{id}` with body `{ "status": "checked-in" }` to the appointments service.

8.2 THE check-in route SHALL NOT retry the PATCH under any circumstances.

8.3 IF the PATCH to the appointments service responds with a status other than `200`, or the response body does not match the Appointment schema, THEN THE check-in route SHALL respond with `502 upstream_error` with `upstream: "appointments"`.

8.4 IF the PATCH to the appointments service does not respond within 5 000 ms, THEN THE check-in route SHALL respond with `502 upstream_timeout` with `upstream: "appointments"`.

---

### Requirement 9: Successful Check-In Response

**User Story:** As an API consumer, I want a consistent success response so that I can reliably read the updated appointment and know it was not a duplicate.

#### Acceptance Criteria

9.1 WHEN the PATCH succeeds, THE check-in route SHALL respond with `200` and `{ "appointment": <updated appointment object returned by PATCH>, "already_checked_in": false }`.

---

### Requirement 10: Upstream Call Ordering

**User Story:** As a system operator, I want the gateway to follow a fixed call order so that unnecessary upstream calls are never made.

#### Acceptance Criteria

10.1 THE check-in route SHALL call the appointments service before the eligibility service.

10.2 THE check-in route SHALL NOT call the eligibility service if the appointment lookup fails, the id is invalid, the appointment is already `checked-in`, or the appointment is in an illegal transition state.

10.3 THE check-in route SHALL NOT issue the PATCH to the appointments service unless eligibility is confirmed as active.
