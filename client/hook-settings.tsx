import { useRef, useState } from "react";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Pressable, Text, View } from "react-native";
import { ConditionGroups, RuleForm, RuleInput } from "./rule-form";
import { RuleSelect, useCloseRuleMenu } from "./rule-select";
import { newStepId, explainRecoveryRules, type RuleSample } from "../shared/rules";
import { eventFields, failureFields, hookActions, hookMatches, hookSkipReason, renderActions, resolveFailure, supportsAction, newHookAction, type Target, type HookAction, type HookConfig, type HookRule } from "../shared/hook-actions";

import { isPresence, permissionBinding, testPredicate, timings, hookEvents, eventNames, eventActions, defaultTests, fieldKeys, fields, operators, comparisons, type Predicate, type HookEvent, type ActionKind, type Facts } from "../shared/event-catalog";

import { RuleActions } from "./rule-actions";
import { Field, Picker } from "./action-parameters";
import type { ActionTemplate } from "../shared/action-templates";

type Theme = PluginSurfaceProps["theme"];
export function ActionButton({ label, onPress, theme, disabled = false }: { label: string; onPress(): void; theme: Theme; disabled?: boolean }) {
  const closeMenu = useCloseRuleMenu();
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={() => { closeMenu(); onPress(); }} style={{ paddingHorizontal: 10, minHeight: 36, justifyContent: "center", borderWidth: 1, borderRadius: 6, borderColor: theme.colors.border, opacity: disabled ? 0.5 : 1 }}>
    <Text style={{ color: theme.colors.foreground }}>{label}</Text>
  </Pressable>;
}
export function DryRun({ config, sample, change, theme }: { config: HookConfig; sample: RuleSample; change(s: RuleSample): void; theme: Theme }) {
  const [event, setEvent] = useState<"failed" | HookEvent>("failed");
  const [extra, setExtra] = useState<Facts>({});
  const setFact = (key: string, input: string) => {
    const next = { ...extra };
    if (!input) delete next[key];
    else if (fields[key].boolean) next[key] = input === "true";
    else next[key] = fields[key].numeric ? Number(input) : input;
    setExtra(next);
  };
  const facts = { ...eventFields(sample), ...extra };
  const failed = event === "failed";
  const result = failed ? explainRecoveryRules(config.rules, sample) : undefined;
  const hook = !failed && config.hookRules.find(rule => hookMatches(rule, event, sample.provider, sample.workspaceId, facts, config.actionLists));
  let preview: string[] = [];
  try {
    const actions = result?.winner ? resolveFailure(result.winner, config.actionLists).actions : !failed && hook ? hookActions(hook, config.actionLists) : [];
    const rendered = renderActions(actions, failed ? failureFields(sample) : facts, event);
    const display = (a: typeof actions[number]) => "prompt" in a ? a.prompt : "text" in a ? a.text : a.type === "command" || a.type === "compact" ? "/compact" : JSON.stringify(actionPreview(a));
    preview = rendered.map((action, i) => `${i + 1}. ${display(action) !== display(actions[i]) ? display(actions[i]) + " → " : ""}${display(action)}`);
  } catch (e) { preview = [(e as Error).message]; }
  return <View style={{ gap: 8 }}>
    <TimingPicker label="试跑时机" value={event} choices={["failed", ...hookEvents]} theme={theme} change={v => { setEvent(v); setExtra({}); }} />
    {!failed && fieldKeys(event).filter(k => !["provider", "workspace.id", "agent.title"].includes(k)).map(k => {
      const field = fields[k];
      const label = field.label + (event === "resolved" && field.fromRequest ? "（来自原请求）" : field.derived ? "（派生值）" : "");
      return field.values
        ? <Picker key={k} label={label} value={String(extra[k] ?? "")} choices={["", ...field.values]} labels={{ "": "未提供" }} theme={theme} change={v => setFact(k, v)} />
        : <Field key={k} label={label} value={String(extra[k] ?? "")} onChange={v => setFact(k, v)} theme={theme} />;
    })}
    <Field label="Provider" value={sample.provider} onChange={provider => change({ ...sample, provider })} theme={theme} />
    <Field label="工作区 ID" value={sample.workspaceId ?? ""} onChange={workspaceId => change({ ...sample, workspaceId })} theme={theme} />
    <Field label="会话标题" value={sample.title ?? ""} onChange={title => change({ ...sample, title })} theme={theme} />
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


export function TimingPicker<Value extends HookEvent | "failed">({ label = "Hook 时机", value, choices, theme, change }: {
  label?: string; value: Value; choices: readonly Value[]; theme: Theme; change(value: Value): void;
}) {
  return <RuleSelect label={label} value={value} options={choices.map(id => ({ value: id, ...timings[id] }))} theme={theme} onSelect={change} />;
}

export function eventDraft(event: HookEvent, id: string, targets: Target[] = []): HookRule {
  return { id, enabled: false, event, providers: ["*"], tests: defaultTests(event),
    actions: [{ ...newHookAction(eventActions[event][0], targets), stepId: newStepId() }] };
}
export function switchEvent(rule: HookRule, event: HookEvent, config: HookConfig): HookRule {
  const valid = new Set(fieldKeys(event));
  const threshold = defaultTests(event)[0]?.[0];
  const tests = (rule.tests ?? []).map(group => group.filter(t => valid.has(t.field))).filter(group => group.length);
  if (threshold) {
    if (!tests.length) tests.push([threshold]);
    else for (const group of tests) if (!group.some(t => t.field === threshold.field && t.op === threshold.op)) group.push(threshold);
  }
  const actions = hookActions(rule, config.actionLists);
  if (actions.length && actions.every(action => supportsAction(event, action))) return { ...rule, event, tests };
  return { ...rule, event, tests, actionListId: undefined, actions: [{ ...newHookAction(eventActions[event][0], config.targets), stepId: newStepId() }] };
}
export function TargetEditor({ targets, theme, change }: { targets: Target[]; theme: Theme; change(targets: Target[]): void }) {
  const [open, setOpen] = useState(false);
  return <View style={{ gap: 8 }}>
    <ActionButton theme={theme} label={open ? "收起通知目标和 MCP 服务" : "管理通知目标和 MCP 服务"} onPress={() => setOpen(!open)} />
    {open && <>
      {targets.map((target, i) => {
        const patch = (update: Partial<Target>) => change(targets.map((old, index) => index === i ? { ...old, ...update } : old));
        return <View key={i} style={{ gap: 4 }}>
          <Picker label="目标种类" value={target.kind} choices={["webhook", "mcp"]} theme={theme} change={kind => patch({ kind: kind as Target["kind"] })} />
          <Field label="目标标识" value={target.id} theme={theme} onChange={id => patch({ id })} />
          <Field label="HTTP 地址" value={target.url} theme={theme} onChange={url => patch({ url })} />
          <ActionButton label="移除目标" theme={theme} onPress={() => change(targets.filter((_, index) => index !== i))} />
        </View>;
      })}
      <ActionButton label="登记目标" theme={theme} onPress={() => change([...targets, { kind: "webhook", id: "", url: "" }])} />
    </>}
  </View>;
}
export function EventForm({ rule, config, theme, compact, templates, change }: { templates: ActionTemplate[]; rule: HookRule; config: HookConfig; theme: Theme; compact: boolean; change(rule: HookRule): void }) {
  const patch = (update: Partial<HookRule>) => change({ ...rule, ...update });
  const groups = rule.tests ?? [];
  const blank = (): Predicate => ({ field: "provider", op: "equal", value: "" });
  const actions = hookActions(rule, config.actionLists);
  const setGroup = (i: number, group: Predicate[]) => patch({ tests: groups.map((g, n) => n === i ? group : g).filter(g => g.length) });
  const conditionText = (test: Predicate) => "$" + test.field + " " + test.op + (isPresence(test.op) ? "" : " " + JSON.stringify(test.value));
  const filters = [timings[rule.event].label];
  if (!rule.providers.includes("*")) filters.push("provider ∈ " + JSON.stringify(rule.providers));
  if (rule.workspaceIds) filters.push("workspace.id ∈ " + JSON.stringify(rule.workspaceIds));
  if (actions[0]?.type === "permission") filters.push(conditionText(permissionBinding.condition));
  if (groups.length) filters.push("(" + groups.map(group => group.map(conditionText).join(" AND ")).join(" OR ") + ")");
  const actionTypes = actions.map(a => a.type === "compact" ? "command" : a.type).join(" → ");
  return <RuleForm theme={theme} id={rule.id} enabled={rule.enabled} workspaceIds={rule.workspaceIds}
    onId={id => patch({ id })} onEnabled={enabled => patch({ enabled })} onScope={workspaceIds => patch({ workspaceIds })}
    providerScope={rule.providers.join(",") !== "*" && <Field label="Provider 范围" value={rule.providers.join(",")}
      onChange={value => patch({ providers: value.split(",").map(p => p.trim()) })} theme={theme} />}
    expression={"[" + filters.join(" AND ") + "] -> " + (actionTypes || "请选择动作")}
    conditions={<ConditionGroups groups={groups} theme={theme} compact={compact} maxGroups={32} allowEmpty
      onAddGroup={() => patch({ tests: [...groups, [blank()]] })}
      onAddCondition={i => setGroup(i, [...groups[i], blank()])}
      onDelete={(i, j) => setGroup(i, groups[i].filter((_, index) => index !== j))}
      controls={(test, i, j) => {
        const update = (next: Predicate) => setGroup(i, groups[i].map((old, n) => n === j ? next : old));
        const field = <RuleSelect label="字段" value={test.field} options={fieldKeys(rule.event).map(value => ({ value, label: fields[value].label }))} theme={theme}
          onSelect={field => update({ field, op: operators(field)[0], value: fields[field].values?.[0] ?? "" })} />;
        const options = operators(test.field).map(value => ({ value, label: value + " · " + comparisons[value] }));
        const operator = <RuleSelect label="运算符" value={test.op} displayValue={test.op} options={options} theme={theme}
          onSelect={op => update({ ...test, op, value: isPresence(op) ? "" : test.value || fields[test.field].values?.[0] || "" })} />;
        const values = fields[test.field].values;
        const target = isPresence(test.op) ? null : values
          ? <Picker label="条件值" value={test.value} choices={values} theme={theme} change={value => update({ ...test, value })} />
          : <RuleInput label="条件值" value={test.value} onChange={value => update({ ...test, value })} theme={theme} />;
        return { field, operator, target, validationMessage: !isPresence(test.op) && !test.value.trim() ? "请输入目标值" : undefined };
      }} />}
    actionTitle="然后按顺序执行" actions={<RuleActions actions={actions} event={rule.event} theme={theme} compact={compact}
      templates={templates} targets={config.targets ?? []} change={actions => patch({ actions, actionListId: undefined })} />} />;
}
export function HookEditor({ config, theme, compact, templates, change }: { templates: ActionTemplate[]; config: HookConfig; theme: Theme; compact: boolean; change(patch: Partial<HookConfig>): void }) {
  const [editing, setEditing] = useState<number | null>(null);
  // Retain all timings while this rule is being edited, including shared-list bindings.
  const drafts = useRef(new Map<HookEvent, HookRule>());
  const scoped = config.hookRules.filter(rule => {
    if (rule.event !== "permission" || hookActions(rule, config.actionLists)[0]?.type !== "permission") return false;
    return !rule.tests?.length || rule.tests.some(group => fields["request.kind"].values!.some(kind =>
      kind !== "tool" && group.every(test => !["request.kind", "tool.name"].includes(test.field) ||
        testPredicate(test, { "request.kind": kind }, "permission"))));
  });
  return <View style={{ gap: 10 }}>
    {!!scoped.length && <Text style={{ color: theme.colors.foregroundMuted }}>仅在工具请求时应答的规则：{scoped.map(rule => rule.id).join("、")}。其他请求继续匹配后续规则。</Text>}
    <TargetEditor targets={config.targets ?? []} theme={theme} change={targets => change({targets})} />
    {config.hookRules.map((rule,i) => <View key={i} style={{ gap: 6, paddingVertical: 6, borderTopWidth: 1, borderColor: theme.colors.border }}>
      <ActionButton theme={theme} label={rule.id + " · " + eventNames[rule.event]} onPress={() => { drafts.current.clear(); setEditing(editing === i ? null : i); }} />
      {editing === i && <>
        <TimingPicker value={rule.event} choices={hookEvents} theme={theme}
          change={value => {
            drafts.current.set(rule.event, rule);
            const next = drafts.current.get(value) ?? switchEvent(rule, value, config);
            change({ hookRules: config.hookRules.map((r, n) => i === n ? next : r) });
          }} />
        <EventForm templates={templates} compact={compact} config={config} rule={rule} theme={theme} change={next => change({hookRules:config.hookRules.map((old,n)=>i===n?next:old)})} />
        <ActionButton label="上移" disabled={i===0} theme={theme} onPress={() => {
          const list=[...config.hookRules]; [list[i-1],list[i]]=[list[i],list[i-1]]; change({hookRules:list}); setEditing(i-1);
        }} />
        <ActionButton label="删除规则" theme={theme} onPress={() => {change({hookRules: config.hookRules.filter((_,n)=>i!==n)}); setEditing(null);}} />
      </>}
    </View>)}
  </View>;
}
