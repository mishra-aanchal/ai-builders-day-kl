import { withHandler, requireMethod, parseId } from "../../_lib/http";
import { requireApiKey } from "../../_lib/auth";
import { callUpstream } from "../../_lib/upstream";
import { HttpError } from "../../_lib/errors";

// GET /api/insurance/appointments/{id}
// Route pattern: method -> auth -> validate id -> call upstream -> shape the response.
export default withHandler(async (req, res) => {
  requireMethod(req, ["GET"]);
  requireApiKey(req);
  const id = parseId(req.query.id);

  // Always pass timeoutMs. callUpstream throws 502 on timeout, network failure or 5xx.
  const upstream = await callUpstream("appointments", `/api/appointments/${id}`, { timeoutMs: 5000 });

  // 2xx and 4xx come back to us, so map each case you care about yourself.
  if (upstream.status === 404) {
    throw new HttpError(404, "not_found", `Appointment ${id} not found`);
  }
  if (!upstream.ok || !upstream.body) {
    throw new HttpError(502, "upstream_error", `appointments service answered ${upstream.status} with an unexpected body`, {
      upstream: "appointments",
    });
  }

  res.status(200).json({ appointment: upstream.body });
});
