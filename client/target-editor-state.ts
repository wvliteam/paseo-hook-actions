import type { Target } from "../shared/hook-actions";
import { webhookAllowsBody } from "../shared/targets";
import { serializeDirtySnapshot } from "./config-snapshot";

type TargetJsonField = "args" | "env" | "headers" | "body";
export type TargetRawFields = Partial<Record<TargetJsonField, string>>;
export type TargetRawEdit = { field: TargetJsonField; text: string | null };
type TargetDraftRow = { key: number; target: Target; rawFields: TargetRawFields };
export type TargetDraft = { rows: TargetDraftRow[]; nextKey: number };
export type TargetRegistration = {
  kind: Target["kind"];
  select(id: string): void;
};
export type TargetEdit = {
  draft: TargetDraft;
  initialSnapshot: string;
  destination: { mode: "save"; revision: string } | { mode: "stage"; registration?: TargetRegistration };
};

export function blankTarget(kind: Target["kind"]): Target {
  if (kind === "mcp") return { kind, id: "", transport: "http", url: "" };
  return { kind, id: "", url: "" };
}

export function createTargetDraft(targets: Target[]): TargetDraft {
  return { rows: targets.map((target, key) => ({ key, target, rawFields: {} })), nextKey: targets.length };
}

export function appendTargetDraft(draft: TargetDraft, target: Target): TargetDraft {
  return { rows: [...draft.rows, { key: draft.nextKey, target, rawFields: {} }], nextKey: draft.nextKey + 1 };
}

export function patchTargetDraft(draft: TargetDraft, key: number, patch: Partial<Target>, raw?: TargetRawEdit): TargetDraft {
  return { ...draft, rows: draft.rows.map(row => {
    if (row.key !== key) return row;
    const target = { ...row.target, ...patch };
    const rawFields = { ...row.rawFields };
    for (const field of ["args", "env", "headers", "body"] as const) {
      if (Object.hasOwn(patch, field)) delete rawFields[field];
    }
    if (raw?.text != null) rawFields[raw.field] = raw.text;
    if (target.kind === "mcp" && target.transport === "stdio") delete rawFields.headers;
    else {
      delete rawFields.args;
      delete rawFields.env;
    }
    if (target.kind !== "webhook" || target.bodyFormat === "text" || !webhookAllowsBody(target.method)) {
      delete rawFields.body;
    }
    return { key, target, rawFields };
  }) };
}

export function removeTargetDraft(draft: TargetDraft, key: number): TargetDraft {
  return { ...draft, rows: draft.rows.filter(row => row.key !== key) };
}

export function targetDraftSnapshot(draft: TargetDraft): string {
  // Temporary row identities and removed rows must not count as user edits.
  return serializeDirtySnapshot(draft.rows.map(({ target, rawFields }) => ({ target, rawFields })));
}
