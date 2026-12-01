// Template-aware request comparison between the Ground_Truth requests and the Baseline requests of one unit (M5-3c-fix; human
// design decisions A to D of 2026-11-30). R21.22. Pure, bounded, no regular expression built from data without escaping.
//
// Categories (see the design decision record): a GT string `{{name}}` is a value captured by an EARLIER step (public data
// contract); the Baseline stores the RESOLVED request; response bodies are stored masked. The comparison is a defensive check of
// the human, not a Spec requirement. It never treats the Baseline request as an independent proof of its own correctness.
//  * non-template positions: exact equality (method, fixed path parts, body structure and fixed values).
//  * whole-string placeholder: the value is kept as captured (any JSON value); embedded: the string form is matched against the
//    literal parts with a full-string match; adjacent placeholders and ambiguous decompositions are refused.
//  * a placeholder must be defined by a capture of an earlier step; a capture name defined twice in a unit is refused.
//  * one name must have one value at every occurrence (string-form comparison across forms).
//  * when the capture source is readable and not masked, the value is compared with it; when it is masked the result is
//    `sourceUnverifiable` (no guess); when the source path is absent the reference is invalid.
import { tryCanonicalJson } from "../canonical.js";
import type { Json } from "../json.js";
import { parseMaskPath } from "../mask.js";
export const BASELINE_MASK_TEXT = "<non-deterministic>";
export type RequestIssueCode =
  | "method_mismatch" | "path_mismatch" | "body_mismatch" | "undefined_placeholder" | "forward_reference" | "unknown_template" | "unresolved_in_baseline"
  | "inconsistent_placeholder" | "source_mismatch" | "capture_source_absent" | "ambiguous_pattern" | "capture_redefined" | "capture_path_invalid";
