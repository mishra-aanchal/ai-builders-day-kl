import { readdirSync } from "node:fs";
import { join } from "node:path";

// File-system router for frontend/api:
//   x.ts -> /api/x    index.ts -> its folder    [id].ts or [id]/ -> dynamic segment (query.id)
//   names starting with "_" are private (shared code, not routes). Static beats dynamic.

type Node = {
  file?: string;
  statics: Map<string, Node>;
  params: { name: string; node: Node }[];
};

const newNode = (): Node => ({ statics: new Map(), params: [] });
const isRouteFile = (name: string) => /\.(ts|js)$/.test(name) && !name.endsWith(".d.ts");
const stripExt = (name: string) => name.replace(/\.(ts|js)$/, "");

function child(node: Node, segment: string): Node {
  const dynamic = /^\[(.+)\]$/.exec(segment);
  if (dynamic) {
    let entry = node.params.find((p) => p.name === dynamic[1]);
    if (!entry) node.params.push((entry = { name: dynamic[1], node: newNode() }));
    return entry.node;
  }
  let next = node.statics.get(segment);
  if (!next) node.statics.set(segment, (next = newNode()));
  return next;
}

function scan(dir: string, node: Node): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith("_") || entry.name.startsWith(".")) continue;
    if (entry.isDirectory()) {
      scan(join(dir, entry.name), child(node, entry.name));
    } else if (entry.isFile() && isRouteFile(entry.name)) {
      const base = stripExt(entry.name);
      (base === "index" ? node : child(node, base)).file = join(dir, entry.name);
    }
  }
}

export type RouteMatch = { file: string; params: Record<string, string> };

// Scans the folder on every call, so a file created while the server runs is routable at once.
export function matchRoute(apiRoot: string, pathname: string): RouteMatch | null {
  const root = newNode();
  try {
    scan(apiRoot, root);
  } catch {
    return null; // folder missing or unreadable
  }
  const segments = pathname.split("/").filter(Boolean);
  if (segments[0] !== "api") return null;
  return find(root, segments.slice(1), 0, {});
}

function find(node: Node, segments: string[], index: number, params: Record<string, string>): RouteMatch | null {
  if (index === segments.length) return node.file ? { file: node.file, params } : null;
  const segment = segments[index];
  const staticHit = node.statics.get(segment);
  if (staticHit) {
    const found = find(staticHit, segments, index + 1, params);
    if (found) return found;
  }
  for (const { name, node: next } of node.params) {
    const found = find(next, segments, index + 1, { ...params, [name]: decode(segment) });
    if (found) return found;
  }
  return null;
}

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment; // malformed escape: keep it raw so parseId rejects it
  }
}
