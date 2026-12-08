// Appointments stand-in for the Postman engine.
//   GET   /api/appointments/{id}   read one appointment (only id 1 exists)
//   PATCH /api/appointments/{id}   body {"status": "..."}; state is kept in pm.state
//   POST  /__reset                 put appointment 1 back to its starting status
// Anything else answers 501, never 404, so a wiring mistake is not read as "not found".
//
// Variant: appointment 1 starts as "scheduled". This is the default for most scenarios.
const http = require("http");

// ---- CONFIG: the only block that differs between the appointments mocks ----
const CONFIG = {
  initialStatus: "scheduled",
  patchFails: false, // true: every PATCH answers 503 and nothing changes
};
// ---------------------------------------------------------------------------

const STATUSES = ["scheduled", "active", "checked-in", "cancelled", "completed"];
const KEY = "appointments:1"; // pm.state is shared by every member of a simulation, so prefix keys

const seed = () => ({
  id: 1,
  patient_id: 101,
  provider_id: 7,
  status: CONFIG.initialStatus,
  scheduled_at: "2030-12-12T09:00:00Z",
  reason: "Annual physical",
});

function send(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}
const fail = (res, status, code, message) => send(res, status, { error: { code, message } });

http
  .createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, "http://localhost");
      const match = pathname.match(/^\/api\/appointments\/([^/]+)$/);
      const current = (await pm.state.get(KEY)) || seed();

      if (req.method === "POST" && pathname === "/__reset") {
        await pm.state.set(KEY, seed());
        return send(res, 200, { reset: true });
      }
      if (match && req.method === "GET") {
        if (match[1] !== "1") return fail(res, 404, "not_found", `Appointment ${match[1]} does not exist.`);
        return send(res, 200, current);
      }
      if (match && req.method === "PATCH") {
        if (CONFIG.patchFails) return fail(res, 503, "service_unavailable", "Appointments write is unavailable.");
        if (match[1] !== "1") return fail(res, 404, "not_found", `Appointment ${match[1]} does not exist.`);
        const status = req.body && req.body.status;
        if (!STATUSES.includes(status)) {
          return fail(res, 400, "bad_request", `status must be one of: ${STATUSES.join(", ")}.`);
        }
        const updated = { ...current, status };
        await pm.state.set(KEY, updated);
        return send(res, 200, updated);
      }
      return fail(res, 501, "not_implemented", `${req.method} ${pathname} is not modelled by this stand-in.`);
    } catch (err) {
      return fail(res, 500, "internal_error", String(err && err.message ? err.message : err));
    }
  })
  .listen(process.env.PORT);
