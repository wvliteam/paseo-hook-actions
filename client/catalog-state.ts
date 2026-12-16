import type { SettingsState } from "@getpaseo/plugin/client";
import type { z } from "zod";

type Wire = z.ZodType<Record<string, unknown>>;
export type UnavailableEntry = { collection: string; key: string; version: number; original?: Record<string, unknown> };

export function reservedShortcutEditIssue(unavailable: readonly UnavailableEntry[], previous: { action: unknown }, next?: { action: unknown }) {
  const unknownRecovery = unavailable.some(entry => ["rules", "hookRules", "actionLists"].includes(entry.collection));
  if (unknownRecovery && (!next || JSON.stringify(previous.action) !== JSON.stringify(next.action))) {
    return "无法核对全部动作依赖，暂不能删除动作或更改其定义。";
  }
}

export function catalogState<S extends z.ZodType>(state: SettingsState<Wire>, project: (raw: Record<string, unknown>) => {
  values: z.output<S>; frozen?: number; supportedVersion: number; unavailable: UnavailableEntry[];
  serialize(values: z.output<S>): Record<string, unknown>;
}): SettingsState<S> & { notice?: string; unavailable?: readonly UnavailableEntry[]; protectedActionListIds?: readonly string[] } {
  if (state.status !== "ready") return { ...state, save: async () => false };
  const view = project(state.values);
  if (view.frozen) return {
    ...state, status: "invalid",
    error: `目录版本 v${view.frozen} 超出本插件支持的 v${view.supportedVersion}，配置已保留，需升级插件才能执行或修改。`,
    save: async () => false,
  };
  const notice = view.unavailable.map(x => x.key + " · v" + x.version).join("、");
  const protectedActionListIds = [...new Set(view.unavailable.flatMap(entry => {
    const id = entry.original?.actionListId;
    return (entry.collection === "rules" || entry.collection === "hookRules") && typeof id === "string" ? [id] : [];
  }))];
  return { ...state, values: view.values, unavailable: view.unavailable, protectedActionListIds, notice: notice ? "已保留以下不兼容配置，升级插件后可使用：" + notice : undefined,
    save: (values, revision) => state.save(view.serialize(values), revision) };
}
