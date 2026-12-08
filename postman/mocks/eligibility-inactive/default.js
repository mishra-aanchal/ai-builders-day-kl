// Eligibility stand-in for the Postman engine.
//   GET /api/eligibility?patient_id=101   coverage records for a patient
// Only patient 101 has a record. Any other patient answers { "data": [] }.
// A missing patient_id answers 400. Anything else answers 501, never 404.
//
// Variant: patient 101 has an inactive plan that ended in the past (scenario checkin-denied).
const http = require("http");

// ---- CONFIG: the only block that differs between the eligibility mocks ----
const CONFIG = {
  records: "inactive", // "active" | "inactive" | "none"
};
// ---------------------------------------------------------------------------

const RECORDS = {
  active: [
    {
      id: 5001,
      patient_id: 101,
      payer: "Northwind Health",
      plan: "PPO Gold",
      status: "active",
      effective_date: "2026-01-01",
      end_date: "2030-12-31",
    },
  ],
  // An ended plan: status is not "active" and the end date is in the past.
  inactive: [
    {
      id: 5001,
      patient_id: 101,
      payer: "Northwind Health",
      plan: "PPO Gold",
      status: "inactive",
      effective_date: "2024-07-01",
      end_date: "2025-06-30",
    },
  ],
  none: [],
};

function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}
const fail = (res, status, code, message) => send(res, status, { error: { code, message } });

http
  .createServer((req, res) => {
    try {
      const url = new URL(req.url, "http://localhost");
      if (req.method === "GET" && url.pathname === "/api/eligibility") {
        const patientId = url.searchParams.get("patient_id");
        if (!patientId) return fail(res, 400, "bad_request", "patient_id is required.");
        return send(res, 200, { data: patientId === "101" ? RECORDS[CONFIG.records] : [] });
      }
      return fail(res, 501, "not_implemented", `${req.method} ${url.pathname} is not modelled by this stand-in.`);
    } catch (err) {
      return fail(res, 500, "internal_error", String(err && err.message ? err.message : err));
    }
  })
  .listen(process.env.PORT);
