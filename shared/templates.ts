import { DEFAULT_RECOVERY_RULES, editableActions, type RecoveryRule, type RuleSample } from "./rules";

export type Template = "codex-limit" | "upstream";

export function ruleFromTemplate(template: Template, existing: { id: string }[]) {
  const isLimit = template === "codex-limit";
  const base = isLimit ? "codex-turn-limit" : "temporary-upstream";
  let id = base;
  for (let n = 2; existing.some(rule => rule.id === id); n++) id = base + "-" + n;
  const rule: RecoveryRule = isLimit ? { ...structuredClone(DEFAULT_RECOVERY_RULES[0]), id, actions: editableActions(DEFAULT_RECOVERY_RULES[0].actions) } : {
    id, enabled: false, providers: ["codex"], trigger: { errorCodes: [], messageContains: [] },
    conditions: [[{ field: "provider", op: "equal", value: "codex" }, { field: "error.code", op: "equal", value: "upstream_busy" }]],
    actions: [{ type: "continue", prompt: "请接续刚才因上游服务中断的任务。" }],
  };
  const sample: RuleSample = { provider: "codex", error: { code: isLimit ? "session_turn_limit_exceeded" : "upstream_busy", message: "" } };
  return { rule, sample };
}
