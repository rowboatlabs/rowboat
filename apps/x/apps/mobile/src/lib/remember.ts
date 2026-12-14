/**
 * A pure function of a string, with its last answers kept (2026-12-14). `new
 * URL` is JavaScript on the phone, and a stream asks about the same links each
 * time a row mounts or draws.
 */
export function remember<T>(fn: (key: string) => T, max = 500): (key: string) => T {
  const kept = new Map<string, T>();
  return (key) => {
    if (kept.has(key)) return kept.get(key)!;
    const value = fn(key);
    if (kept.size >= max) kept.delete(kept.keys().next().value!);
    kept.set(key, value);
    return value;
  };
}
