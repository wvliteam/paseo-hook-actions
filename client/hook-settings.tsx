import { useI18n } from "./i18n";
import { useEffect, useRef, useState } from "react";
import { useWorkspaces, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Text, View } from "react-native";
import { ConditionGroups, RuleCard, RuleForm, RuleInput } from "./rule-form";
import { SegmentedControl, StatusPill, UiButton } from "./ui-primitives";
import { RuleSelect } from "./rule-select";
import { isCompactAction, newStepId, explainRecoveryRules, type RuleSample } from "../shared/rules";
import { customFieldKeysFromConfig, eventFields, failureFields, hookActions, hookMatches, hookSkipReason, renderActions, resolveFailure, newHookAction, type Target, type HookAction, type HookConfig, type HookRule } from "../shared/hook-actions";
import { parseProviderScope } from "./hook-editor-state";

import { isPresence, permissionBinding, timings, hookEvents, eventActions, defaultTests, fieldForKey, fieldKeys, operators, type Predicate, type HookEvent, type Facts } from "../shared/event-catalog";

import { conditionIssue, draftActions, hookDraftIssues, missingThreshold } from "./hook-draft";
import { PredicateInput } from "./predicate-input";
import { canonicalPredicate, conditionValueIssue } from "../shared/event-catalog";
import { RuleActions } from "./rule-actions";
import { Field, Picker } from "./action-parameters";
import type { ActionTemplate } from "../shared/action-templates";

import { EventFieldPicker } from "./event-field-picker";
import { TargetConnectionEditor } from "./target-connection-editor";
import { ActionListBinding } from "./action-list-binding";
import { PERMISSION_FIELDS_VERSION } from "../shared/event-projection";
import { canonicalType, needsWorkspace, isModelAction } from "../shared/action-bindings";
import { enumChoice, fieldChoice, operatorChoice, timingChoice } from "./select-copy";

