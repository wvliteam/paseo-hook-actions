import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { hookRuleSchema } from "./hook-actions";
import { uniqueRuleId } from "./rule-presets";
import { newStepId } from "./rules";

export const setupHealthRpc = defineRpc({
  name: "setup.health",
  input: z.object({}),
  output: z.discriminatedUnion("effective", [
    z.object({ effective: z.literal("ready"), enabled: z.boolean() }),
    z.object({ effective: z.literal("unavailable") }),
  ]),
});

export const firstRuleText = "首次规则：本轮成功完成。";
export function firstNoteRule(workspaceId: string, reservedIds: Iterable<string>, text = firstRuleText) {
  return hookRuleSchema.parse({
    id: uniqueRuleId("first-workspace-note", reservedIds),
    enabled: false, event: "completed", providers: ["*"], workspaceIds: [workspaceId],
    actions: [{ type: "note", text, stepId: newStepId() }],
  });
}
