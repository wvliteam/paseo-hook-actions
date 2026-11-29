import { useRef, useState } from "react";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Pressable, Text, View } from "react-native";
import { ConditionGroups, RuleCard, RuleForm, RuleInput } from "./rule-form";
import { SegmentedControl } from "./ui-primitives";
import { RuleSelect, useCloseRuleMenu } from "./rule-select";
import { newStepId, explainRecoveryRules, type RuleSample } from "../shared/rules";
import { eventFields, failureFields, hookActions, hookMatches, hookSkipReason, renderActions, resolveFailure, supportsAction, newHookAction, type Target, type HookAction, type HookConfig, type HookRule } from "../shared/hook-actions";

import { isPresence, permissionBinding, testPredicate, timings, hookEvents, eventNames, eventActions, defaultTests, fieldKeys, fields, operators, type Predicate, type HookEvent, type ActionKind, type Facts } from "../shared/event-catalog";

import { conditionIssue, draftActions, hookDraftIssues, missingThreshold } from "./hook-draft";
import { PredicateInput } from "./predicate-input";
import { canonicalPredicate, conditionValueIssue } from "../shared/event-catalog";
import { RuleActions } from "./rule-actions";
import { Field, Picker } from "./action-parameters";
import type { ActionTemplate } from "../shared/action-templates";

import { withAlpha } from "./ui-primitives";
import { EventFieldPicker } from "./event-field-picker";
import { TargetConnectionEditor } from "./target-connection-editor";
import { PERMISSION_FIELDS_VERSION } from "../shared/event-projection";
import { needsWorkspace, isModelAction } from "../shared/action-bindings";
import { enumChoice, fieldChoice, operatorChoice, timingChoice } from "./select-copy";