type Theme = PluginSurfaceProps["theme"];
export function ActionButton(props: { label: string; onPress(): void; theme: Theme; disabled?: boolean; selected?: boolean }) {
  return <UiButton {...props} minHeight={36} />;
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
const PRIMARY_DRY_RUN_FIELDS = new Set([
  "request.kind", "tool.name", "request.command", "resolution",
  "wait.minutes", "context.percent", "tool.failures", "cancel.reason", "recovery.reason", "archive.time",
]);

export function DryRun({ config, sample, change, theme }: { config: HookConfig; sample: RuleSample; change(s: RuleSample): void; theme: Theme }) {
  const { tx, locale, builtin } = useI18n();
  const [event, setEvent] = useState<"failed" | HookEvent>("failed");
  const [extra, setExtra] = useState<Facts>({});
  const [showMoreFields, setShowMoreFields] = useState(false);
  const workspaces = useWorkspaces();
  const setFact = (key: string, input: string) => {
    const field = fieldForKey(key);
    if (!field) return;
    const next = { ...extra };
    if (!input) delete next[key];
    else if (field.boolean) next[key] = input === "true";
    else next[key] = field.numeric ? Number(input) : sampleText(input, field.nullable);
    setExtra(next);
  };
  const facts = { ...eventFields(sample), "$requestFieldsVersion": PERMISSION_FIELDS_VERSION, ...(["completed", "failed", "canceled"].includes(event) ? { "outcome.kind": event } : {}), ...extra };
  const failed = event === "failed";
  const result = failed ? explainRecoveryRules(config.rules, sample, { ...failureFields(sample), ...extra }) : undefined;
  const multiFire = event === "slowTurn" || event === "slowRequest";
  const matchedHooks = failed ? [] : config.hookRules.filter(rule => hookMatches(rule, event, sample.provider, sample.workspaceId, facts, config.actionLists));
  const firingHooks = multiFire ? matchedHooks : matchedHooks.slice(0, 1);
  let preview: string[] = [];
  try {
    const display = (a: HookAction) => "prompt" in a ? a.prompt : "text" in a ? a.text : isCompactAction(a) ? "/compact" : JSON.stringify(actionPreview(a));
    if (failed) {
      const actions = result?.winner ? resolveFailure(result.winner, config.actionLists).actions : [];
      const rendered = renderActions(actions, { ...failureFields(sample), ...extra }, event);
      preview = rendered.map((action, i) => `${i + 1}. ${display(action) !== display(actions[i]) ? display(actions[i]) + " → " : ""}${display(action)}`);
    } else {
      preview = firingHooks.flatMap(rule => {
        const actions = hookActions(rule, config.actionLists);
        const rendered = renderActions(actions, facts, event);
        const prefix = firingHooks.length > 1 ? `[${rule.id}] ` : "";
        return rendered.map((action, i) => `${prefix}${i + 1}. ${display(action) !== display(actions[i]) ? display(actions[i]) + " → " : ""}${display(action)}`);
      });
    }
  } catch (e) { preview = [(e as Error).message]; }
  const extraKeys = [...new Set([...fieldKeys(event), ...customFieldKeysFromConfig(config)])]
    .filter(k => !["provider", "workspace.id", "agent.title", "outcome.kind", "error.code", "outcome.error.code", "error.message"].includes(k));
  const primaryExtraKeys = extraKeys.filter(k => PRIMARY_DRY_RUN_FIELDS.has(k) || k.startsWith("metadata.custom."));
  const secondaryExtraKeys = extraKeys.filter(k => !PRIMARY_DRY_RUN_FIELDS.has(k) && !k.startsWith("metadata.custom."));
  const renderExtraField = (k: string) => {
    const field = fieldForKey(k);
    if (!field) return null;
    const label = fieldChoice(k, event, locale).label + (event === "resolved" && field.fromRequest ? tx("（来自原请求）") : field.source === "derived" ? tx("（派生值）") : "");
    return field.values
      ? <Picker key={k} label={label} value={String(extra[k] ?? "")} choices={["", ...field.values]} choice={value => enumChoice(k, value, locale)} theme={theme} change={v => setFact(k, v)} />
      : <Field key={k} label={label} value={displaySample(extra[k], field.nullable)} onChange={v => setFact(k, v)} theme={theme} />;
  };
  return <View style={{ gap: 8 }}>
    <TimingPicker label={tx("预览时机")} value={event} choices={["failed", ...hookEvents]} theme={theme} change={v => { setEvent(v); setExtra({}); setShowMoreFields(false); }} />
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("仅预览匹配结果和参数，不执行动作。字段留空表示未提供；输入")}{'""'} {tx("表示空字符串，可为空的字段可输入 null。")}</Text>
    <Field label={tx("会话引擎")} value={sample.provider} onChange={provider => change({ ...sample, provider })} theme={theme} />
    {workspaces.length > 0 && <RuleSelect label={tx("快速选择工作区")} value={workspaces.some(w => w.id === sample.workspaceId) ? (sample.workspaceId ?? "") : ""}
      options={[{ value: "", label: tx("不限 / 手动填写工作区 ID") }, ...workspaces.map(w => ({ value: w.id, label: w.id }))]} theme={theme}
      onSelect={id => change({ ...sample, workspaceId: id || undefined })} />}
    <Field label={tx("工作区 ID")} value={displaySample(sample.workspaceId, true)} onChange={input => change({ ...sample, workspaceId: sampleText(input, true) })} theme={theme} />
    <Field label={tx("会话标题")} value={displaySample(sample.title, true)} onChange={input => change({ ...sample, title: sampleText(input, true) })} theme={theme} />
    {failed && <><Field label={tx("错误码")} value={sample.error.code ?? ""} onChange={code => change({ ...sample, error: { ...sample.error, code } })} theme={theme} />
      <Field label={tx("错误文本")} value={sample.error.message} onChange={message => change({ ...sample, error: { ...sample.error, message } })} theme={theme} /></>}
    {primaryExtraKeys.map(renderExtraField)}
    {secondaryExtraKeys.length > 0 && <View style={{ flexDirection: "row" }}>
      <ActionButton theme={theme} label={showMoreFields ? tx("收起更多事件字段") : tx("展开更多事件字段（{{p0}}）", { p0: secondaryExtraKeys.length })} onPress={() => setShowMoreFields(v => !v)} />
    </View>}
    {showMoreFields && secondaryExtraKeys.map(renderExtraField)}
    <RuleCard theme={theme}>
      <Text style={{ color: theme.colors.foreground, fontSize: 12.5, fontWeight: "600" }}>{tx("规则评估结果")}</Text>
      {failed ? (
        result?.rows.length ? result.rows.map(row => {
          const hit = result.winner?.id === row.id;
          return (
            <View key={row.id} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6, paddingTop: 4 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 140 }}>
                <StatusPill label={builtin(row.outcome || "")} color={hit ? theme.colors.statusSuccess : theme.colors.foregroundMuted} muted={!hit} theme={theme} />
                <Text style={{ color: theme.colors.foreground, fontSize: 12.5, fontWeight: hit ? "600" : "500" }}>{row.id}</Text>
              </View>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{builtin(row.reason || "")}</Text>
            </View>
          );
        }) : <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("暂无失败规则")}</Text>
      ) : (
        config.hookRules.length ? config.hookRules.map(rule => {
          const skip = hookSkipReason(rule, event, sample.provider, sample.workspaceId, facts, config.actionLists);
          const fired = !skip && firingHooks.includes(rule);
          const statusLabel = skip ?? (fired ? (multiFire ? tx("到期触发") : tx("首条命中")) : tx("匹配，优先级较低"));
          const toneColor = fired ? theme.colors.statusSuccess : !skip ? theme.colors.statusWarning : theme.colors.foregroundMuted;
          return (
            <View key={rule.id} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6, paddingTop: 4 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 140 }}>
                <StatusPill label={statusLabel} color={toneColor} muted={!!skip} theme={theme} />
                <Text style={{ color: theme.colors.foreground, fontSize: 12.5, fontWeight: fired ? "600" : "500" }}>{rule.id}</Text>
              </View>
            </View>
          );
        }) : <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("暂无事件规则")}</Text>
      )}
    </RuleCard>
    <View style={{ gap: 6, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11.5, fontWeight: "600" }}>{tx("渲染后动作预览")}</Text>
      <Text selectable style={{ color: theme.colors.foreground, fontFamily: "monospace", fontSize: 12, lineHeight: 18 }}>{preview.join("\n") || tx("无匹配动作")}</Text>
    </View>
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("执行时检查会话状态、来源、可用命令和预算。")}</Text>
  </View>;
}

