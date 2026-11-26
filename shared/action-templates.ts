import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";
import { hookEvents, type HookEvent } from "./event-catalog";
import { hookActionSchemaFor, supportsAction, type HookAction, type Target } from "./hook-actions";

export const templateTimings: ("failed" | HookEvent)[] = ["failed", ...hookEvents];

const templateSchema = z.object({
  name: z.string().trim().min(1, "请填写模板名称").max(128),
  action: hookActionSchemaFor("template"),
}).superRefine(({ action }, ctx) => {
  if (!templateTimings.some(event => supportsAction(event, action))) {
    ctx.addIssue({ code: "custom", path: ["action"], message: "没有 Hook 同时支持此动作及所填事件字段" });
  }
});

export const templateLibrarySchema = z.object({ templates: z.array(templateSchema).default([]) }).superRefine(({ templates }, ctx) => {
  const names = new Set<string>();
  templates.forEach(({ name }, i) => {
    if (names.has(name)) ctx.addIssue({ code: "custom", path: ["templates", i, "name"], message: "模板名称已存在" });
    names.add(name);
  });
});
export type ActionTemplate = z.infer<typeof templateSchema>;
export const actionTemplates = defineSettings({ id: "action-templates", scope: "host", version: 1, schema: templateLibrarySchema });

export function copyTemplateAction(template: ActionTemplate, targets: Target[]): HookAction {
  const { stepId: _stepId, ...action } = template.action;
  if (action.type === "compact") return { type: "command", command: "compact" };
  if ("target" in action && !targets.some(t => t.id === action.target && t.kind === (action.type === "notify" ? "webhook" : "mcp"))) {
    return { ...action, target: "" };
  }
  return action;
}
