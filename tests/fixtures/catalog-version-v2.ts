import { z } from "zod";

// Pinned v2 reader from base commit 2b11223. Keep this independent from the
// current catalog implementation so rollback tests still exercise an older reader.
export const DEFINITION_VERSION = 2;
export const definitionVersion = z.union([z.literal(1), z.literal(2)]).optional();

type Document = Record<string, unknown>;
const object = (v: unknown): v is Document => !!v && typeof v === "object" && !Array.isArray(v);
const unsupported = (v: unknown): v is Document & { definitionVersion: number } =>
  object(v) && Number.isSafeInteger(v.definitionVersion) && Number(v.definitionVersion) > DEFINITION_VERSION;

/** The wire envelope remains v1 unless a feature cannot be isolated as a versioned entry. */
export function minimumDefinitionVersion(record: object): 1 | 2 {
  const value = record as Document;
  const conditions = value.conditions;
  if (Array.isArray(conditions) && conditions.some(group => Array.isArray(group) && group.some(test => object(test) &&
      ["provider", "error.code", "error.message"].includes(String(test.field)) &&
      ["in", "exists", "not_exists"].includes(String(test.op))))) return 2;
  // V1 did not version individual targets. A document with a new Webhook format
  // or method must freeze whole on that reader instead of failing its schema.
  if (Array.isArray(value.targets) && value.targets.some(target => object(target) && target.kind === "webhook" &&
      (target.bodyFormat !== undefined || target.method !== undefined && !["POST", "PUT", "PATCH"].includes(String(target.method))))) return 2;
  return 1;
}

type Collection = { name: string; key: "id" | "name"; limit?: number; identity?: (row: Document) => string | undefined };
type Unavailable = { collection: string; key: string; version: number; index: number; original: Document };

// Parsed settings may still own optional properties whose value is undefined.
// Omit those keys before Paseo validates the document as JSON. Preserve array positions and nulls.
function definedProperties(record: Document): Document {
  function encode(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(encode);
    return object(value) ? definedProperties(value) : value;
  }
  return Object.fromEntries(Object.entries(record)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => [key, encode(value)]));
}

/** Keep future entries in their original wire format. Only the executable projection enters this version's validators. */
export function versionedCatalog<S extends z.ZodObject>(current: S, collections: Collection[]) {
  function split(raw: Document) {
    const active = { ...raw };
    const unavailable: Unavailable[] = [];
    const futureLists = new Map<string, number>();
    const lists = raw.actionLists;
    if (Array.isArray(lists)) for (const item of lists) {
      if (unsupported(item) && typeof item.id === "string") futureLists.set(item.id, item.definitionVersion);
    }
    for (const { name, key, identity } of collections) {
      const items = raw[name];
      if (!Array.isArray(items)) continue;
      const reserved = new Map<string, number>();
      if (identity) for (const item of items) {
        if (!unsupported(item)) continue;
        const id = identity(item);
        if (id) reserved.set(id, item.definitionVersion);
      }
      active[name] = items.filter((item, index) => {
        const id = identity && object(item) ? identity(item) : undefined;
        const version = unsupported(item) ? item.definitionVersion :
          (id && reserved.get(id)) || (object(item) && typeof item.actionListId === "string" ? futureLists.get(item.actionListId) : undefined);
        if (version === undefined) return true;
        unavailable.push({ collection: name, key: String(item[key] ?? index + 1), index, original: item, version });
        return false;
      });
    }
    return { active, unavailable };
  }

  function serialize(active: Document, unavailable: Unavailable[]) {
    const output: Document = { ...active, definitionVersion: minimumDefinitionVersion(active) };
    for (const { name } of collections) {
      const entries = output[name];
      if (!Array.isArray(entries)) continue;
      const result = entries.map(item => ({ ...item, definitionVersion: minimumDefinitionVersion(item) }));
      for (const blocked of unavailable.filter(item => item.collection === name)) {
        result.splice(Math.min(blocked.index, result.length), 0, blocked.original);
      }
      output[name] = result;
    }
    return output;
  }

  const schema = z.record(z.string(), z.unknown()).transform((raw, ctx) => {
    if (unsupported(raw)) return raw;
    const { active, unavailable } = split(raw);
    const result = current.safeParse(active);
    if (!result.success) { result.error.issues.forEach(issue => ctx.addIssue({ code: "custom", path: issue.path, message: issue.message })); return z.NEVER; }
    // Uniqueness includes inactive entries so a new rule cannot shadow one on upgrade,
    // while collection limits apply only to active entries so higher-version entries cannot break editing.
    const ruleIds = new Set<string>();
    for (const { name, key, limit } of collections) {
      const entries = raw[name];
      if (!Array.isArray(entries)) continue;
      const activeEntries = active[name];
      if (limit && Array.isArray(activeEntries) && activeEntries.length > limit) ctx.addIssue({ code: "custom", path: [name], message: "已达到配置数量上限" });
      const seen = name === "rules" || name === "hookRules" ? ruleIds : new Set<string>();
      for (const [i, entry] of entries.entries()) {
        if (!object(entry) || typeof entry[key] !== "string") continue;
        const id = entry[key] as string;
        if (seen.has(id)) ctx.addIssue({ code: "custom", path: [name, i, key], message: "配置标识重复" });
        seen.add(id);
      }
    }
    return serialize(definedProperties(result.data), unavailable);
  });

  function view(raw: Document, empty: z.input<S>) {
    const frozen = unsupported(raw) ? raw.definitionVersion : undefined;
    const { active, unavailable } = split(raw);
    const values = current.parse(frozen ? empty : active);
    return { values, unavailable, frozen, serialize: (edited: z.output<S>) => frozen ? raw : serialize(edited, unavailable) };
  }
  return { schema, view };
}
