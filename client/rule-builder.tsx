import { ConditionGroups, RuleForm, RuleInput } from "./rule-form";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { RuleSelect } from "./rule-select";
import { Text, View } from "react-native";
import { conditionSchema, FIELD_OPTIONS, OP_OPTIONS, type RuleCondition } from "../shared/conditions";
import { initialConditions, ruleExpression, type RecoveryAction, type RecoveryRule } from "../shared/rules";

import { RuleActions } from "./rule-actions";
import type { ActionTemplate } from "../shared/action-templates";
import type { Target } from "../shared/hook-actions";

type Props = {
  templates: ActionTemplate[]; targets: Target[];
  rule: RecoveryRule;
  onChange(update: Partial<RecoveryRule>): void;
  disabled: boolean;
  theme: PluginSurfaceProps["theme"];
  compact?: boolean;
};
export function RuleBuilder({ rule, templates, targets, onChange, disabled, theme, compact = false }: Props) {
  const colors = theme.colors;
  const groups = initialConditions(rule);
  const setGroups = (conditions: RuleCondition[][]) => onChange({ conditions, providers: ["*"], trigger: { errorCodes: [], messageContains: [] } });
  const setCondition = (groupIndex: number, index: number, update: Partial<RuleCondition>) =>
    setGroups(groups.map((group, g) => g === groupIndex ? group.map((condition, i) => i === index ? { ...condition, ...update } : condition) : group));
  const addAndCondition = (groupIndex: number) =>
    setGroups(groups.map((group, g) => g === groupIndex ? [...group, { field: "error.message", op: "contains", value: "" }] : group));
  const addOrGroup = () =>
    setGroups([...groups, [{ field: "error.message", op: "contains", value: "" }]]);

  const setActions = (actions: RecoveryAction[]) => onChange({ actions, ...(!rule.conditions ? { conditions: groups, providers: ["*"], trigger: { errorCodes: [], messageContains: [] } } : {}) });
  return <RuleForm id={rule.id} enabled={rule.enabled} workspaceIds={rule.workspaceIds} theme={theme} disabled={disabled}
    onId={id => onChange({ id })} onEnabled={enabled => onChange({ enabled })} onScope={workspaceIds => onChange({ workspaceIds })}
    expression={ruleExpression(rule)} conditions={<>
      {!rule.conditions && <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>已将旧规则显示为等价条件；修改后保存为新规则格式。</Text>}
      <ConditionGroups groups={groups} compact={compact} theme={theme} disabled={disabled} maxGroups={256}
        onAddGroup={addOrGroup} onAddCondition={addAndCondition}
        onDelete={(group, index) => setGroups(groups.map((old, g) => g === group ? old.filter((_, i) => i !== index) : old).filter(old => old.length))}
        controls={(condition, groupIndex, conditionIndex) => {
          const validation = conditionSchema.safeParse(condition);
          const firstIssue = validation.success ? undefined : validation.error.issues[0];
          const validationMessage = firstIssue ? firstIssue.code === "too_small" ? "请输入目标值" : firstIssue.message : "";
          const field = <RuleSelect label="字段" value={condition.field} options={FIELD_OPTIONS} disabled={disabled} theme={theme} onSelect={field => setCondition(groupIndex, conditionIndex, { field })} />;
          const operator = <RuleSelect label="运算符" value={condition.op} displayValue={condition.op} options={OP_OPTIONS} disabled={disabled} theme={theme} onSelect={op => setCondition(groupIndex, conditionIndex, { op })} />;
          const target = <RuleInput label="目标值" value={condition.value} onChange={value => setCondition(groupIndex, conditionIndex, { value })} disabled={disabled} theme={theme} />;
          return { field, operator, target, validationMessage };
        }} />
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>equal 区分大小写；contains 忽略大小写；wildcard 用 * 匹配；regex 使用 JS 正则。</Text>
    </>} actionTitle="然后按顺序执行" actions={<RuleActions event="failed" actions={rule.actions} targets={targets}
      templates={templates} theme={theme} disabled={disabled} compact={compact}
      change={actions => {
        if (actions.every((a): a is RecoveryAction => a.type === "command" || a.type === "compact" || a.type === "continue" ||
          a.type === "prompt" || a.type === "note" || a.type === "notify")) setActions(actions);
      }} />} />;
}
