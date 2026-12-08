import { withHandler, requireMethod } from "./_lib/http";

// No auth on purpose: this is the "is the gateway up?" probe.
export default withHandler(async (req, res) => {
  requireMethod(req, ["GET"]);
  res.status(200).json({ status: "ok" });
});
