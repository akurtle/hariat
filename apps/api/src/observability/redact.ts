import { createHash } from "node:crypto";

/**
 * PII redaction for logs and traces. Applied centrally (logger formatter + trace writer),
 * so individual call sites can't forget it.
 *
 * Rules (see docs/SECURITY_PRIVACY.md):
 *  - coordinates (lat/lng/latitude/longitude) -> rounded to 2 decimals (~1 km)
 *  - identifiers (email, displayName, userName) -> salted sha256 prefix, e.g. "h:3f9a1c0b7d2e"
 *  - secrets (password, token, cookie, authorization, api keys...) -> "[REDACTED]"
 *  - free text typed by the user, and addresses -> "[TEXT len=N]" unless traceContent=true
 *  - any email address embedded inside another string -> "[email]"
 */

const COORD_KEYS = new Set(["lat", "lng", "latitude", "longitude"]);
const HASH_KEYS = new Set(["email", "displayname", "username"]);
const SECRET_KEYS = new Set([
  "password",
  "passwordhash",
  "password_hash",
  "token",
  "tokenhash",
  "token_hash",
  "accesstoken",
  "refreshtoken",
  "authorization",
  "cookie",
  "set-cookie",
  "apikey",
  "api_key",
  "x-api-key",
  "x-goog-api-key",
  "secret",
  "sessionsecret",
  "session_secret",
]);
const CONTENT_KEYS = new Set([
  "text",
  "usertext",
  "prompt",
  "utterance",
  "address",
  "formattedaddress",
  "originlabel",
  "origin_label",
]);

const EMAIL_IN_TEXT = /[^\s@"'<>]+@[^\s@"'<>]+\.[A-Za-z]{2,}/g;
const MAX_DEPTH = 8;

export interface RedactorOptions {
  /** Pepper for identifier hashes, so hashes can't be matched across deployments. */
  salt: string;
  /** Keep user free text in traces (dev debugging only; refused in production by config). */
  traceContent?: boolean;
}

export type Redactor = (value: unknown) => unknown;

export function roundCoord(n: number): number {
  return Math.round(n * 100) / 100;
}

export function createRedactor({ salt, traceContent = false }: RedactorOptions): Redactor {
  const hash = (v: string) =>
    "h:" +
    createHash("sha256").update(salt).update(v.trim().toLowerCase()).digest("hex").slice(0, 12);

  const walk = (
    value: unknown,
    key: string | undefined,
    depth: number,
    seen: WeakSet<object>,
  ): unknown => {
    const k = key?.toLowerCase();

    if (k !== undefined && SECRET_KEYS.has(k)) return "[REDACTED]";

    if (typeof value === "number") {
      return k !== undefined && COORD_KEYS.has(k) ? roundCoord(value) : value;
    }

    if (typeof value === "string") {
      if (k !== undefined && HASH_KEYS.has(k)) return hash(value);
      if (k !== undefined && CONTENT_KEYS.has(k) && !traceContent)
        return `[TEXT len=${value.length}]`;
      return value.replace(EMAIL_IN_TEXT, "[email]");
    }

    if (value === null || typeof value !== "object") return value;
    if (value instanceof Date) return value;
    if (seen.has(value)) return "[Circular]";
    if (depth >= MAX_DEPTH) return "[MaxDepth]";
    seen.add(value);

    if (Array.isArray(value)) return value.map((v) => walk(v, key, depth + 1, seen));

    if (value instanceof Error) {
      return {
        type: value.name,
        message: walk(value.message, "message", depth + 1, seen),
        stack: value.stack,
      };
    }

    const out: Record<string, unknown> = {};
    for (const [childKey, childValue] of Object.entries(value)) {
      out[childKey] = walk(childValue, childKey, depth + 1, seen);
    }
    return out;
  };

  return (value) => walk(value, undefined, 0, new WeakSet());
}
