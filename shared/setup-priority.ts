import type { ActionTemplate } from "./action-templates";
import type { HookConfig, HookRule } from "./hook-actions";
import { explainRuleSample } from "./rule-explanation";

type SetupPriority = { kind: "unknown" | "clear" } | { kind: "shadowed" | "possible"; ruleId: string };
const knownSampleFields = new Set(["workspace.id", "outcome.kind", "agent.background"]);

/** Synthetic successful foreground turn in the chosen workspace; its provider and other facts are unknown. */
export function setupPriority(config: HookConfig, templates: readonly ActionTemplate[], first: HookRule, complete: boolean): SetupPriority {
  const workspaceId = first.workspaceIds?.[0];
  if (!complete || !workspaceId) return { kind: "unknown" };
  const earlier = config.hookRules.filter(rule => rule.enabled && rule.event === "completed" &&
    (!rule.workspaceIds || rule.workspaceIds.includes(workspaceId)));
  const syntheticFirst = { ...first, enabled: true };
  const preview = explainRuleSample({ ...config, hookRules: [...earlier, syntheticFirst] }, templates, "completed",
    { workspaceId, provider: "", error: { message: "" } }, { "agent.background": false });
  for (let index = 0; index < earlier.length; index++) {
    const rule = earlier[index];
    const row = preview.rows[index];
    if (row.status === "invalid") return { kind: "unknown" };
    // Missing sample values are not evidence that a runtime field is absent.
    if (!rule.providers.includes("*") || rule.tests?.some(group => group.some(test => !knownSampleFields.has(test.field)))) {
      return { kind: "possible", ruleId: rule.id };
    }
    if (row.status === "first") return { kind: "shadowed", ruleId: rule.id };
  }
  return preview.rows.at(-1)?.status === "first" ? { kind: "clear" } : { kind: "unknown" };
}
