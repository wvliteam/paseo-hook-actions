import { useI18n } from "./i18n";
import { ConditionGroups, RuleForm, RuleStringListInput } from "./rule-form";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { RuleSelect } from "./rule-select";
import { Text, View } from "react-native";
import { conditionSchema, FIELD_OPTIONS, failureOperators, type RuleCondition } from "../shared/conditions";
import { ruleExpression, type RecoveryAction, type RecoveryRule } from "../shared/rules";

import { RuleActions } from "./rule-actions";
import type { ActionTemplate } from "../shared/action-templates";
import { PredicateInput } from "./predicate-input";
import { canonicalPredicate, fieldForKey, fieldKeys, isPresence } from "../shared/event-catalog";
import { EventFieldPicker } from "./event-field-picker";
import { useContext, type ReactNode } from "react";
import { PendingRuleInputContext, removePendingCondition } from "./modal-dirty-guard";
import type { Target } from "../shared/hook-actions";
import { operatorChoice } from "./select-copy";
import { editableFailureConditions, editFailureActions } from "./rule-legacy-edit";

type Props = {
  templates: ActionTemplate[]; targets: Target[];
  rule: RecoveryRule;
  idError?: string;
  actionBinding: ReactNode;
  onChange(update: Partial<RecoveryRule>): void;
  disabled: boolean;
  theme: PluginSurfaceProps["theme"];
  compact?: boolean;
};
export function RuleBuilder({ rule, idError, templates, targets, actionBinding, onChange, disabled, theme, compact = false }: Props) {
  const { tx, locale, builtin } = useI18n();
  const colors = theme.colors;
  const pendingInputs = useContext(PendingRuleInputContext);
  const groups = editableFailureConditions(rule);
  const setGroups = (conditions: RuleCondition[][]) => onChange({ conditions, providers: ["*"], trigger: { errorCodes: [], messageContains: [] } });
  const setCondition = (groupIndex: number, index: number, update: Partial<RuleCondition>) =>
    setGroups(groups.map((group, g) => g === groupIndex ? group.map((condition, i) => i === index ? canonicalPredicate({ ...condition, ...update }) : condition) : group));
  const addAndCondition = (groupIndex: number) =>
    setGroups(groups.map((group, g) => g === groupIndex ? [...group, { field: "error.message", op: "contains", value: "" }] : group));
  const addOrGroup = () =>
    setGroups([...groups, [{ field: "error.message", op: "contains", value: "" }]]);

  const setActions = (actions: RecoveryAction[]) => onChange(editFailureActions(rule, actions));
  return <RuleForm displayName={rule.displayName} description={rule.description} onDetails={onChange}
    id={rule.id} idError={builtin(idError || "")} enabled={rule.enabled} workspaceIds={rule.workspaceIds} theme={theme} disabled={disabled}
    onId={id => onChange({ id })} onEnabled={enabled => onChange({ enabled })} onScope={workspaceIds => onChange({ workspaceIds })}
    expression={ruleExpression({ ...rule, conditions: groups })} conditions={<>
      {!rule.conditions && <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{tx("已将旧规则显示为等价条件；修改后保存为新规则格式。")}</Text>}
      <ConditionGroups groups={groups} compact={compact} theme={theme} disabled={disabled} maxGroups={256}
        onAddGroup={addOrGroup} onAddCondition={addAndCondition}
        onDelete={(group, index) => {
          removePendingCondition(pendingInputs, "failed", group, index, groups[group].length === 1);
          setGroups(groups.map((old, g) => g === group ? old.filter((_, i) => i !== index) : old).filter(old => old.length));
        }}
        controls={(condition, groupIndex, conditionIndex) => {
          const validation = conditionSchema.safeParse(condition);
          const firstIssue = validation.success ? undefined : validation.error.issues[0];
          const validationMessage = firstIssue ? firstIssue.code === "too_small" ? tx("请输入目标值") : firstIssue.message : "";
          const field = <EventFieldPicker wrapSelectedValue scope={["condition", "failed", groupIndex, conditionIndex]} label={tx("字段")} value={condition.field} event="failed" options={[...FIELD_OPTIONS, ...fieldKeys("failed").filter(key=>!FIELD_OPTIONS.some(option=>option.value===key)).map(value=>({value,label:fieldForKey(value)?.label ?? value}))]} disabled={disabled} theme={theme} onSelect={field => {
            const ops = failureOperators(field);
            const op = ops.some(o => o.value === condition.op) ? condition.op : ops[0].value;
            const options = fieldForKey(field)?.values;
            const value = isPresence(op) ? null : op === "in" ? options?.slice(0, 1) ??
              (Array.isArray(condition.value) ? condition.value : [typeof condition.value === "string" ? condition.value : ""]) :
              options?.[0] ?? (typeof condition.value === "string" ? condition.value : "");
            setCondition(groupIndex, conditionIndex, { field, op, value });
          }} />;
          const operator = <RuleSelect wrapSelectedValue label={tx("比较方式")} value={condition.op} options={failureOperators(condition.field).map(option => operatorChoice(condition.field, option.value, "failed", locale))}
            disabled={disabled} theme={theme} onSelect={op => {
              const currentValues = fieldForKey(condition.field)?.values;
              const value = isPresence(op) ? null : op === "in"
                ? Array.isArray(condition.value) ? condition.value : [String(condition.value ?? currentValues?.[0] ?? "")]
                : Array.isArray(condition.value) ? condition.value[0] : condition.value ?? currentValues?.[0] ?? "";
              setCondition(groupIndex, conditionIndex, { op, value });
            }} />;
          const target = isPresence(condition.op) ? null : condition.op === "in" && !fieldForKey(condition.field)?.values
            ? <RuleStringListInput label={tx("候选值")} values={Array.isArray(condition.value) ? condition.value : []} disabled={disabled} theme={theme}
              onChange={value => setCondition(groupIndex, conditionIndex, { value })} />
            : <PredicateInput label={tx("值")} test={condition} disabled={disabled} theme={theme}
              change={next => setCondition(groupIndex, conditionIndex, next)} />;
          return { field, operator, target, validationMessage };
        }} />
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{tx("等于区分大小写，包含忽略大小写；悬停比较方式或点击说明可查看匹配规则。")}</Text>
    </>} actionTitle={tx("执行步骤")} actions={<>
      {actionBinding}
      <RuleActions event="failed" actions={rule.actions} targets={targets}
      templates={templates} theme={theme} disabled={disabled} compact={compact}
      change={actions => {
        if (actions.every((a): a is RecoveryAction => a.type === "command" || a.type === "compact" || a.type === "continue" ||
          a.type === "prompt" || a.type === "note" || a.type === "notify" || a.type === "metadata.set")) setActions(actions);
      }} />
    </>} />;
}
