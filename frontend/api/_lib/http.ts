import { HttpError, sendError } from "./errors";
import type { ApiRequest, Handler } from "./types";

// 405 with an Allow header unless the request method is in the list.
export function requireMethod(req: ApiRequest, allowed: string[]): void {
  const method = req.method ?? "GET";
  if (!allowed.includes(method)) {
    throw new HttpError(405, "method_not_allowed", `Use ${allowed.join(" or ")} for this route`, {
      headers: { Allow: allowed.join(", ") },
    });
  }
}

const ID_PATTERN = /^[1-9][0-9]{0,9}$/;

// Returns the id as a string, or throws 400 bad_id. Accepts 1 to 9999999999.
export function parseId(raw: unknown): string {
  if (typeof raw === "string" && ID_PATTERN.test(raw)) return raw;
  throw new HttpError(400, "bad_id", "Id must be a positive whole number with up to 10 digits");
}

// Wrap every route's handler so a thrown HttpError becomes the error envelope.
export function withHandler(fn: Handler): Handler {
  return async (req, res) => {
    try {
      await fn(req, res);
    } catch (err) {
      sendError(res, err);
    }
  };
}
