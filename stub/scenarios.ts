// The ten scenarios the stand-in can play. Each one fixes the data for
// appointment 1 / patient 101 and (optionally) injects one failure.
//
// The same names are used by the Postman simulations in postman/simulations/.

export type AppointmentStatus = "scheduled" | "active" | "checked-in" | "cancelled" | "completed";
export type EligibilityStatus = "active" | "inactive" | "expired" | "terminated";
export type Tier = "core" | "bonus";

export type Appointment = {
  id: number;
  patient_id: number;
  provider_id: number;
  status: AppointmentStatus;
  scheduled_at: string;
  reason: string;
};

export type EligibilityRecord = {
  id: number;
  patient_id: number;
  payer: string;
  plan: string;
  status: EligibilityStatus;
  effective_date: string;
  end_date: string;
};

// One injected problem: the call that matches is answered with a fixed error,
// or it is held for `delayMs` and then answered normally.
export type Fault = {
  routeKey: "appointments" | "eligibility";
  method: "GET" | "PATCH";
  path: string; // exact path after the routeKey, without the query string
  status?: number; // answer with this status and the service_unavailable body
  delayMs?: number; // hold the answer, then serve it normally
};

export type Scenario = {
  name: string;
  tier: Tier;
  summary: string;
  appointmentStatus: AppointmentStatus;
  eligibility: EligibilityRecord[]; // what the eligibility service returns for patient 101
  faults: Fault[];
};

export const VALID_APPOINTMENT_STATUSES: AppointmentStatus[] = [
  "scheduled",
  "active",
  "checked-in",
  "cancelled",
  "completed",
];

export const SLOW_DELAY_MS = 6500;

const activeCoverage: EligibilityRecord = {
  id: 5001,
  patient_id: 101,
  payer: "Northwind Health",
  plan: "PPO Gold",
  status: "active",
  effective_date: "2026-01-01",
  end_date: "2030-12-31",
};

const inactiveCoverage: EligibilityRecord = {
  ...activeCoverage,
  status: "inactive",
  effective_date: "2024-07-01",
  end_date: "2025-06-30",
};

export const SCENARIOS: Scenario[] = [
  {
    name: "checkin-dev",
    tier: "core",
    summary: "Approved: scheduled appointment, active coverage",
    appointmentStatus: "scheduled",
    eligibility: [activeCoverage],
    faults: [],
  },
  {
    name: "checkin-duplicate",
    tier: "core",
    summary: "Already checked in, active coverage",
    appointmentStatus: "checked-in",
    eligibility: [activeCoverage],
    faults: [],
  },
  {
    name: "checkin-denied",
    tier: "core",
    summary: "Coverage inactive (ended in the past)",
    appointmentStatus: "scheduled",
    eligibility: [inactiveCoverage],
    faults: [],
  },
  {
    name: "checkin-outage",
    tier: "core",
    summary: "Eligibility service answers 503",
    appointmentStatus: "scheduled",
    eligibility: [activeCoverage],
    faults: [{ routeKey: "eligibility", method: "GET", path: "/api/eligibility", status: 503 }],
  },
  {
    name: "checkin-slow",
    tier: "core",
    summary: "Eligibility answers after 6.5 seconds",
    appointmentStatus: "scheduled",
    eligibility: [activeCoverage],
    faults: [{ routeKey: "eligibility", method: "GET", path: "/api/eligibility", delayMs: SLOW_DELAY_MS }],
  },
  {
    name: "checkin-no-coverage",
    tier: "bonus",
    summary: "No eligibility record for the patient",
    appointmentStatus: "scheduled",
    eligibility: [],
    faults: [],
  },
  {
    name: "checkin-illegal-transition",
    tier: "bonus",
    summary: "Appointment is cancelled",
    appointmentStatus: "cancelled",
    eligibility: [activeCoverage],
    faults: [],
  },
  {
    name: "checkin-active",
    tier: "bonus",
    summary: "Appointment status is active, active coverage",
    appointmentStatus: "active",
    eligibility: [activeCoverage],
    faults: [],
  },
  {
    name: "checkin-appointments-outage",
    tier: "bonus",
    summary: "Appointments service answers 503 on GET /api/appointments/1",
    appointmentStatus: "scheduled",
    eligibility: [activeCoverage],
    faults: [{ routeKey: "appointments", method: "GET", path: "/api/appointments/1", status: 503 }],
  },
  {
    name: "checkin-write-fails",
    tier: "bonus",
    summary: "Appointments service answers 503 on PATCH /api/appointments/1",
    appointmentStatus: "scheduled",
    eligibility: [activeCoverage],
    faults: [{ routeKey: "appointments", method: "PATCH", path: "/api/appointments/1", status: 503 }],
  },
];

export const DEFAULT_SCENARIO = "checkin-dev";

export function findScenario(name: string): Scenario | undefined {
  return SCENARIOS.find((s) => s.name === name);
}

export function baseAppointment(status: AppointmentStatus): Appointment {
  return {
    id: 1,
    patient_id: 101,
    provider_id: 7,
    status,
    scheduled_at: "2030-12-12T09:00:00Z",
    reason: "Annual physical",
  };
}

// A short label for the eligibility column in listings.
export function eligibilityLabel(s: Scenario): string {
  const fault = s.faults.find((f) => f.routeKey === "eligibility");
  if (fault?.status) return `GET fails ${fault.status}`;
  if (fault?.delayMs) return `active, answers after ${fault.delayMs} ms`;
  if (s.eligibility.length === 0) return "no record";
  return s.eligibility.map((e) => e.status).join(", ");
}

// A short label for the appointment column in listings.
export function appointmentLabel(s: Scenario): string {
  const fault = s.faults.find((f) => f.routeKey === "appointments");
  if (fault?.status) return `${s.appointmentStatus} (${fault.method} fails ${fault.status})`;
  return s.appointmentStatus;
}
