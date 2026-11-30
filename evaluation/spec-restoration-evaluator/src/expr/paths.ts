// Path syntax and lookup of the Rule_Expression_Language: `requests[0].body.items[1].w`.
// Names start with a letter. Indexes have one to four digits. The `elem` form may be empty (the element itself)
// or may start with an index.
import { hasOwn, isPlainObject, type Json } from "../json.js";
import { LIMITS } from "./types.js";

export type PathSegment = string | number;

const NAME_SEG = "[A-Za-z][A-Za-z0-9_]*";
const IDX_SEG = "\\[[0-9]{1,4}\\]";
const INPUT_PATH = new RegExp(`^${NAME_SEG}(?:\\.${NAME_SEG}|${IDX_SEG})*$`);
// An `elem` path is "" (the element itself) or has the same syntax as an input path: it may not start with an index (human decision, M5-1d).
const ELEM_PATH = INPUT_PATH;

/** Parses a path into segments, or returns undefined when the path is not valid. `allowEmpty` is for `elem`. */
export function parsePath(path: string, kind: "input" | "elem"): PathSegment[] | undefined {
  if (path.length > LIMITS.maxPathLength) return undefined;
  if (path === "") return kind === "elem" ? [] : undefined;
  if (!(kind === "input" ? INPUT_PATH : ELEM_PATH).test(path)) return undefined;
  const out: PathSegment[] = [];
  const re = /\[([0-9]{1,4})\]|([A-Za-z][A-Za-z0-9_]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(path)) !== null) {
    if (m[1] !== undefined) out.push(Number(m[1]));
    else if (m[2] !== undefined) out.push(m[2]);
  }
  return out;
}

export type Lookup = { found: false } | { found: true; value: Json };

/** Reads a value by segments. Only own properties are followed; names are not looked up on arrays, indexes not on objects. */
export function resolve(root: Json, segs: readonly PathSegment[]): Lookup {
  let cur: Json = root;
  for (const s of segs) {
    if (typeof s === "number") {
      if (!Array.isArray(cur) || s >= cur.length) return { found: false };
      cur = cur[s] as Json;
    } else {
      if (!isPlainObject(cur) || !hasOwn(cur, s)) return { found: false };
      cur = cur[s] as Json;
    }
  }
  return { found: true, value: cur };
}
