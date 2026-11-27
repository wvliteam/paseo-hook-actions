import { z } from "zod";
import type { Facts, HookEvent } from "./event-catalog";
import { CUSTOM_METADATA_PREFIX } from "./plugin-id";
import { resolveValueSpec, valueSpecIssue, valueSpecSchema, type ValueSpec } from "./value-spec";

export const metadataKeySchema = z.string().refine(key =>
  key.startsWith(CUSTOM_METADATA_PREFIX) && !!key.slice(CUSTOM_METADATA_PREFIX.length).trim(),
  "元数据键必须位于插件的 custom 命名空间内，并填写键名");
export const metadataJsonValue = z.json();
export type MetadataPatch = Record<string, ValueSpec>;

export function metadataActionSchemaFor(mode: "rule" | "template", stepId: z.ZodOptional<z.ZodString>) {
  const patch = z.record(metadataKeySchema, valueSpecSchema).refine(values => mode === "template" || Object.keys(values).length > 0, "请添加至少一个元数据键");
  return z.object({ type: z.literal("metadata.set"), params: z.never().optional(), stepId, patch });
}
export function metadataFieldIssue(patch: MetadataPatch, event: HookEvent | "failed") {
  for (const [key, spec] of Object.entries(patch)) {
    const issue = valueSpecIssue(spec, event, "json");
    if (issue) return `${key} · ${issue}`;
  }
}
export function renderMetadataPatch(patch: MetadataPatch, event: HookEvent | "failed", facts: Facts): MetadataPatch {
  return Object.fromEntries(Object.entries(patch).map(([key, spec]) => {
    metadataKeySchema.parse(key);
    const value = metadataJsonValue.parse(resolveValueSpec(spec, event, facts, "json"));
    if (value === null && spec.kind !== "literal") throw new Error(`${key} 的字段值为 null。删除元数据需要显式选择删除。`);
    return [key, { kind: "literal" as const, value }];
  }));
}
