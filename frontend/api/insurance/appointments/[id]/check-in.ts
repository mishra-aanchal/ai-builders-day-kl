import { withHandler, requireMethod, parseId } from "../../../_lib/http";
import { requireApiKey } from "../../../_lib/auth";
import { callUpstream } from "../../../_lib/upstream";
import { HttpError } from "../../../_lib/errors";

export default withHandler(async (req, res) => {
  requireMethod(req, ["POST"]);
  requireApiKey(req);
  const id = parseId(req.query.id);
  const upstream = await callUpstream("appointments", `/api/appointments/${id}`, { timeoutMs: 5000 });
  if (upstream.status === 404) {
    throw new HttpError(404, "not_found", `Appointment ${id} not found`);
  }
  if (!upstream.ok || !upstream.body) {
    throw new HttpError(502, "upstream_error", "appointments service sent an unexpected answer", { upstream: "appointments" });
  }
  const body = upstream.body as Record<string, unknown>;
  if (typeof body.patient_id !== "number" || typeof body.status !== "string") {
    throw new HttpError(502, "upstream_error", "appointments service sent an unexpected answer", { upstream: "appointments" });
  }
  if (body.status === "checked-in") {
    res.status(200).json({ appointment: body, already_checked_in: true });
    return;
  }
  if (body.status !== "active" && body.status !== "scheduled") {
    throw new HttpError(409, "illegal_transition", `Appointment ${id} cannot be checked in from status ${body.status}`);
  }
  const eligibility = await callUpstream("eligibility", "/api/eligibility", { query: { patient_id: body.patient_id }, timeoutMs: 5000 });
  if (!eligibility.ok || !eligibility.body) {
    throw new HttpError(502, "upstream_error", "eligibility service sent an unexpected answer", { upstream: "eligibility" });
  }
  const eligibilityBody = eligibility.body as Record<string, unknown>;
  if (!Array.isArray(eligibilityBody.data)) {
    throw new HttpError(502, "upstream_error", "eligibility service sent an unexpected answer", { upstream: "eligibility" });
  }
  const eligibilityData = eligibilityBody.data as Array<Record<string, unknown>>;
  if (eligibilityData.length === 0) {
    throw new HttpError(422, "no_coverage", "No coverage record found for this patient");
  }
  if (!eligibilityData.some((record) => record.status === "active")) {
    throw new HttpError(422, "coverage_inactive", "Patient coverage is not active");
  }
  const patch = await callUpstream("appointments", `/api/appointments/${id}`, { method: "PATCH", body: { status: "checked-in" }, timeoutMs: 5000 });
  if (!patch.ok || !patch.body) {
    throw new HttpError(502, "upstream_error", "appointments service failed to update the appointment", { upstream: "appointments" });
  }
  res.status(200).json({ appointment: patch.body, already_checked_in: false });
});
