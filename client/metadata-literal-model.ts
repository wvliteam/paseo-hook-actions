import type { ValueSpec } from "../shared/value-spec";

export type MetadataLiteral = Extract<ValueSpec, { kind: "literal" }>["value"];
export type MetadataLiteralMode = "string" | "number" | "boolean" | "json";

const NUMBER_LITERAL_RE = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

export function inferMetadataLiteralMode(value: MetadataLiteral): MetadataLiteralMode {
  if (typeof value === "string") return "string";
  if (typeof value === "number") return Number.isFinite(value) ? "number" : "json";
  if (typeof value === "boolean") return "boolean";
  return "json";
}

export function parseMetadataNumber(text: string): number {
  const trimmed = text.trim();
  if (!trimmed || !NUMBER_LITERAL_RE.test(trimmed)) return NaN;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : NaN;
}

export function coerceMetadataLiteralForMode(value: MetadataLiteral, nextMode: MetadataLiteralMode): MetadataLiteral {
  if (nextMode === "string") {
    if (typeof value === "string") return value;
    if ((typeof value === "number" && Number.isFinite(value)) || typeof value === "boolean") return String(value);
    return NaN;
  }
  if (nextMode === "number") {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string") {
      const parsed = parseMetadataNumber(value);
      if (Number.isFinite(parsed)) return parsed;
    }
    return NaN;
  }
  if (nextMode === "boolean") {
    if (typeof value === "boolean") return value;
    if (value === "true" || value === "false") return value === "true";
    return NaN;
  }
  return value;
}
