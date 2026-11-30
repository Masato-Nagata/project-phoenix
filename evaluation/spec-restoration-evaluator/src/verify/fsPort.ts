// The only file access the evaluator has: list a directory and read a file. There is no write, rename, create or
// remove operation in the port, so no input can be modified through it (R13.3, R13.9).
export interface ReadOnlyFs {
  /** Names inside a directory, or undefined when the path is not a readable directory. */
  list(path: string): Promise<string[] | undefined>;
  /** File bytes, or undefined when the path is not a readable file. */
  read(path: string): Promise<Uint8Array | undefined>;
}

export function joinPath(base: string, name: string): string {
  const b = base.replace(/[\\/]+$/, "");
  return b === "" ? `/${name}` : `${b}/${name}`;
}

/** True when any path segment is `.incoming` (R12.24). Such a directory is never read. */
export function isIncomingPath(path: string): boolean {
  return path.split(/[\\/]+/).includes(".incoming");
}
