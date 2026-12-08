import type { ApiResponse } from "./types";

// Throw this from a handler; withHandler turns it into the error envelope.
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly upstream?: string;
  readonly headers: Record<string, string>;

  constructor(
    status: number,
    code: string,
    message: string,
    opts: { upstream?: string; headers?: Record<string, string> } = {},
  ) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    this.upstream = opts.upstream;
    this.headers = opts.headers ?? {};
  }
}

// HttpError -> { error: { code, message, upstream? } }. Anything else -> 500 internal_error.
export function sendError(res: ApiResponse, err: unknown): void {
  if (res.headersSent) {
    console.error("Error after the response was already sent:", err);
    if (!res.writableEnded) res.end();
    return;
  }
  if (err instanceof HttpError) {
    for (const [name, value] of Object.entries(err.headers)) res.setHeader(name, value);
    res.status(err.status).json({
      error: {
        code: err.code,
        message: err.message,
        ...(err.upstream ? { upstream: err.upstream } : {}),
      },
    });
    return;
  }
  console.error("Unhandled error in handler:", err);
  res.status(500).json({ error: { code: "internal_error", message: "Unexpected server error" } });
}
