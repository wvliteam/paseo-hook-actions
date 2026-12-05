import { useI18n } from "./i18n";
import { useEffect, useRef, useState } from "react";
import { useWorkspaces, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, TextInput, View } from "react-native";
import { ConditionGroups, RuleCard, RuleForm, RuleInput } from "./rule-form";
import { ActionStepPills, RuleStatusFilter } from "./rule-list-views";
import { isHovered, SegmentedControl, StatusPill, UiButton, withAlpha } from "./ui-primitives";
import { RuleSelect } from "./rule-select";
import { isCompactAction, newStepId, explainRecoveryRules, type RuleSample } from "../shared/rules";
import { customFieldKeysFromConfig, eventFields, failureFields, hookActions, hookMatches, hookSkipReason, renderActions, resolveFailure, newHookAction, type Target, type HookAction, type HookConfig, type HookRule } from "../shared/hook-actions";
import { deleteHookRuleEntry, duplicateHookRuleEntry, filterHookRulesForEditor, hookRuleUndoHint, MAX_HOOK_RULES, parseProviderScope, undoDeletedHookRule, type DeletedHookRuleEntry } from "./hook-editor-state";

import { isPresence, permissionBinding, testPredicate, timings, hookEvents, eventNames, eventActions, defaultTests, fieldForKey, fieldKeys, fields, operators, type Predicate, type HookEvent, type Facts } from "../shared/event-catalog";

