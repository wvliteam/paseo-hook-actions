function encodeDirtyValue(value: unknown): unknown {
  if (value === undefined) return ["u"];
  if (value === null) return ["n"];
  if (typeof value === "number") {
    if (Number.isNaN(value)) return ["NaN"];
    if (!Number.isFinite(value)) return [value > 0 ? "Inf" : "-Inf"];
    if (Object.is(value, -0)) return ["-0"];
    return ["num", value];
  }
  if (Array.isArray(value)) return ["a", value.map(encodeDirtyValue)];
  if (value instanceof Map) {
    return [
      "m",
      Array.from(value.entries())
        .sort(([a], [b]) => String(a).localeCompare(String(b)))
        .map(([k, v]) => [encodeDirtyValue(k), encodeDirtyValue(v)]),
    ];
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return [
      "o",
      Object.keys(record)
        .filter(key => record[key] !== undefined)
        .sort()
        .map(key => [key, encodeDirtyValue(record[key])]),
    ];
  }
  return ["p", value];
}

/**
 * Ignore omitted object properties and key order. Preserve special numeric inputs
 * when comparing drafts (unlike raw `JSON.stringify`, where `null` and `NaN` both serialize to `"null"`).
 */
export function serializeDirtySnapshot(value: unknown): string {
  return JSON.stringify(encodeDirtyValue(value));
}