function actionPreview(a: HookAction) { return a.type === "env" ? { type: a.type, key: a.key } : a; }

// Lifecycle names and qualifiers follow https://paseo.sh/docs/plugins/hooks.
// The five plugin-derived events use their existing rule IDs.


export function TimingPicker<Value extends HookEvent | "failed">({ label, value, choices, theme, change }: {
  label?: string; value: Value; choices: readonly Value[]; theme: Theme; change(value: Value): void;
}) {
  const { tx, locale, builtin } = useI18n();
  return <View style={{ gap: 6 }}>
    <RuleSelect label={label ?? tx("触发时机")} value={value} options={choices.map(choice => timingChoice(choice, locale))} theme={theme} onSelect={change} />
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{tx(timings[value].description)}</Text>
  </View>;
}

export function eventDraft(event: HookEvent, id: string, targets: Target[] = []): HookRule {
  return { id, enabled: false, event, providers: ["*"], tests: defaultTests(event),
    actions: [{ ...newHookAction(eventActions[event][0], targets), stepId: newStepId() }] };
}
export function TargetEditor({ targets, theme, change, expanded = false }: { expanded?: boolean; targets: Target[]; theme: Theme; change(targets: Target[]): void }) {
  const { tx, locale, builtin } = useI18n();
  const [open, setOpen] = useState(false);
  return <View style={{ gap: 10 }}>
    {!expanded && <ActionButton theme={theme} label={open ? tx("收起通知目标和 MCP 服务") : tx("管理通知目标和 MCP 服务")} onPress={() => setOpen(!open)} />}
    {(open || expanded) && <>
      {!targets.length && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>{tx("尚未登记通知目标或 MCP 服务，点击下方按钮添加。")}</Text>}
      {targets.map((target, i) => {
        const patch = (update: Partial<Target>) => change(targets.map((old, index) => index === i ? { ...old, ...update } : old));
        return <RuleCard key={i} theme={theme}>
          <View style={{ gap: 4 }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("目标种类")}</Text>
            <SegmentedControl label={tx("目标种类")} value={target.kind} options={[{ value: "webhook", label: "Webhook" }, { value: "mcp", label: "MCP" }]} theme={theme} onValueChange={kind => patch({ kind, transport:undefined, command:undefined, args:undefined, env:undefined, method:undefined, body:undefined, bodyFormat:undefined, timeoutMs:undefined, alwaysLoad:undefined })} />
          </View>
          <Field label={tx("目标标识")} value={target.id} theme={theme} onChange={id => patch({ id })} />
          <TargetConnectionEditor target={target} theme={theme} change={patch} />
          <View style={{ flexDirection: "row" }}>
            <ActionButton label={tx("移除目标")} theme={theme} onPress={() => change(targets.filter((_, index) => index !== i))} />
          </View>
        </RuleCard>;
      })}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <ActionButton label={tx("登记目标")} theme={theme} onPress={() => change([...targets, { kind: "webhook", id: "", url: "" }])} />
        <ActionButton label={tx("登记 MCP 服务")} theme={theme} onPress={() => change([...targets, { kind: "mcp", id: "", transport: "http", url: "" }])} />
      </View>
    </>}
  </View>;
}
function sameStringArray(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

export function EventForm({ rule, config, theme, compact, templates, reservedRuleIds = [], currentHookIndex, change }: {
  templates: ActionTemplate[];
  rule: HookRule;
  config: HookConfig;
  theme: Theme;
  compact: boolean;
  reservedRuleIds?: readonly string[];
  currentHookIndex?: number;
  change(rule: HookRule): void;
}) {
  const { tx, locale, builtin } = useI18n();
  const patch = (update: Partial<HookRule>) => change({ ...rule, ...update });
  const [providerText, setProviderText] = useState(() => rule.providers.join(", "));
  const lastRuleIdRef = useRef(rule.id);
  const emittedIdRef = useRef<string | null>(null);
  const emittedProvidersRef = useRef<readonly string[] | null>(null);
  useEffect(() => {
    const externalIdChange = rule.id !== lastRuleIdRef.current && rule.id !== emittedIdRef.current;
    lastRuleIdRef.current = rule.id;
    emittedIdRef.current = null;
    const emittedProviders = emittedProvidersRef.current;
    emittedProvidersRef.current = null;
    if (externalIdChange || (emittedProviders !== rule.providers && !sameStringArray(parseProviderScope(providerText), rule.providers))) {
      setProviderText(rule.providers.join(", "));
    }
  }, [rule.id, rule.providers]);
  const groups = rule.tests ?? [];
  const blank = (): Predicate => ({ field: "provider", op: "equal", value: "" });
  const actions = draftActions(rule, config.actionLists);
  const issues = hookDraftIssues(rule, config.actionLists, {
    rules: config.rules,
    hookRules: config.hookRules,
    reservedRuleIds,
    currentHookIndex,
  });
  const required = defaultTests(rule.event)[0]?.[0];
  const needsThreshold = required && (!groups.length || groups.some(group => missingThreshold(group, required)));
  const setGroup = (i: number, group: Predicate[]) => patch({ tests: groups.map((g, n) => n === i ? group : g).filter(g => g.length) });
  const conditionText = (test: Predicate) => "$" + test.field + " " + test.op + (isPresence(test.op) ? "" : " " + JSON.stringify(test.value));
  const filters = [timings[rule.event].label];
  if (!rule.providers.includes("*")) filters.push("provider ∈ " + JSON.stringify(rule.providers));
  if (rule.workspaceIds) filters.push("workspace.id ∈ " + JSON.stringify(rule.workspaceIds));
  if (actions.some(a => a.type === "permission")) filters.push(conditionText(permissionBinding.condition));
  if (groups.length) filters.push("(" + groups.map(group => group.map(conditionText).join(" AND ")).join(" OR ") + ")");
  const actionTypes = actions.map(a => canonicalType(a)).join(" → ");
  return <RuleForm displayName={rule.displayName} description={rule.description} onDetails={patch}
    theme={theme} id={rule.id} idError={issues.idIssue} enabled={rule.enabled} workspaceIds={rule.workspaceIds}
    scopeRequired={actions.some(action => needsWorkspace(rule.event, action))}
    onId={id => { emittedIdRef.current = id; patch({ id }); }} onEnabled={enabled => patch({ enabled })} onScope={workspaceIds => patch({ workspaceIds })}
    providerScope={<View style={{ minWidth: 0, gap: 4 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("会话引擎范围")}</Text>
      <RuleInput label={tx("会话引擎范围")} value={providerText} placeholder={tx("例如 * 或 codex, claude")} invalid={!rule.providers.length} theme={theme}
        onChange={value => {
          setProviderText(value);
          const providers = parseProviderScope(value);
          emittedProvidersRef.current = providers;
          patch({ providers });
        }} />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("多个会话引擎用逗号分隔；填写 * 表示匹配全部引擎。")}</Text>
    </View>}
    expression={"[" + filters.join(" AND ") + "] -> " + (actionTypes || tx("请选择动作"))}
    conditions={<><ConditionGroups groups={groups} theme={theme} compact={compact} maxGroups={32} allowEmpty
      onAddGroup={() => patch({ tests: [...groups, [blank()]] })}
      onAddCondition={i => setGroup(i, [...groups[i], blank()])}
      onDelete={(i, j) => setGroup(i, groups[i].filter((_, index) => index !== j))}
      controls={(test, i, j) => {
        const update = (next: Predicate) => setGroup(i, groups[i].map((old, n) => n === j ? canonicalPredicate(next) : old));
        const field = <EventFieldPicker label={tx("字段")} value={test.field} event={rule.event} options={fieldKeys(rule.event).map(value => ({ value, label: fieldForKey(value)?.label ?? value }))} theme={theme}
          onSelect={field => update({ field, op: operators(field)[0], value: fieldForKey(field)?.values?.[0] ?? "" })} />;
        const options = operators(test.field).map(value => operatorChoice(test.field, value, rule.event, locale));
        const operator = <RuleSelect label={tx("比较方式")} value={test.op} options={options} theme={theme}
          onSelect={op => {
            const currentValues = fieldForKey(test.field)?.values;
            const nextVal = isPresence(op) ? "" : op === "in"
              ? Array.isArray(test.value) ? test.value : [String(test.value || currentValues?.[0] || "")]
              : Array.isArray(test.value) ? test.value[0] : (test.value === "" || test.value === undefined || test.value === null) ? (currentValues?.[0] ?? "") : test.value;
            update({ ...test, op, value: nextVal });
          }} />;
        const target = isPresence(test.op) ? null : <PredicateInput test={test} theme={theme} change={update} />;
        const issue = conditionIssue(rule.event, test) ?? conditionValueIssue(test);
        return { field, operator, target, validationMessage: issue && builtin(issue) };
      }} />
      {needsThreshold && <ActionButton label={tx("补上默认阈值")} theme={theme} onPress={() => {
        patch({ tests: groups.length ? groups.map(group => missingThreshold(group, required) ? [...group, { ...required }] : group) : [[required]] });
      }} />}</>}
    actionTitle={tx("执行步骤")} actions={<>
      <ActionListBinding rule={rule} lists={config.actionLists} templates={templates} targets={config.targets ?? []} theme={theme} change={change} />
      {rule.event === "completed" && actions.some(isModelAction) && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("模型动作需用 /hook-input 发起任务，并指定工作区。")}</Text>}
      {actions.some(action => action.type === "permission") && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("固定条件：请求类型为工具（request.kind = tool）；应答只能放在最后一步。")}</Text>}
      {rule.event === "contextHigh" && actions.some(isModelAction) && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("上下文阈值压缩必须单独执行，此规则只能包含一个步骤。")}</Text>}
      {rule.actionListId && <Text style={{ color: theme.colors.foregroundMuted }}>{tx("共享动作链")}{rule.actionListId} {tx("· 更换或调整步骤会复制该链到当前规则。")}</Text>}
      {!!issues.form.length && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>{issues.form.map(builtin).join("\n")}</Text>}
      <RuleActions actions={actions} event={rule.event} theme={theme} compact={compact}
      templates={templates} targets={config.targets ?? []} change={actions => patch({ actions, actionListId: undefined })} /></>} />;
}
