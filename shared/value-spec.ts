import { z } from "zod";
import { fieldDefinition, fieldForKey, readField, type Facts, type HookEvent } from "./event-catalog";

type Event = HookEvent | "failed";
export type ValueType = "string" | "number" | "boolean" | "json";

const fieldId = z.string().min(1).max(256);
const fieldPart = z.strictObject({ kind: z.literal("field"), fieldId });
const textPart = z.strictObject({ kind: z.literal("text"), value: z.string().max(4000) });
export const valueSpecSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("literal"), value: z.json() }),
  fieldPart,
  z.strictObject({ kind: z.literal("template"), parts: z.array(z.discriminatedUnion("kind", [textPart, fieldPart])).max(256) }),
]);
export type ValueSpec = z.infer<typeof valueSpecSchema>;

export function templateSpec(text: string): Extract<ValueSpec, { kind: "template" }> {
  const parts: Extract<ValueSpec, { kind: "template" }>["parts"] = [];
  let cursor = 0;
  for (const match of text.matchAll(/\{\{([^{}]*)\}\}/g)) {
    if (match.index > cursor) parts.push({ kind: "text", value: text.slice(cursor, match.index) });
    parts.push({ kind: "field", fieldId: match[1] });
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) parts.push({ kind: "text", value: text.slice(cursor) });
  return { kind: "template", parts };
}

export function templateText(spec: Extract<ValueSpec, { kind: "template" }>) {
  return spec.parts.map(part => part.kind === "text" ? part.value : "{{" + part.fieldId + "}}").join("");
}

export function parameterFieldMatches(key: string, expected: ValueType) {
  const field = fieldForKey(key);
  if (!field) return false;
  return expected === "json" || (field.valueType === "enum" ? "string" : field.valueType) === expected;
}

export function valueSpecIssue(spec: ValueSpec, event: Event, expected: ValueType): string | undefined {
  if (spec.kind === "literal") {
    if (expected !== "json" && typeof spec.value !== expected) return "固定值类型应为 " + expected;
    return;
  }
  if (spec.kind === "template" && expected !== "string" && expected !== "json") return "该参数不接受文本模板";
  const parts = spec.kind === "field" ? [spec] : spec.parts;
  for (const part of parts) {
    if (part.kind !== "field") continue;
    if (!fieldDefinition(event, part.fieldId, "parameter")) return "此事件不支持字段 " + part.fieldId;
    if (spec.kind === "field" && !parameterFieldMatches(part.fieldId, expected)) return "字段 " + part.fieldId + " 的类型与参数不兼容";
  }
}

export function resolveValueSpec(spec: ValueSpec, event: Event, facts: Facts, expected: ValueType) {
  const issue = valueSpecIssue(spec, event, expected);
  if (issue) throw new Error(issue);
  if (spec.kind === "literal") return spec.value;
  const read = (key: string) => {
    const result = readField(event, key, facts, "parameter");
    if (result.status === "missing") throw new Error("缺少字段 " + key);
    if (result.status !== "value") throw new Error("字段 " + key + (result.status === "unavailable" ? " 不可用" : " 值无效"));
    return result.value;
  };
  if (spec.kind === "field") {
    const value = read(spec.fieldId);
    if (expected !== "json" && typeof value !== expected) throw new Error("字段 " + spec.fieldId + " 的值与参数类型不兼容");
    return value;
  }
  return spec.parts.map(part => {
    if (part.kind === "text") return part.value;
    const value = read(part.fieldId);
    if (value === null) throw new Error("缺少字段 " + part.fieldId + " 的模板值");
    if (part.fieldId === "wait.minutes" && typeof value === "number") return String(Number(value.toFixed(1)));
    return typeof value === "object" ? JSON.stringify(value) : String(value);
  }).join("");
}

