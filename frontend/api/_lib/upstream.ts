import { HttpError } from "./errors";

export type UpstreamName = "appointments" | "eligibility";

export type UpstreamOptions = {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  query?: Record<string, string | number>;
  body?: unknown;
  timeoutMs: number; // required on purpose: every caller states its own timeout
};

export type UpstreamResult<T = unknown> = { status: number; ok: boolean; body: T | null };

const BASE_URL_ENV: Record<UpstreamName, string> = {
  appointments: "APPOINTMENTS_API_URL",
  eligibility: "ELIGIBILITY_API_URL",
};

// Calls an upstream service. Returns 2xx and 4xx results to the caller (body is null when empty
// or not JSON). Throws 502 upstream_error on 5xx or network failure, 502 upstream_timeout on timeout.
// Never retries.
export async function callUpstream<T = unknown>(
  name: UpstreamName,
  path: string,
  opts: UpstreamOptions,
): Promise<UpstreamResult<T>> {
  if (!(opts.timeoutMs > 0)) throw new TypeError("callUpstream: timeoutMs must be a positive number");

  const envName = BASE_URL_ENV[name];
  const base = process.env[envName]?.trim();
  if (!base) throw new HttpError(500, "misconfigured", `${envName} is not set`);

  let url: URL;
  try {
    url = new URL(base.replace(/\/+$/, "") + (path.startsWith("/") ? path : `/${path}`));
  } catch {
    throw new HttpError(500, "misconfigured", `${envName} is not a valid URL`);
  }
  for (const [key, value] of Object.entries(opts.query ?? {})) url.searchParams.set(key, String(value));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  let status: number;
  let text: string;
  try {
    const response = await fetch(url, {
      method: opts.method ?? "GET",
      headers: {
        accept: "application/json",
        ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: controller.signal,
    });
    status = response.status;
    text = await response.text(); // still inside the timeout, so a stalled body counts too
  } catch (err) {
    if (controller.signal.aborted) {
      throw new HttpError(502, "upstream_timeout", `${name} service did not answer within ${opts.timeoutMs} ms`, {
        upstream: name,
      });
    }
    const reason = (err as { cause?: { code?: string } })?.cause?.code ?? (err as Error)?.message ?? "network error";
    throw new HttpError(502, "upstream_error", `${name} service is unreachable (${reason})`, { upstream: name });
  } finally {
    clearTimeout(timer);
  }

  if (status >= 500) {
    throw new HttpError(502, "upstream_error", `${name} service answered ${status}`, { upstream: name });
  }

  let body: T | null = null;
  if (text.trim()) {
    try {
      body = JSON.parse(text) as T;
    } catch {
      body = null;
    }
  }
  return { status, ok: status >= 200 && status < 300, body };
}