export interface Req { method: string; path: string; body: Json | null }
export interface MatchStep { gt: { request: Req; captures: readonly { name: string; path: string }[] }; obs: { request: Req; responseBody: Json } }
export type MatchResult = { ok: true; sourceUnverifiable: boolean } | { ok: false; codes: RequestIssueCode[] };
const MAX_TEMPLATE = 4096;
const MAX_PLACEHOLDERS = 8;
const isObj = (v: unknown): v is { [k: string]: Json } => typeof v === "object" && v !== null && !Array.isArray(v);
const stable = (v: Json | undefined): string => tryCanonicalJson(v) ?? "undefined";
function leaves(r: Req): Map<string, Json> {
  const m = new Map<string, Json>();
  const w = (v: Json, p: string): void => {
    if (Array.isArray(v)) { if (v.length === 0) m.set(`${p}[]`, "[]"); v.forEach((x, i) => w(x, `${p}[${i}]`)); }
    else if (isObj(v)) { const ks = Object.keys(v); if (ks.length === 0) m.set(`${p}{}`, "{}"); for (const k of ks) w(v[k] as Json, `${p}.${k}`); }
    else m.set(p, v);
  };
  w({ method: r.method, path: r.path, body: r.body } as Json, "");
  return m;
}
const codeOf = (key: string): RequestIssueCode => (key === ".method" ? "method_mismatch" : key === ".path" ? "path_mismatch" : "body_mismatch");
interface Template { literals: string[]; names: string[] }
/** undefined = not a template; "unknown" = a brace sequence that is not exactly one `{{name}}` token. */
function parseTemplate(s: string): Template | undefined | "unknown" {
  if (!s.includes("{{") && !s.includes("}}")) return undefined;
  if (s.length > MAX_TEMPLATE) return "unknown";
  const literals: string[] = [];
  const names: string[] = [];
  let last = 0;
  for (const m of s.matchAll(/\{\{(\w+)\}\}/g)) { literals.push(s.slice(last, m.index)); names.push(m[1] as string); last = (m.index ?? 0) + m[0].length; }
  literals.push(s.slice(last));
  if (names.length === 0 || names.length > MAX_PLACEHOLDERS || literals.some((l) => l.includes("{{") || l.includes("}}"))) return "unknown";
  return { literals, names };
}
const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Extracts the values of an embedded template from a resolved string. Refuses adjacent placeholders and ambiguous splits. */
function extractEmbedded(t: Template, value: string): string[] | "no_match" | "ambiguous" {
  for (let i = 1; i < t.literals.length - 1; i++) if (t.literals[i] === "") return "ambiguous";
  const build = (g: string): RegExp => new RegExp(`^${t.literals.map(esc).join(`(${g})`)}$`, "s");
  const lazy = build(".+?").exec(value);
  const greedy = build(".+").exec(value);
  if (lazy === null || greedy === null) return "no_match";
  const a = lazy.slice(1), b = greedy.slice(1);
  return a.length === b.length && a.every((x, i) => x === b[i]) ? a : "ambiguous";
}
/** String form of a captured value (public rule: [string] conversion). Only the forms with a confirmed rule; others are not comparable. */
function stringForm(v: Json): string | undefined {
  if (typeof v === "string") return v;
  if (typeof v === "number" && Number.isSafeInteger(v)) return String(v);
  if (typeof v === "boolean") return v ? "True" : "False";
  return undefined;
}
function resolvePath(body: Json, path: string): { found: true; value: Json } | { found: false } | "invalid" {
  const p = parseMaskPath(path);
  if (!p.ok) return "invalid";
  let cur: Json = body;
  for (const s of p.value) {
    if ("key" in s) { if (!isObj(cur) || !Object.prototype.hasOwnProperty.call(cur, s.key)) return { found: false }; cur = cur[s.key] as Json; }
    else if ("index" in s) { if (!Array.isArray(cur) || s.index >= cur.length) return { found: false }; cur = cur[s.index] as Json; }
    else return "invalid"; // `[*]` is not a capture source form
  }
  return { found: true, value: cur };
}
interface Occurrence { name: string; step: number; whole: boolean; value: Json }
export function matchUnitRequests(steps: readonly MatchStep[]): MatchResult {
  const codes = new Set<RequestIssueCode>();
  const defs = new Map<string, number>();
  steps.forEach((s, j) => { for (const c of s.gt.captures) { if (defs.has(c.name)) codes.add("capture_redefined"); else defs.set(c.name, j); } });
  const occ: Occurrence[] = [];
  steps.forEach((s, i) => {
    const gl = leaves(s.gt.request), bl = leaves(s.obs.request);
    for (const k of new Set([...gl.keys(), ...bl.keys()])) {
      const g = gl.get(k), b = bl.get(k);
      if (g === undefined || b === undefined) { codes.add(codeOf(k)); continue; }
      const t = typeof g === "string" ? parseTemplate(g) : undefined;
      if (t === "unknown") { codes.add("unknown_template"); continue; }
      if (t === undefined) {
        if (typeof b === "string" && (b.includes("{{") || b.includes("}}"))) codes.add("unresolved_in_baseline");
        else if (stable(g) !== stable(b)) codes.add(codeOf(k));
        continue;
      }
      for (const n of t.names) {
        const d = defs.get(n);
        if (d === undefined) codes.add("undefined_placeholder"); else if (d >= i) codes.add("forward_reference");
      }
      const whole = t.names.length === 1 && t.literals[0] === "" && t.literals[1] === "";
      if (typeof b === "string" && (b.includes("{{") || b.includes("}}"))) { codes.add("unresolved_in_baseline"); continue; }
      if (whole) { occ.push({ name: t.names[0] as string, step: i, whole: true, value: b }); continue; }
      if (typeof b !== "string") { codes.add(codeOf(k)); continue; }
      const ex = extractEmbedded(t, b);
      if (ex === "ambiguous") codes.add("ambiguous_pattern");
      else if (ex === "no_match") codes.add(codeOf(k));
      else ex.forEach((v, x) => occ.push({ name: t.names[x] as string, step: i, whole: false, value: v }));
    }
  });
  // One value per name, independent of the order of the occurrences:
  //  * whole-string occurrences must be the same typed JSON value (type kept, as the public contract returns the variable as is);
  //  * embedded occurrences must be the same string;
  //  * a whole-string value and an embedded string must agree through the confirmed string form (a value without one never agrees).
  // Because the typed check is applied to the whole-string occurrences first, an embedded occurrence cannot bridge two different types.
  const wholesBy = new Map<string, Json[]>();
  const embeddedBy = new Map<string, string[]>();
  for (const o of occ) {
    if (o.whole) wholesBy.set(o.name, [...(wholesBy.get(o.name) ?? []), o.value]);
    else embeddedBy.set(o.name, [...(embeddedBy.get(o.name) ?? []), o.value as string]);
  }
  for (const n of new Set([...wholesBy.keys(), ...embeddedBy.keys()])) {
    const wholes = wholesBy.get(n) ?? [];
    const embs = embeddedBy.get(n) ?? [];
    if (new Set(wholes.map((v) => stable(v))).size > 1) codes.add("inconsistent_placeholder");
    if (new Set(embs).size > 1) codes.add("inconsistent_placeholder");
    if (wholes.length > 0 && embs.length > 0) {
      const sf = stringForm(wholes[0] as Json);
      if (sf === undefined || embs.some((e) => e !== sf)) codes.add("inconsistent_placeholder");
    }
  }
  // Capture sources.
  let unverifiable = false;
  for (const [name, j] of defs) {
    const used = occ.filter((o) => o.name === name);
    if (used.length === 0) continue;
    const cap = (steps[j] as MatchStep).gt.captures.find((c) => c.name === name) as { name: string; path: string };
    const r = resolvePath((steps[j] as MatchStep).obs.responseBody, cap.path);
    if (r === "invalid") { codes.add("capture_path_invalid"); continue; }
    if (!r.found) { codes.add("capture_source_absent"); continue; }
    if (r.value === BASELINE_MASK_TEXT) { unverifiable = true; continue; }
    const sf = stringForm(r.value);
    for (const o of used) {
      if (o.whole) { if (stable(o.value) !== stable(r.value)) codes.add("source_mismatch"); }
      else if (sf === undefined) unverifiable = true;
      else if (o.value !== sf) codes.add("source_mismatch");
    }
  }
  return codes.size > 0 ? { ok: false, codes: [...codes].sort() } : { ok: true, sourceUnverifiable: unverifiable };
}
