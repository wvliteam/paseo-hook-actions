import { definedProperties } from "../shared/catalog-version";
import type { Target } from "../shared/hook-actions";

// Collision-free canonical tag encoding so undefined, JSON null, NaN (invalid JSON draft),
// and arbitrary user JSON objects/arrays/primitives can never alias to the same signature.
function encodeSignatureValue(value: unknown): unknown {
  if (value === undefined) return ["u"];
  if (typeof value === "number" && Number.isNaN(value)) return ["x"];
  if (value === null) return ["n"];
  if (Array.isArray(value)) return ["a", value.map(encodeSignatureValue)];
  if (typeof value === "object") {
    return [
      "o",
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map(key => [key, encodeSignatureValue((value as Record<string, unknown>)[key])]),
    ];
  }
  return ["p", value];
}

function encodeHeadersSignature(headers: Target["headers"]): unknown {
  if (headers === undefined) return ["u"];
  if (typeof headers === "number" && Number.isNaN(headers)) return ["x"];
  if (headers === null || typeof headers !== "object" || Array.isArray(headers)) return encodeSignatureValue(headers);
  // Mirror server/targets.ts connectionValues(headers, true): lowercase keys in insertion order so later entries override earlier ones.
  const effective = new Map<string, unknown>();
  let hasCaseDuplicate = false;
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (effective.has(lower)) hasCaseDuplicate = true;
    effective.set(lower, encodeSignatureValue(value));
  }
  const sortedEffective = [...effective.entries()].sort(([a], [b]) => a.localeCompare(b));
  return ["h", hasCaseDuplicate, sortedEffective];
}

// Compare what the catalog stores. Reverting a field can leave an own property set to undefined.
export function storedTargetSignature(target: Target): string {
  return JSON.stringify(encodeSignatureValue(definedProperties(target)));
}

export function webhookConfigSignature(target: Target): string {
  return JSON.stringify([
    encodeSignatureValue(target.kind),
    encodeSignatureValue(target.id),
    encodeSignatureValue(target.url ?? ""),
    encodeSignatureValue(target.allowPrivateNetwork === true),
    encodeSignatureValue(target.method ?? "POST"),
    encodeSignatureValue(target.bodyFormat ?? "json"),
    encodeSignatureValue(target.timeoutMs),
    encodeHeadersSignature(target.headers),
    encodeSignatureValue(target.body),
  ]);
}

export function createWebhookTestController() {
  let generation = 0;
  let activeSignature = "";
  return {
    syncSignature(signature: string) {
      if (signature !== activeSignature) {
        activeSignature = signature;
        generation += 1;
        return true;
      }
      return false;
    },
    start(signature: string) {
      activeSignature = signature;
      generation += 1;
      return { generation, signature };
    },
    isCurrent(token: { generation: number; signature: string }, currentSignature: string) {
      return token.generation === generation && token.signature === currentSignature;
    },
  };
}