const parameterTypes: Record<string, Record<string, ValueType>> = {
  note: { text: "string" }, notify: { text: "string", maxPerHour: "number" },
  workspaceTitle: { text: "string" }, workspaceWarning: { text: "string" },
  worktreeSet: { value: "string" },
  instruction: { text: "string" }, prompt: { prompt: "string" }, continue: { prompt: "string" },
  env: { value: "string" }, permission: { reason: "string" },
};
export function parameterType(type: string, key: string) {
  const types = parameterTypes[type];
  return types && Object.hasOwn(types, key) ? types[key] : undefined;
}
export const parameterBindings = z.record(z.string().min(1).max(32), valueSpecSchema).optional();
type AuthoringAction = {type: string; params?: Record<string, ValueSpec>; substitute?: boolean; decision?: string; option?: string; reason?: string; optionDenyReason?: string};
export function authoredParameterIssue(action: AuthoringAction, mode: "rule" | "template") {
  const values = action as Record<string, unknown>;
  for (const [key, spec] of Object.entries(action.params ?? {})) {
    const type = parameterType(action.type, key);
    if (!type) return "不支持绑定参数 " + key;
    if (spec.kind === "template" && type !== "string") return "参数 " + key + " 不接受文本模板";
    if (spec.kind === "literal") {
      if (typeof spec.value !== type) return "参数 " + key + " 的固定值类型应为 " + type;
      if (key === "maxPerHour" && (typeof spec.value !== "number" || !Number.isInteger(spec.value) || spec.value < 1)) return "通知次数需要正整数";
      if (typeof spec.value === "string" && spec.value.length > (key === "reason" ? 1000 : 4000)) return "参数 " + key + " 过长";
    }
    if ((key === "text" || key === "prompt") && action.substitute) return "同一个参数只能设置一个值来源";
  }
  let textKey: "prompt" | "text" | "value" | undefined;
  if (action.type === "worktreeSet") textKey = "value";
  else if (parameterType(action.type, "prompt")) textKey = "prompt";
  else if (parameterType(action.type, "text")) textKey = "text";
  if (textKey) {
    const spec = action.params?.[textKey];
    let literal: unknown = values[textKey];
    if (spec?.kind === "literal") literal = spec.value;
    if (spec?.kind === "field") literal = undefined;
    if (spec?.kind === "template") literal = spec.parts.some(part => part.kind === "field") ? undefined : templateText(spec);
    if (typeof literal === "string") {
      if (mode === "rule" && !literal.trim()) {
        return textKey === "value" ? "请填写 Worktree 选项值" : "请填写动作文本";
      }
      if (textKey === "prompt" && literal.trim().startsWith("/")) return "提示不能是斜杠命令";
    }
  }
  if (action.type === "permission") {
    if (action.decision !== "option" && action.optionDenyReason !== undefined) return "只有指定选项应答可以保留旧选项拒绝理由";
    if (action.decision !== "deny" && (action.reason !== undefined || action.params?.reason)) return "只有拒绝应答可以填写理由";
    if (action.decision !== "option" && action.option !== undefined) return "只有指定选项应答可以填写选项 ID";
    if (mode === "rule" && action.decision === "option" && !action.option?.trim()) return "请填写请求选项 ID";
  }
}

function object(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }
export function migrateLegacyParameters(values: unknown): unknown {
  if (!object(values) || values.definitionVersion !== undefined) return values;
  function migrateAction(value: unknown) {
    if (!object(value) || value.type !== "permission" || value.definitionVersion !== undefined) return value;
    const copy = { ...value };
    if (copy.decision !== "option") delete copy.option;
    // Older option rules attached reason when the selected provider option resolved to deny.
    if (copy.decision === "option" && typeof copy.reason === "string") copy.optionDenyReason = copy.reason;
    if (copy.decision !== "deny") delete copy.reason;
    return copy;
  }
  function migrateRow(row: unknown) {
    if (!object(row) || row.definitionVersion !== undefined) return row;
    if (Array.isArray(row.actions)) return { ...row, actions: row.actions.map(migrateAction) };
    if ("action" in row) return { ...row, action: migrateAction(row.action) };
    return row;
  }
  const copy = { ...values };
  for (const key of ["rules", "hookRules", "actionLists", "templates"]) {
    const rows = values[key];
    if (Array.isArray(rows)) copy[key] = rows.map(migrateRow);
  }
  return copy;
}
