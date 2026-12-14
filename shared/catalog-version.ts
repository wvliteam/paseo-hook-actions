import { z } from "zod";

export const DEFINITION_VERSION = 2;
export const SETTINGS_DEFINITION_VERSION = 3;
export const definitionVersion = z.union([z.literal(1), z.literal(DEFINITION_VERSION)]).optional();
export const settingsDefinitionVersion = z.union([definitionVersion, z.literal(SETTINGS_DEFINITION_VERSION)]);

type Document = Record<string, unknown>;
const object = (v: unknown): v is Document => !!v && typeof v === "object" && !Array.isArray(v);
export function hasUnsupportedVersion(value: unknown, supportedVersion = DEFINITION_VERSION): value is Document & { definitionVersion: number } {
  return object(value) && Number.isSafeInteger(value.definitionVersion) && Number(value.definitionVersion) > supportedVersion;
}

export function minimumEntryDefinitionVersion(record: object): 1 | 2 {
  const conditions = (record as Document).conditions;
  if (!Array.isArray(conditions)) return 1;
  for (const group of conditions) {
    if (!Array.isArray(group)) continue;
    for (const test of group) {
      if (!object(test)) continue;
      if (!["provider", "error.code", "error.message"].includes(String(test.field))) continue;
      if (["in", "exists", "not_exists"].includes(String(test.op))) return 2;
    }
  }
  return 1;
}

/** Targets have no entry version, so their features set the minimum version of the whole document. */
function minimumDocumentVersion({ targets }: Document): 1 | 2 | 3 {
  if (!Array.isArray(targets)) return 1;
  let version: 1 | 2 = 1;
  for (const target of targets) {
    if (!object(target) || target.kind !== "webhook") continue;
    if (target.allowPrivateNetwork === true) return 3;
    const method = target.method ?? "POST";
    if (target.bodyFormat !== undefined || !["POST", "PUT", "PATCH"].includes(String(method))) version = 2;
  }
  return version;
}

type Collection = { name: string; key: "id" | "name"; limit?: number; identity?: (row: Document) => string | undefined };
type Unavailable = { collection: string; key: string; version: number; index: number; original: Document };

// Parsed settings may still own optional properties whose value is undefined.
// Omit those keys before Paseo validates the document as JSON. Preserve array positions and nulls.
export function definedProperties(record: Document): Document {
  function encode(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(encode);
    return object(value) ? definedProperties(value) : value;
  }
  return Object.fromEntries(Object.entries(record)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => [key, encode(value)]));
}

/** Keep future entries in their original wire format. Only the executable projection enters this version's validators. */
export function versionedCatalog<S extends z.ZodObject>(current: S, collections: Collection[], documentVersion = DEFINITION_VERSION) {
  function split(raw: Document) {
    const active = { ...raw };
    const unavailable: Unavailable[] = [];
    const futureLists = new Map<string, number>();
    const lists = raw.actionLists;
    if (Array.isArray(lists)) for (const item of lists) {
      if (hasUnsupportedVersion(item) && typeof item.id === "string") futureLists.set(item.id, item.definitionVersion);
    }
    for (const { name, key, identity } of collections) {
      const items = raw[name];
      if (!Array.isArray(items)) continue;
      const reserved = new Map<string, number>();
      if (identity) for (const item of items) {
        if (!hasUnsupportedVersion(item)) continue;
        const id = identity(item);
        if (id) reserved.set(id, item.definitionVersion);
      }
      active[name] = items.filter((item, index) => {
        const id = identity && object(item) ? identity(item) : undefined;
        const version = hasUnsupportedVersion(item) ? item.definitionVersion :
          (id && reserved.get(id)) || (object(item) && typeof item.actionListId === "string" ? futureLists.get(item.actionListId) : undefined);
        if (version === undefined) return true;
        unavailable.push({ collection: name, key: String(item[key] ?? index + 1), index, original: item, version });
        return false;
      });
    }
    return { active, unavailable };
  }

  function serialize(active: Document, unavailable: Unavailable[]) {
    const output: Document = { ...active, definitionVersion: minimumDocumentVersion(active) };
    for (const { name } of collections) {
      const entries = output[name];
      if (!Array.isArray(entries)) continue;
      const result = entries.map(item => ({ ...item, definitionVersion: minimumEntryDefinitionVersion(item) }));
      for (const blocked of unavailable.filter(item => item.collection === name)) {
        result.splice(Math.min(blocked.index, result.length), 0, blocked.original);
      }
      output[name] = result;
    }
    return output;
  }

  const schema = z.record(z.string(), z.unknown()).transform((raw, ctx) => {
    if (hasUnsupportedVersion(raw, documentVersion)) return raw;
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
    const frozen = hasUnsupportedVersion(raw, documentVersion) ? raw.definitionVersion : undefined;
    const { active, unavailable } = split(raw);
    const values = current.parse(frozen ? empty : active);
    return {
      values, unavailable, frozen, supportedVersion: documentVersion,
      serialize: (edited: z.output<S>) => frozen ? raw : serialize(edited, unavailable),
    };
  }
  return { schema, view };
}
