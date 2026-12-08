import type { IncomingMessage, ServerResponse } from "node:http";

// Every route file default-exports a Handler.
export type ApiRequest = IncomingMessage & {
  // Path params and query string. For a file named [id].ts the value is query.id.
  query: Record<string, string | string[] | undefined>;
  // Parsed JSON body, undefined when the request has none.
  body?: unknown;
};

export type ApiResponse = ServerResponse & {
  status(code: number): ApiResponse;
  json(body: unknown): void;
};

export type Handler = (req: ApiRequest, res: ApiResponse) => void | Promise<void>;