import { conditionIssue, draftActions, hookDraftIssues, missingThreshold } from "./hook-draft";
import { PredicateInput } from "./predicate-input";
import { canonicalPredicate, conditionValueIssue } from "../shared/event-catalog";
import { RuleActions } from "./rule-actions";
import { actionLabels, Field, Picker } from "./action-parameters";
import { shortcutIdFor, type ActionTemplate } from "../shared/action-templates";
import { isRuleDragDisabled, moveRuleToIndex } from "./rule-order";
import { RuleOrderHandle, useRuleDrag } from "./rule-order-control";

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
    {failed ? result?.rows.map(row => <Text key={row.id} style={{ color: theme.colors.foreground }}>{row.id} · {builtin(row.outcome || "")} · {builtin(row.reason || "")}</Text>) :
      config.hookRules.map(rule => {
        const reason = hookSkipReason(rule, event, sample.provider, sample.workspaceId, facts, config.actionLists)
          ?? (firingHooks.includes(rule) ? (multiFire ? tx("到期触发") : tx("首条命中")) : tx("匹配，优先级较低"));
        return <Text key={rule.id} style={{ color: theme.colors.foreground }}>{rule.id} · {reason}</Text>;
      })}
    <Text selectable style={{ color: theme.colors.foreground }}>{preview.join("\n") || tx("无匹配动作")}</Text>
    <Text style={{ color: theme.colors.foregroundMuted }}>{tx("执行时检查会话状态、来源、可用命令和预算。")}</Text>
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
  return <RuleForm theme={theme} id={rule.id} idError={issues.idIssue} enabled={rule.enabled} workspaceIds={rule.workspaceIds}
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
export function HookEditor({ config, theme, compact, templates, reservedRuleIds = [], change }: { templates: ActionTemplate[]; config: HookConfig; theme: Theme; compact: boolean; reservedRuleIds?: readonly string[]; change(patch: Partial<HookConfig>): void }) {
  const { tx, locale, builtin } = useI18n();
  const [editing, setEditing] = useState<number | null>(null);
  const [orderingRuleId, setOrderingRuleId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [eventFilter, setEventFilter] = useState<string>("all");
  const [deletedRules, setDeletedRules] = useState<DeletedHookRuleEntry[]>([]);
  const lastDeleted = deletedRules.at(-1);
  const undoHint = hookRuleUndoHint(lastDeleted, config.hookRules, config.rules, reservedRuleIds);
  const undoDisabled = !!undoHint;
  const dismissLastDelete = () => setDeletedRules(current => current.slice(0, -1));
  const undoLastDelete = () => {
    const restored = undoDeletedHookRule(deletedRules, config.hookRules, config.rules, editing, reservedRuleIds);
    if (!restored) return;
    change({ hookRules: restored.hookRules });
    setDeletedRules(restored.deletedRules);
    setEditing(restored.nextEditing);
  };
  const deleteHookRule = (index: number) => {
    const result = deleteHookRuleEntry(config.hookRules, index, editing);
    if (!result) return;
    change({ hookRules: result.hookRules });
    setDeletedRules(current => [...current, result.deleted]);
    setEditing(result.nextEditing);
  };
  // Retain all timings while this rule is being edited, including shared-list bindings.
  const drafts = useRef(new WeakMap<HookRule, Map<HookEvent, HookRule>>());
  const moveHookRule = (id: string, targetIndex: number) => {
    const next = moveRuleToIndex(config.hookRules, id, targetIndex);
    if (next === config.hookRules) return;
    const editingId = editing !== null ? config.hookRules[editing]?.id : undefined;
    change({ hookRules: next });
    if (editingId) setEditing(next.findIndex(r => r.id === editingId));
  };
  const duplicateHookRule = (index: number) => {
    const duplicated = duplicateHookRuleEntry(config.hookRules, config.rules, index, statusFilter, reservedRuleIds);
    if (!duplicated) return;
    change({ hookRules: duplicated.hookRules });
    if (duplicated.nextStatusFilter !== statusFilter) setStatusFilter(duplicated.nextStatusFilter);
    setEditing(duplicated.nextEditing);
  };
  const activeEventFilter = eventFilter === "all" || config.hookRules.some(r => r.event === eventFilter) ? eventFilter : "all";
  const hasFilters = searchQuery.trim().length > 0 || statusFilter !== "all" || activeEventFilter !== "all";
  const visibleRows = filterHookRulesForEditor(config.hookRules, {
    searchQuery,
    statusFilter,
    eventFilter: activeEventFilter,
    editing,
  });
  const ruleDrag = useRuleDrag(
    visibleRows.map(({ rule }) => rule.id),
    isRuleDragDisabled({
      ruleCount: config.hookRules.length,
      hasFilters,
      blocked: editing !== null || orderingRuleId !== null,
    }),
    `${config.hookRules.length}:${editing ?? "none"}:${searchQuery}:${statusFilter}:${activeEventFilter}`,
    (id, targetId) => moveHookRule(id, config.hookRules.findIndex(rule => rule.id === targetId)),
  );
  const scoped = config.hookRules.filter(rule => {
    if (rule.event !== "permission" || !hookActions(rule, config.actionLists).some(a => a.type === "permission")) return false;
    return !rule.tests?.length || rule.tests.some(group => fields["request.kind"].values!.some(kind =>
      kind !== "tool" && group.every(test => !["request.kind", "tool.name"].includes(test.field) ||
        testPredicate(test, { "request.kind": kind }, "permission"))));
  });
  const actionStepNames = (rule: HookRule) => draftActions(rule, config.actionLists).map(action => {
    if (action.shortcutId) return templates.find(entry => shortcutIdFor(entry) === action.shortcutId)?.name ?? tx("失效的已保存动作");
    return isCompactAction(action) ? "/compact" : tx(actionLabels[canonicalType(action)]) ?? action.type;
  });
  const presentEvents = [...new Set(config.hookRules.map(r => r.event))];
  return <View style={{ gap: 10 }}>
    {!!scoped.length && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{tx("仅在工具请求时应答的规则：")}{scoped.map(rule => rule.id).join("、")}{tx("。其他请求继续匹配后续规则。")}</Text>}
    {config.hookRules.length > 0 && <View style={{ gap: 8 }}>
      <View style={{ flexDirection: compact ? "column" : "row", alignItems: compact ? "stretch" : "center", gap: 8 }}>
        <View style={{ flex: compact ? undefined : 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8, minHeight: 38, paddingHorizontal: 10, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8, backgroundColor: theme.colors.surface0 }}>
          <Icon name="Search" size={14} color={theme.colors.foregroundMuted} />
          <TextInput accessibilityLabel={tx("搜索事件规则")} value={searchQuery} onChangeText={setSearchQuery} placeholder={tx("搜索规则标识或触发时机…")} placeholderTextColor={theme.colors.foregroundMuted} style={{ flex: 1, minWidth: 0, paddingVertical: 5, color: theme.colors.foreground, fontSize: 13 }} />
          {!!searchQuery && <Pressable accessibilityRole="button" accessibilityLabel={tx("清空搜索")} onPress={() => setSearchQuery("")} style={{ padding: 4 }}>
            <Icon name="X" size={13} color={theme.colors.foregroundMuted} />
          </Pressable>}
        </View>
        <RuleStatusFilter value={statusFilter} disabled={false} theme={theme} onValueChange={setStatusFilter} />
      </View>
      {presentEvents.length > 1 && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {["all", ...presentEvents].map(ev => <ActionButton key={ev} theme={theme}
          label={(activeEventFilter === ev ? "✓ " : "") + (ev === "all" ? tx("全部时机") : tx(eventNames[ev as HookEvent]))}
          onPress={() => setEventFilter(ev)} />)}
      </View>}
    </View>}
    {lastDeleted && <View accessibilityRole="alert" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: 14, paddingVertical: 10, borderRadius: 9, borderWidth: 1, borderColor: withAlpha(theme.colors.accent, 0.3), backgroundColor: withAlpha(theme.colors.accent, 0.06) }}>
      <View style={{ flex: 1, minWidth: 160, gap: 3 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "500" }}>{tx("已从草稿移除规则“")}{lastDeleted.rule.id}”</Text>
        {!!undoHint && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{builtin(undoHint || "")}</Text>}
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Pressable accessibilityRole="button" accessibilityLabel={tx("撤销事件规则删除")} disabled={undoDisabled} accessibilityState={{ disabled: undoDisabled }} onPress={undoLastDelete}
          style={s => {
            const hovered = isHovered(s);
            return {
              minHeight: 32,
              justifyContent: "center",
              paddingHorizontal: 12,
              borderRadius: 8,
              backgroundColor: theme.colors.accent,
              opacity: undoDisabled ? 0.5 : s.pressed ? 0.85 : hovered ? 0.92 : 1,
            };
          }}>
          <Text style={{ color: theme.colors.accentForeground, fontSize: 12, fontWeight: "600" }}>{tx("撤销")}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={deletedRules.length > 1 ? tx("保留此次删除，查看上一条") : tx("关闭提示")} onPress={dismissLastDelete}
          style={({ pressed }) => ({ minWidth: 32, minHeight: 32, alignItems: "center", justifyContent: "center", borderRadius: 6, backgroundColor: pressed ? theme.colors.surface2 : "transparent" })}>
          {deletedRules.length > 1 ? <Text style={{ color: theme.colors.foreground, fontSize: 12 }}>{tx("保留删除，查看上一条")}</Text> : <Icon name="X" size={14} color={theme.colors.foregroundMuted} />}
        </Pressable>
      </View>
    </View>}
    {!config.hookRules.length && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>{tx("暂无其他事件规则。返回后点击“新增规则”，选择触发时机即可创建。")}</Text>}
    {config.hookRules.length > 0 && !visibleRows.length && <View style={{ gap: 8, paddingVertical: 12 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{tx("没有符合当前筛选条件的事件规则。")}</Text>
      <View style={{ flexDirection: "row" }}><ActionButton label={tx("清空筛选")} theme={theme} onPress={() => { setSearchQuery(""); setStatusFilter("all"); setEventFilter("all"); }} /></View>
    </View>}
    {visibleRows.map(({ rule, index: i }) => {
      const timingsDraft = drafts.current.get(rule) ?? new Map<HookEvent, HookRule>();
      const edit = (next: HookRule) => {
        drafts.current.delete(rule); drafts.current.set(next, timingsDraft);
        change({ hookRules: config.hookRules.map((old, n) => i === n ? next : old) });
      };
      const dragging = ruleDrag.drag?.id === rule.id;
      const dropMarker = ruleDrag.drag?.targetId === rule.id && !dragging ? <View pointerEvents="none"
        style={{ position: "absolute", left: 0, right: 0, height: 2, opacity: 0.9, backgroundColor: theme.colors.accent, ...(ruleDrag.drag.after ? { bottom: 0 } : { top: 0 }) }} /> : null;
      return <View key={rule.id || i} ref={node => ruleDrag.register(rule.id, node)} collapsable={false}
        style={[{ gap: 6, paddingVertical: 8, borderTopWidth: 1, borderColor: dragging ? theme.colors.accent : theme.colors.border, backgroundColor: theme.colors.surface0 }, ruleDrag.rowStyle(rule.id, theme)]}>
        <View style={{ flexDirection: "row", flexWrap: compact ? "wrap" : "nowrap", alignItems: "center", gap: 8 }}>
          <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: theme.colors.surface1, borderWidth: 1, borderColor: theme.colors.border }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600", fontVariant: ["tabular-nums"] }}>#{i + 1}</Text>
          </View>
          <View style={{ flex: 1, minWidth: 140 }}>
            <ActionButton theme={theme} label={rule.id + " · " + tx(eventNames[rule.event])} onPress={() => setEditing(editing === i ? null : i)} />
          </View>
          <StatusPill label={rule.enabled ? tx("已启用") : tx("已停用")} color={rule.enabled ? theme.colors.statusSuccess : theme.colors.foregroundMuted} muted={!rule.enabled} theme={theme} />
          <ActionButton theme={theme} label={rule.enabled ? tx("停用") : tx("启用")} onPress={() => edit({ ...rule, enabled: !rule.enabled })} />
          <ActionButton theme={theme} label={tx("复制")} disabled={config.hookRules.length >= MAX_HOOK_RULES} onPress={() => duplicateHookRule(i)} />
          <RuleOrderHandle id={rule.id} index={i} total={config.hookRules.length} theme={theme}
            disabled={config.hookRules.length < 2 || editing !== null} active={dragging}
            onChoosePosition={() => setOrderingRuleId(rule.id)} onStart={() => ruleDrag.start(rule.id)}
            onMove={ruleDrag.move} onEnd={ruleDrag.end} />
        </View>
        {editing !== i && <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, paddingLeft: 4 }}>
          <ActionStepPills steps={actionStepNames(rule)} theme={theme} muted={!rule.enabled} />
          {!!rule.workspaceIds?.length && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11.5 }}>{tx("限定")}{rule.workspaceIds.length} {tx("个工作区")}</Text>}
        </View>}
        {editing !== i && hookDraftIssues(rule, config.actionLists, {
          rules: config.rules,
          hookRules: config.hookRules,
          reservedRuleIds,
          currentHookIndex: i,
        }).all.map(issue => <Text key={builtin(issue || "")} accessibilityRole="alert" style={{ color: theme.colors.statusDanger }}>{builtin(issue || "")}</Text>)}
        {editing === i && <>
          <TimingPicker value={rule.event} choices={hookEvents} theme={theme}
            change={value => {
              timingsDraft.set(rule.event, rule);
              const next = timingsDraft.get(value) ?? { ...rule, event: value };
              edit(next);
            }} />
          <EventForm templates={templates} compact={compact} config={config} rule={rule} reservedRuleIds={reservedRuleIds} currentHookIndex={i} theme={theme} change={edit} />
          <View style={{ flexDirection: "row", gap: 8 }}>
            <ActionButton label={tx("删除规则")} theme={theme} onPress={() => deleteHookRule(i)} />
          </View>
        </>}
        {dropMarker}
      </View>;
    })}
    <Modal title={tx("调整事件规则顺序")} open={orderingRuleId !== null} onOpenChange={open => { if (!open) setOrderingRuleId(null); }}>
      <Modal.Content>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20, marginBottom: 6 }}>{tx("选择“")}{orderingRuleId}{tx("”在事件规则列表中的位置，应用并点击“保存规则”后生效。")}</Text>
        <View style={{ gap: 8 }}>
          {config.hookRules.map((rule, index) => {
            const current = rule.id === orderingRuleId;
            return <Pressable key={rule.id} accessibilityRole="button" accessibilityLabel={tx("移至优先级 {{p0}}", { p0: index + 1 })}
              accessibilityState={{ selected: current }} aria-selected={current}
              onPress={() => { if (orderingRuleId) moveHookRule(orderingRuleId, index); setOrderingRuleId(null); }}
              style={s => {
                const hovered = isHovered(s);
                return {
                  minHeight: 48, paddingHorizontal: 12, paddingVertical: 10, gap: 3, borderRadius: 8, borderWidth: 1,
                  borderColor: current ? theme.colors.accent : theme.colors.border,
                  backgroundColor: s.pressed ? theme.colors.surface2 : current ? withAlpha(theme.colors.accent, 0.08) : hovered ? theme.colors.surface1 : theme.colors.surface0,
                };
              }}>
              <Text style={{ color: current ? theme.colors.accent : theme.colors.foreground, fontSize: 13, fontWeight: current ? "600" : "500", fontVariant: ["tabular-nums"] }}>{tx("第")}{index + 1} {tx("位")}{current ? tx(" · 当前位置") : ""}</Text>
              <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{rule.id} · {tx(eventNames[rule.event])}</Text>
            </Pressable>;
          })}
        </View>
      </Modal.Content>
    </Modal>
  </View>;
}
