import { createHash, timingSafeEqual } from "node:crypto";
import { HttpError } from "./errors";
import type { ApiRequest } from "./types";

const digest = (value: string) => createHash("sha256").update(value).digest();

// Expects "Authorization: Bearer <GATEWAY_API_KEY>". Call it right after requireMethod.
export function requireApiKey(req: ApiRequest): void {
  const expected = process.env.GATEWAY_API_KEY;
  if (!expected) {
    throw new HttpError(500, "misconfigured", "GATEWAY_API_KEY is not set on the gateway");
  }
  const header = req.headers.authorization ?? "";
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  if (!match || !timingSafeEqual(digest(match[1]), digest(expected))) {
    throw new HttpError(401, "unauthorized", "Missing or invalid API key. Send Authorization: Bearer <key>", {
      headers: { "WWW-Authenticate": "Bearer" },
    });
  }
}
