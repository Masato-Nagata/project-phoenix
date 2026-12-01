// classifyUncovered (task 5.6 residual; design "Evaluation limitations and reason codes"; R14.6, R14.13 to R14.15).
// Obtained under the provisional transition (R21.22). Pure function: no I/O, no clock.
//
// UNVERIFIED (OD-5): the shape of the recorded setup and request of a Conformance_Baseline unit, and the way the known setup
// steps are listed in `evaluator-config.json`, are NOT confirmed against the real files. This function therefore takes its
// own explicit input and is not connected to the Baseline reader or to the config. It decides nothing from a missing value:
// a field that is not given is "not decidable", never "limited" and never "not limited by assumption".
import { tryCanonicalJson } from "../canonical.js";
import type { LimitationCode } from "./scoring.js";
export interface UnitRequestFacts {
  /** Setup step names recorded for the unit (empty when the unit records none). */
  setupSteps: readonly string[];
  /** Setup step names that the runner-owned preparation table or the seed data can create. */
  knownSetupSteps: ReadonlySet<string>;
  request: { contentType: string; bodyText: string | undefined };
}
export interface Classification {
  /** The limitation, or undefined when none applies. Both causes give `fixture_not_reproducible`. */
  limitation: LimitationCode | undefined;
  /** When both causes hold: the second one, listed as a note; the unit is still counted once. */
  secondary?: LimitationCode;
  /** The setup steps that are not known (sorted). Present only for `fixture_not_reproducible`. */
  unknownSetupSteps?: string[];
}
const isJsonContentType = (ct: string): boolean => /^application\/json(\s*;.*)?$/i.test(ct.trim());
/** True when the body text equals the canonical serialization of its parsed value (so no lexical control is needed). */
function bodyIsCanonical(text: string): boolean {
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return false; }
  return tryCanonicalJson(parsed) === text;
}
export function classifyUncovered(f: UnitRequestFacts): Classification {
  const unknown = [...new Set(f.setupSteps.filter((s) => !f.knownSetupSteps.has(s)))].sort();
  const fixture = unknown.length > 0;
  // A request without a body (undefined) has no lexical form to control; only the content type can then limit it.
  // A request with neither a body nor a content type (for example a read) is not limited. A content type that is given must be JSON.
  const noBodyNoType = f.request.bodyText === undefined && f.request.contentType === "";
  const unsupported = (!noBodyNoType && !isJsonContentType(f.request.contentType)) || (f.request.bodyText !== undefined && !bodyIsCanonical(f.request.bodyText));
  if (fixture) return { limitation: "fixture_not_reproducible", ...(unsupported ? { secondary: "unsupported_request_form" as const } : {}), unknownSetupSteps: unknown };
  if (unsupported) return { limitation: "unsupported_request_form" };
  return { limitation: undefined };
}