type Theme = PluginSurfaceProps["theme"];
export function ActionButton({ label, onPress, theme, disabled = false }: { label: string; onPress(): void; theme: Theme; disabled?: boolean }) {
  const closeMenu = useCloseRuleMenu();
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={() => { closeMenu(); onPress(); }}
    style={state => {
      const hovered = "hovered" in state && Boolean((state as { hovered?: boolean }).hovered);
      return {
        paddingHorizontal: 12,
        minHeight: 36,
        justifyContent: "center",
        borderWidth: 1,
        borderRadius: 8,
        borderColor: hovered && !disabled ? withAlpha(theme.colors.foregroundMuted, 0.45) : theme.colors.border,
        backgroundColor: state.pressed ? theme.colors.surface2 : hovered ? theme.colors.surface1 : theme.colors.surface0,
        opacity: disabled ? 0.45 : 1,
      };
    }}>
    <Text style={{ color: theme.colors.foreground, fontSize: 12.5, fontWeight: "500" }}>{label}</Text>
  </Pressable>;
}
function sampleText(input: string, nullable?: boolean) {
  if (!input) return undefined;
  if (input === '""') return "";
  if (nullable && input === "null") return null;
  if (nullable && input === '"null"') return "null";
  return input;
}
function displaySample(value: Facts[string], nullable?: boolean) {
  if (value === undefined) return "";
  if (value === "") return '""';
  if (nullable && value === "null") return '"null"';
  return String(value);
}
export function DryRun({ config, sample, change, theme }: { config: HookConfig; sample: RuleSample; change(s: RuleSample): void; theme: Theme }) {
  const [event, setEvent] = useState<"failed" | HookEvent>("failed");
  const [extra, setExtra] = useState<Facts>({});
  const setFact = (key: string, input: string) => {
    const next = { ...extra };
    if (!input) delete next[key];
    else if (fields[key].boolean) next[key] = input === "true";
    else next[key] = fields[key].numeric ? Number(input) : sampleText(input, fields[key].nullable);
    setExtra(next);
  };
  const facts = { ...eventFields(sample), "$requestFieldsVersion": PERMISSION_FIELDS_VERSION, ...(["completed", "failed", "canceled"].includes(event) ? { "outcome.kind": event } : {}), ...extra };
  const failed = event === "failed";
  const result = failed ? explainRecoveryRules(config.rules, sample, { ...failureFields(sample), ...extra }) : undefined;
  const hook = !failed && config.hookRules.find(rule => hookMatches(rule, event, sample.provider, sample.workspaceId, facts, config.actionLists));
  let preview: string[] = [];
  try {
    const actions = result?.winner ? resolveFailure(result.winner, config.actionLists).actions : !failed && hook ? hookActions(hook, config.actionLists) : [];
    const rendered = renderActions(actions, failed ? { ...failureFields(sample), ...extra } : facts, event);
    const display = (a: typeof actions[number]) => "prompt" in a ? a.prompt : "text" in a ? a.text : a.type === "command" || a.type === "compact" ? "/compact" : JSON.stringify(actionPreview(a));
    preview = rendered.map((action, i) => `${i + 1}. ${display(action) !== display(actions[i]) ? display(actions[i]) + " → " : ""}${display(action)}`);
  } catch (e) { preview = [(e as Error).message]; }
  return <View style={{ gap: 8 }}>
    <TimingPicker label="预览时机" value={event} choices={["failed", ...hookEvents]} theme={theme} change={v => { setEvent(v); setExtra({}); }} />
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>仅预览匹配结果和参数，不执行动作。字段留空表示未提供；输入 {'""'} 表示空字符串，可为空的字段可输入 null。</Text>
    {fieldKeys(event).filter(k => !["provider", "workspace.id", "agent.title", "outcome.kind", "error.code", "outcome.error.code", "error.message"].includes(k)).map(k => {
      const field = fields[k];
      const label = fieldChoice(k, event).label + (event === "resolved" && field.fromRequest ? "（来自原请求）" : field.source === "derived" ? "（派生值）" : "");
      return field.values
        ? <Picker key={k} label={label} value={String(extra[k] ?? "")} choices={["", ...field.values]} choice={value => enumChoice(k, value)} theme={theme} change={v => setFact(k, v)} />
        : <Field key={k} label={label} value={displaySample(extra[k], field.nullable)} onChange={v => setFact(k, v)} theme={theme} />;
    })}
    <Field label="会话引擎" value={sample.provider} onChange={provider => change({ ...sample, provider })} theme={theme} />
    <Field label="工作区 ID" value={displaySample(sample.workspaceId, true)} onChange={input => change({ ...sample, workspaceId: sampleText(input, true) })} theme={theme} />
    <Field label="会话标题" value={displaySample(sample.title, true)} onChange={input => change({ ...sample, title: sampleText(input, true) })} theme={theme} />
    {failed && <><Field label="错误码" value={sample.error.code ?? ""} onChange={code => change({ ...sample, error: { ...sample.error, code } })} theme={theme} />
      <Field label="错误文本" value={sample.error.message} onChange={message => change({ ...sample, error: { ...sample.error, message } })} theme={theme} /></>}
    {failed ? result?.rows.map(row => <Text key={row.id} style={{ color: theme.colors.foreground }}>{row.id} · {row.outcome} · {row.reason}</Text>) :
      config.hookRules.map(rule => {
        const reason = hookSkipReason(rule, event, sample.provider, sample.workspaceId, facts, config.actionLists) ?? (rule === hook ? "首条命中" : "匹配，优先级较低");
        return <Text key={rule.id} style={{ color: theme.colors.foreground }}>{rule.id} · {reason}</Text>;
      })}
    <Text selectable style={{ color: theme.colors.foreground }}>{preview.join("\n") || "无匹配动作"}</Text>
    <Text style={{ color: theme.colors.foregroundMuted }}>执行时检查会话状态、来源、可用命令和预算。</Text>
  </View>;
}

function actionPreview(a: HookAction) { return a.type === "env" ? { type: a.type, key: a.key } : a; }

// Lifecycle names and qualifiers follow https://paseo.sh/docs/plugins/hooks.
// The five plugin-derived events use their existing rule IDs.


export function TimingPicker<Value extends HookEvent | "failed">({ label = "触发时机", value, choices, theme, change }: {
  label?: string; value: Value; choices: readonly Value[]; theme: Theme; change(value: Value): void;
}) {
  return <View style={{ gap: 6 }}>
    <RuleSelect label={label} value={value} options={choices.map(timingChoice)} theme={theme} onSelect={change} />
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{timings[value].description}</Text>
  </View>;
}

