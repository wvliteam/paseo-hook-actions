/** Deep-copy a JSON config tree, including optional undefined fields on decoded values. */
export function cloneJsonConfig<T>(value: T): T {
  if (Array.isArray(value)) return value.map(cloneJsonConfig) as T;
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, nested]) => [key, cloneJsonConfig(nested)])) as T;
  }
  return value;
}
