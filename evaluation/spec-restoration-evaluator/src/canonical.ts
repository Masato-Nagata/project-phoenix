// Canonical JSON, re-implemented for the evaluator (D4, R13.4). Rules: UTF-8, object keys sorted by UTF-16 code unit
// order, no whitespace, shortest standard string escapes, plain decimal integers, no `-0`, no non-finite number,
// no integer outside the safe range, no lone surrogate, plain objects and arrays only.
import { createHash } from "node:crypto";
import { MAX_SAFE_INTEGER, type Json } from "./json.js";

export class CanonicalError extends Error {
  constructor(
    readonly code: "non_json_value" | "lone_surrogate" | "unsafe_number" | "depth_exceeded",
    readonly path: string,
  ) {
    super(`${code} at "${path}"`);
    this.name = "CanonicalError";
  }
}

const MAX_DEPTH = 256;

function escapeToken(k: string): string {
  return k.replace(/~/g, "~0").replace(/\//g, "~1");
}

function quote(s: string, path: string): string {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x22) out += '\\"';
    else if (c === 0x5c) out += "\\\\";
    else if (c === 0x08) out += "\\b";
    else if (c === 0x09) out += "\\t";
    else if (c === 0x0a) out += "\\n";
    else if (c === 0x0c) out += "\\f";
    else if (c === 0x0d) out += "\\r";
    else if (c < 0x20) out += "\\u" + c.toString(16).padStart(4, "0");
    else if (c >= 0xd800 && c <= 0xdbff) {
      const d = s.charCodeAt(i + 1);
      if (!(d >= 0xdc00 && d <= 0xdfff)) throw new CanonicalError("lone_surrogate", path);
      out += s.charAt(i) + s.charAt(i + 1);
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) throw new CanonicalError("lone_surrogate", path);
    else out += s.charAt(i);
  }
  return out + '"';
}

function number(n: number, path: string): string {
  if (!Number.isFinite(n)) throw new CanonicalError("unsafe_number", path);
  if (Object.is(n, -0)) return "0";
  if (Number.isInteger(n)) {
    if (Math.abs(n) > MAX_SAFE_INTEGER) throw new CanonicalError("unsafe_number", path);
    return n.toString(10);
  }
  return String(n);
}

function write(v: unknown, path: string, depth: number): string {
  if (v === null) return "null";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") return number(v, path);
  if (typeof v === "string") return quote(v, path);
  if (typeof v !== "object") throw new CanonicalError("non_json_value", path);
  if (depth >= MAX_DEPTH) throw new CanonicalError("depth_exceeded", path);
  if (Array.isArray(v)) {
    const parts: string[] = [];
    for (let i = 0; i < v.length; i++) {
      if (!(i in v)) throw new CanonicalError("non_json_value", `${path}/${i}`);
      parts.push(write(v[i], `${path}/${i}`, depth + 1));
    }
    return "[" + parts.join(",") + "]";
  }
  const proto: unknown = Object.getPrototypeOf(v);
  if (proto !== Object.prototype && proto !== null) throw new CanonicalError("non_json_value", path);
  const rec = v as Record<string, unknown>;
  const parts: string[] = [];
  for (const k of Object.keys(rec).sort()) {
    const childPath = `${path}/${escapeToken(k)}`;
    parts.push(quote(k, childPath) + ":" + write(rec[k], childPath, depth + 1));
  }
  return "{" + parts.join(",") + "}";
}

export function canonicalJson(v: unknown): string {
  return write(v, "", 0);
}

/** Canonical JSON, or `undefined` when the value cannot be written canonically. */
export function tryCanonicalJson(v: unknown): string | undefined {
  try {
    return write(v, "", 0);
  } catch (e) {
    if (e instanceof CanonicalError) return undefined;
    throw e;
  }
}

/**
 * Parses text that must already be in canonical form. Duplicate keys, extra whitespace, unusual escapes and
 * unsafe numbers all make the re-serialization differ from the text, so the text is refused.
 */
export function parseCanonicalText(text: string): { ok: true; value: Json } | { ok: false } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  const again = tryCanonicalJson(parsed);
  if (again === undefined || again !== text) return { ok: false };
  return { ok: true, value: parsed as Json };
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}