export function eventDraft(event: HookEvent, id: string, targets: Target[] = []): HookRule {
  return { id, enabled: false, event, providers: ["*"], tests: defaultTests(event),
    actions: [{ ...newHookAction(eventActions[event][0], targets), stepId: newStepId() }] };
}
export function TargetEditor({ targets, theme, change, expanded = false }: { expanded?: boolean; targets: Target[]; theme: Theme; change(targets: Target[]): void }) {
  const [open, setOpen] = useState(false);
  return <View style={{ gap: 10 }}>
    {!expanded && <ActionButton theme={theme} label={open ? "收起通知目标和 MCP 服务" : "管理通知目标和 MCP 服务"} onPress={() => setOpen(!open)} />}
    {(open || expanded) && <>
      {!targets.length && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>尚未登记通知目标或 MCP 服务，点击下方按钮添加。</Text>}
      {targets.map((target, i) => {
        const patch = (update: Partial<Target>) => change(targets.map((old, index) => index === i ? { ...old, ...update } : old));
        return <RuleCard key={i} theme={theme}>
          <View style={{ gap: 4 }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>目标种类</Text>
            <SegmentedControl label="目标种类" value={target.kind} options={[{ value: "webhook", label: "Webhook" }, { value: "mcp", label: "MCP" }]} theme={theme} onValueChange={kind => patch({ kind, transport:undefined, command:undefined, args:undefined, env:undefined, method:undefined, body:undefined, timeoutMs:undefined, alwaysLoad:undefined })} />
          </View>
          <Field label="目标标识" value={target.id} theme={theme} onChange={id => patch({ id })} />
          <TargetConnectionEditor target={target} theme={theme} change={patch} />
          <View style={{ flexDirection: "row" }}>
            <ActionButton label="移除目标" theme={theme} onPress={() => change(targets.filter((_, index) => index !== i))} />
          </View>
        </RuleCard>;
      })}
      <View style={{ flexDirection: "row" }}>
        <ActionButton label="登记目标" theme={theme} onPress={() => change([...targets, { kind: "webhook", id: "", url: "" }])} />
      </View>
    </>}
  </View>;
}
export function EventForm({ rule, config, theme, compact, templates, change }: { templates: ActionTemplate[]; rule: HookRule; config: HookConfig; theme: Theme; compact: boolean; change(rule: HookRule): void }) {
  const patch = (update: Partial<HookRule>) => change({ ...rule, ...update });
  const groups = rule.tests ?? [];
  const blank = (): Predicate => ({ field: "provider", op: "equal", value: "" });
  const actions = draftActions(rule, config.actionLists);
  const issues = hookDraftIssues(rule, config.actionLists);
  const required = defaultTests(rule.event)[0]?.[0];
  const needsThreshold = required && (!groups.length || groups.some(group => missingThreshold(group, required)));
  const setGroup = (i: number, group: Predicate[]) => patch({ tests: groups.map((g, n) => n === i ? group : g).filter(g => g.length) });
  const conditionText = (test: Predicate) => "$" + test.field + " " + test.op + (isPresence(test.op) ? "" : " " + JSON.stringify(test.value));
  const filters = [timings[rule.event].label];
  if (!rule.providers.includes("*")) filters.push("provider ∈ " + JSON.stringify(rule.providers));
  if (rule.workspaceIds) filters.push("workspace.id ∈ " + JSON.stringify(rule.workspaceIds));
  if (actions.some(a => a.type === "permission")) filters.push(conditionText(permissionBinding.condition));
  if (groups.length) filters.push("(" + groups.map(group => group.map(conditionText).join(" AND ")).join(" OR ") + ")");
  const actionTypes = actions.map(a => a.type === "compact" ? "command" : a.type).join(" → ");
  return <RuleForm theme={theme} id={rule.id} enabled={rule.enabled} workspaceIds={rule.workspaceIds}
    scopeRequired={actions.some(action => needsWorkspace(rule.event, action))}
    onId={id => patch({ id })} onEnabled={enabled => patch({ enabled })} onScope={workspaceIds => patch({ workspaceIds })}
    providerScope={rule.providers.join(",") !== "*" && <Field label="会话引擎范围" value={rule.providers.join(",")}
      onChange={value => patch({ providers: value.split(",").map(p => p.trim()) })} theme={theme} />}
    expression={"[" + filters.join(" AND ") + "] -> " + (actionTypes || "请选择动作")}
    conditions={<><ConditionGroups groups={groups} theme={theme} compact={compact} maxGroups={32} allowEmpty
      onAddGroup={() => patch({ tests: [...groups, [blank()]] })}
      onAddCondition={i => setGroup(i, [...groups[i], blank()])}
      onDelete={(i, j) => setGroup(i, groups[i].filter((_, index) => index !== j))}
      controls={(test, i, j) => {
        const update = (next: Predicate) => setGroup(i, groups[i].map((old, n) => n === j ? canonicalPredicate(next) : old));
        const field = <EventFieldPicker label="字段" value={test.field} event={rule.event} options={fieldKeys(rule.event).map(value => ({ value, label: fields[value].label }))} theme={theme}
          onSelect={field => update({ field, op: operators(field)[0], value: fields[field].values?.[0] ?? "" })} />;
        const options = operators(test.field).map(value => operatorChoice(test.field, value, rule.event));
        const operator = <RuleSelect label="比较方式" value={test.op} options={options} theme={theme}
          onSelect={op => update({ ...test, op, value: isPresence(op) ? "" : op === "in"
            ? Array.isArray(test.value) ? test.value : [String(test.value || fields[test.field]?.values?.[0] || "")]
            : Array.isArray(test.value) ? test.value[0] : test.value ?? "" })} />;
        const target = isPresence(test.op) ? null : <PredicateInput test={test} theme={theme} change={update} />;
        return { field, operator, target, validationMessage: conditionIssue(rule.event, test) ?? conditionValueIssue(test) };
      }} />
      {needsThreshold && <ActionButton label="补上默认阈值" theme={theme} onPress={() => {
        patch({ tests: groups.length ? groups.map(group => missingThreshold(group, required) ? [...group, { ...required }] : group) : [[required]] });
      }} />}</>}
    actionTitle="执行步骤" actions={<>
      {rule.event === "completed" && actions.some(isModelAction) && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>模型动作需用 /hook-input 发起任务，并指定工作区。</Text>}
      {actions.some(action => action.type === "permission") && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>固定条件：请求类型为工具（request.kind = tool）；应答只能放在最后一步。</Text>}
      {rule.event === "contextHigh" && actions.some(isModelAction) && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>上下文阈值压缩必须单独执行，此规则只能包含一个步骤。</Text>}
      {rule.actionListId && <Text style={{ color: theme.colors.foregroundMuted }}>共享动作链 {rule.actionListId} · 更换或调整步骤会复制该链到当前规则。</Text>}
      {!!issues.form.length && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>{issues.form.join("\n")}</Text>}
      <RuleActions actions={actions} event={rule.event} theme={theme} compact={compact}
      templates={templates} targets={config.targets ?? []} change={actions => patch({ actions, actionListId: undefined })} /></>} />;
}
export function HookEditor({ config, theme, compact, templates, change }: { templates: ActionTemplate[]; config: HookConfig; theme: Theme; compact: boolean; change(patch: Partial<HookConfig>): void }) {
  const [editing, setEditing] = useState<number | null>(null);
  // Retain all timings while this rule is being edited, including shared-list bindings.
  const drafts = useRef(new WeakMap<HookRule, Map<HookEvent, HookRule>>());
  const scoped = config.hookRules.filter(rule => {
    if (rule.event !== "permission" || !hookActions(rule, config.actionLists).some(a => a.type === "permission")) return false;
    return !rule.tests?.length || rule.tests.some(group => fields["request.kind"].values!.some(kind =>
      kind !== "tool" && group.every(test => !["request.kind", "tool.name"].includes(test.field) ||
        testPredicate(test, { "request.kind": kind }, "permission"))));
  });
  return <View style={{ gap: 10 }}>
    {!!scoped.length && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>仅在工具请求时应答的规则：{scoped.map(rule => rule.id).join("、")}。其他请求继续匹配后续规则。</Text>}
    {!config.hookRules.length && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>暂无其他事件规则。返回后点击“新增规则”，选择触发时机即可创建。</Text>}
    {config.hookRules.map((rule,i) => {
      const timingsDraft = drafts.current.get(rule) ?? new Map<HookEvent, HookRule>();
      const edit = (next: HookRule) => {
        drafts.current.delete(rule); drafts.current.set(next, timingsDraft);
        change({ hookRules: config.hookRules.map((old, n) => i === n ? next : old) });
      };
      return <View key={i} style={{ gap: 6, paddingVertical: 6, borderTopWidth: 1, borderColor: theme.colors.border }}>
      <ActionButton theme={theme} label={rule.id + " · " + eventNames[rule.event]} onPress={() => setEditing(editing === i ? null : i)} />
      {editing !== i && hookDraftIssues(rule, config.actionLists).all.map(issue => <Text key={issue} accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>{issue}</Text>)}
      {editing === i && <>
        <TimingPicker value={rule.event} choices={hookEvents} theme={theme}
          change={value => {
            timingsDraft.set(rule.event, rule);
            const next = timingsDraft.get(value) ?? { ...rule, event: value };
            edit(next);
          }} />
        <EventForm templates={templates} compact={compact} config={config} rule={rule} theme={theme} change={edit} />
        <ActionButton label="上移" disabled={i===0} theme={theme} onPress={() => {
          const list=[...config.hookRules]; [list[i-1],list[i]]=[list[i],list[i-1]]; change({hookRules:list}); setEditing(i-1);
        }} />
        <ActionButton label="删除规则" theme={theme} onPress={() => {change({hookRules: config.hookRules.filter((_,n)=>i!==n)}); setEditing(null);}} />
      </>}
    </View>; })}
  </View>;
}
