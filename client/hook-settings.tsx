import { useI18n } from "./i18n";
import { useContext, useState } from "react";
import { useWorkspaces, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import { ConditionGroups, RuleCard, RuleForm, RuleInput } from "./rule-form";
import { AlertBanner, checkboxWebProps, isHovered, SegmentedControl, UiButton, withAlpha } from "./ui-primitives";
import { RuleSelect, useCloseRuleMenu } from "./rule-select";
import { isCompactAction, newStepId, type RuleSample } from "../shared/rules";
import { renderActions, newHookAction, type Target, type HookAction, type HookConfig, type HookRule } from "../shared/hook-actions";
import { parseProviderScope } from "./hook-editor-state";

import { isPresence, hasProviderScope, hasWorkspaceScope, isLaunchEvent, permissionBinding, timings, hookEvents, eventActions, defaultTests, fieldDefinition, fieldKeys, operators, type Predicate, type HookEvent, type Facts } from "../shared/event-catalog";

import { conditionIssue, draftActions, hookDraftIssues, missingThreshold } from "./hook-draft";
import { PredicateInput } from "./predicate-input";
import { canonicalPredicate, conditionValueIssue } from "../shared/event-catalog";
import { RuleActions } from "./rule-actions";
import { Field, Picker } from "./action-parameters";
import type { ActionTemplate } from "../shared/action-templates";

import { EventFieldPicker } from "./event-field-picker";
import { PendingRuleInputContext, pendingFieldId, removePendingCondition } from "./modal-dirty-guard";
import { TargetConnectionEditor } from "./target-connection-editor";
import { appendTargetDraft, blankTarget, patchTargetDraft, removeTargetDraft, type TargetDraft, type TargetRawEdit } from "./target-editor-state";
import { ActionListBinding } from "./action-list-binding";
import { canonicalType, needsWorkspace, isModelAction } from "../shared/action-bindings";
import { enumChoice, fieldChoice, operatorChoice, timingChoice } from "./select-copy";
import { explainRuleSample } from "../shared/rule-explanation";
import { RulePreviewResults } from "./rule-explanation";
import { shortcutSummary } from "./shortcut-summary";

type Theme = PluginSurfaceProps["theme"];

function hasExactWait(tests: HookRule["tests"]) {
  return tests?.some(group => group.some(test => test.field === "wait.minutes" && test.op === "equal"));
}

function ExactWaitWarning({ theme }: { theme: Theme }) {
  const { tx } = useI18n();
  return <AlertBanner tone="warning" theme={theme}>
    {tx("实际检查只晚 1 毫秒就可能错过提醒。建议保留等待时长的「大于等于」条件，移除额外的「等于」条件。")}
  </AlertBanner>;
}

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
  "config.model", "config.modeId", "config.thinkingOptionId",
  "message.text", "message.source", "message.activeTurnBehavior", "message.messageId",
]);

function SampleValueField({
  label,
  value,
  nullable = false,
  numeric = false,
  theme,
  onChangeText,
  onSetSpecial,
}: {
  label: string;
  value: Facts[string];
  nullable?: boolean;
  numeric?: boolean;
  theme: Theme;
  onChangeText(input: string): void;
  onSetSpecial(special: "" | null | undefined): void;
}) {
  const { tx } = useI18n();
  const { colors } = theme;
  const isEmptyString = value === "";
  const isNull = nullable && value === null;
  const chipStyle = (active: boolean) => (state: { pressed: boolean; hovered?: boolean }) => ({
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    borderWidth: 1,
    borderColor: active ? colors.accent : colors.border,
    backgroundColor: state.pressed
      ? colors.surface2
      : active
        ? withAlpha(colors.accent, 0.12)
        : isHovered(state)
          ? colors.surface1
          : colors.surface0,
  });
  return (
    <View style={{ gap: 4 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{label}</Text>
        {!numeric && (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tx("{{p0}}：{{p1}}", { p0: label, p1: tx("空文本") })}
              accessibilityState={{ selected: isEmptyString }}
              onPress={() => onSetSpecial(isEmptyString ? undefined : "")}
              style={chipStyle(isEmptyString)}
            >
              <Text style={{ color: isEmptyString ? colors.accent : colors.foregroundMuted, fontSize: 11, fontWeight: isEmptyString ? "600" : "500" }}>
                {tx("空文本")}
              </Text>
            </Pressable>
            {nullable && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tx("{{p0}}：{{p1}}", { p0: label, p1: "null" })}
                accessibilityState={{ selected: isNull }}
                onPress={() => onSetSpecial(isNull ? undefined : null)}
                style={chipStyle(isNull)}
              >
                <Text style={{ color: isNull ? colors.accent : colors.foregroundMuted, fontSize: 11, fontWeight: isNull ? "600" : "500" }}>
                  null
                </Text>
              </Pressable>
            )}
          </View>
        )}
      </View>
      <RuleInput
        label={label}
        value={displaySample(value, nullable)}
        placeholder={tx("留空表示未提供")}
        theme={theme}
        onChange={onChangeText}
      />
    </View>
  );
}

export type DryRunFields = {
  event: "failed" | HookEvent;
  extra: Facts;
  showMoreFields: boolean;
};

export function DryRun({ config, templates = [], sample, change, fields, changeFields, theme, compact = false, enabled = true, basisLabel }: {
  config: HookConfig; templates?: ActionTemplate[]; sample: RuleSample; change(s: RuleSample): void;
  fields: DryRunFields; changeFields(fields: DryRunFields): void;
  theme: Theme; compact?: boolean; enabled?: boolean | null; basisLabel?: string;
}) {
  const { tx, locale, builtin } = useI18n();
  const { event, extra, showMoreFields } = fields;
  const [contentWidth, setContentWidth] = useState(0);
  // A wide page may still open a narrow modal in the host.
  const split = !compact && contentWidth >= 680;
  const workspaces = useWorkspaces();
  const facts = { ...extra };
  const invalidJsonFields = new Set<string>();
  for (const [key, raw] of Object.entries(extra)) {
    if (!fieldDefinition(event, key)?.json || typeof raw !== "string") continue;
    try {
      facts[key] = JSON.parse(raw);
    } catch {
      invalidJsonFields.add(key);
    }
  }
  const setFact = (key: string, input: string) => {
    const field = fieldDefinition(event, key);
    if (!field) return;
    const next = { ...extra };
    if (!input) delete next[key];
    else if (field.json) next[key] = input;
    else if (field.boolean) next[key] = input === "true";
    else next[key] = field.numeric ? Number(input) : sampleText(input, field.nullable);
    changeFields({ ...fields, extra: next });
  };
  const setSpecialFact = (key: string, special: "" | null | undefined) => {
    const next = { ...extra };
    if (special === undefined) delete next[key];
    else next[key] = special;
    changeFields({ ...fields, extra: next });
  };
  const failed = event === "failed";
  const providerScope = hasProviderScope(event);
  const workspaceIdField = fieldDefinition(event, "workspace.id");
  const result = explainRuleSample(config, templates, event, sample, facts);
  const preview = invalidJsonFields.size ? [] : result.firing.flatMap(({ id, actions }) => {
    const prefix = result.firing.length > 1 ? `[${id}] ` : "";
    try {
      return renderActions(actions, result.facts, event).map((action, i) => {
        const original = displayAction(actions[i], event, locale);
        const rendered = displayAction(action, event, locale);
        return `${prefix}${i + 1}. ${original === rendered ? rendered : original + " → " + rendered}`;
      });
    } catch (error) {
      return [prefix + builtin(error instanceof Error ? error.message : String(error))];
    }
  });
  const referencedFields = new Set<string>();
  let warnExactWait = false;
  if (failed) {
    for (const rule of config.rules) {
      for (const group of rule.conditions ?? []) {
        for (const test of group) referencedFields.add(test.field);
      }
    }
  } else {
    for (const rule of config.hookRules) {
      if (rule.event !== event) continue;
      if (rule.enabled && hasExactWait(rule.tests)) warnExactWait = true;
      for (const group of rule.tests ?? []) {
        for (const test of group) referencedFields.add(test.field);
      }
    }
  }
  const customFields = result.customFields.filter(key => fieldDefinition(event, key));
  const extraKeys = [...new Set([...fieldKeys(event), ...customFields])]
    .filter(k => !["provider", "workspace.id", "agent.title", "outcome.kind", "error.code", "outcome.error.code", "error.message"].includes(k));
  const isPrimaryExtra = (k: string) => PRIMARY_DRY_RUN_FIELDS.has(k) || referencedFields.has(k) ||
    (isLaunchEvent(event) && ["request.branch", "request.slug", "request.path", "request.source", "request.purpose"].includes(k)) ||
    k.startsWith("workspace.") || k.startsWith("worktree.") || k.startsWith("metadata.custom.");
  const primaryExtraKeys = extraKeys.filter(isPrimaryExtra);
  const secondaryExtraKeys = extraKeys.filter(k => !isPrimaryExtra(k));
  const renderExtraField = (k: string) => {
    const field = fieldDefinition(event, k);
    if (!field) return null;
    const label = fieldChoice(k, event, locale).label + (event === "resolved" && field.fromRequest ? tx("（来自原请求）") : field.source === "derived" ? tx("（派生值）") : "");
    if (field.json) return <View key={k} style={{ gap: 4 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{label}</Text>
      <RuleInput label={label} value={String(extra[k] ?? "")} theme={theme} monospace multiline
        invalid={invalidJsonFields.has(k)} onChange={value => setFact(k, value)} />
      {invalidJsonFields.has(k) && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
        {tx("JSON 格式有误，请检查引号、逗号和括号。")}
      </Text>}
    </View>;
    return field.values
      ? <Picker key={k} label={label} value={String(extra[k] ?? "")} choices={["", ...field.values]} choice={value => enumChoice(k, value, locale, event)} theme={theme} change={v => setFact(k, v)} />
      : <SampleValueField key={k} label={label} value={extra[k]} nullable={field.nullable} numeric={field.numeric} theme={theme}
          onChangeText={v => setFact(k, v)} onSetSpecial={special => setSpecialFact(k, special)} />;
  };
  const inputsSection = (
    <View testID="dry-run-inputs" style={split ? { flex: 1.05, minWidth: 0, gap: 8 } : { gap: 8 }}>
      <TimingPicker label={tx("预览时机")} value={event} choices={["failed", ...hookEvents]} theme={theme}
        change={event => changeFields({ event, extra: {}, showMoreFields: false })} />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
        {tx("仅分析当前样例的匹配结果和参数。预览期间不会执行动作。")}{" "}
        {tx("字段留空表示未提供；可用字段右侧按钮快捷设为「空文本」或 null。")}
      </Text>
      {providerScope && <Field label={tx("会话引擎")} value={sample.provider} onChange={provider => change({ ...sample, provider })} theme={theme} />}
      {workspaceIdField && workspaces.length > 0 && <RuleSelect label={tx("快速选择工作区")} value={workspaces.some(w => w.id === sample.workspaceId) ? (sample.workspaceId ?? "") : ""}
        options={[{ value: "", label: tx("不限 / 手动填写工作区 ID") }, ...workspaces.map(w => ({ value: w.id, label: w.id }))]} theme={theme}
        onSelect={id => change({ ...sample, workspaceId: id || undefined })} />}
      {workspaceIdField && <SampleValueField
        label={tx("工作区 ID")}
        value={sample.workspaceId}
        nullable={workspaceIdField.nullable}
        theme={theme}
        onChangeText={input => change({ ...sample, workspaceId: sampleText(input, workspaceIdField.nullable) })}
        onSetSpecial={workspaceId => change({ ...sample, workspaceId })}
      />}
      {fieldDefinition(event, "agent.title") && <SampleValueField
        label={tx("会话标题")}
        value={sample.title}
        nullable
        theme={theme}
        onChangeText={input => change({ ...sample, title: sampleText(input, true) })}
        onSetSpecial={title => change({ ...sample, title })}
      />}
      {failed && <><Field label={tx("错误码")} value={sample.error.code ?? ""} onChange={code => change({ ...sample, error: { ...sample.error, code } })} theme={theme} />
        <Field label={tx("错误文本")} value={sample.error.message} onChange={message => change({ ...sample, error: { ...sample.error, message } })} theme={theme} /></>}
      {primaryExtraKeys.map(renderExtraField)}
      {secondaryExtraKeys.length > 0 && <View style={{ flexDirection: "row" }}>
        <ActionButton theme={theme} label={showMoreFields ? tx("收起更多事件字段") : tx("展开更多事件字段（{{p0}}）", { p0: secondaryExtraKeys.length })}
          onPress={() => changeFields({ ...fields, showMoreFields: !showMoreFields })} />
      </View>}
      {showMoreFields && secondaryExtraKeys.map(renderExtraField)}
    </View>
  );
  const resultsSection = (
    <View
      testID="dry-run-results"
      style={[
        split ? { flex: 0.95, minWidth: 0, gap: 10 } : { gap: 10 },
        split && Platform.OS === "web" ? ({ position: "sticky", top: 0, alignSelf: "flex-start" } as unknown as ViewStyle) : undefined,
      ]}
    >
      {warnExactWait && <ExactWaitWarning theme={theme} />}
      {invalidJsonFields.size === 0 && <>
        <RulePreviewResults result={result} event={event} theme={theme} enabled={enabled} basisLabel={basisLabel} />
        <View style={{ gap: 6, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 }}>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>{tx("渲染后动作预览")}</Text>
          <Text selectable style={{ color: theme.colors.foreground, fontFamily: "monospace", fontSize: 12, lineHeight: 18 }}>{preview.join("\n") || tx("无匹配动作")}</Text>
        </View>
      </>}
      {providerScope && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("执行时检查会话状态、来源、可用命令和预算。")}</Text>}
    </View>
  );
  return (
    <View testID={split ? "dry-run-split" : "dry-run-stack"}
      onLayout={event => setContentWidth(event.nativeEvent.layout.width)}
      style={split ? { flexDirection: "row", alignItems: "flex-start", gap: 16 } : { gap: 12 }}>
      {inputsSection}
      {resultsSection}
    </View>
  );
}

function displayAction(action: HookAction, event: DryRunFields["event"], locale?: string) {
  if (action.type === "worktreeSet" || action.type === "deny" || action.type === "requirePath" || action.type === "wrap" ||
      (action.type === "env" && isLaunchEvent(event))) {
    return shortcutSummary(action, locale);
  }
  if ("prompt" in action) return action.prompt;
  if ("text" in action) return action.text;
  if (isCompactAction(action)) return "/compact";
  return JSON.stringify(action.type === "env" ? { type: action.type, key: action.key } : action);
}

// Lifecycle names and qualifiers follow https://paseo.sh/docs/plugins/hooks.
// The five plugin-derived events use their existing rule IDs.


export function TimingPicker<Value extends HookEvent | "failed">({ label, value, choices, theme, change }: {
  label?: string; value: Value; choices: readonly Value[]; theme: Theme; change?(value: Value): void;
}) {
  const { tx, locale, builtin } = useI18n();
  const fieldLabel = label ?? tx("触发时机");
  return <View style={{ gap: 6 }}>
    {change ? <RuleSelect label={fieldLabel} value={value} options={choices.map(choice => timingChoice(choice, locale))} theme={theme} onSelect={change} /> :
      <View style={{ minHeight: 44, paddingHorizontal: 12, paddingVertical: 6, justifyContent: "center", gap: 2, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{fieldLabel}</Text>
        <Text style={{ color: theme.colors.foreground, fontSize: 13 }}>{timingChoice(value, locale).label}</Text>
      </View>}
    <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{tx(timings[value].description)}</Text>
  </View>;
}

export function eventDraft(event: HookEvent, id: string, targets: Target[] = []): HookRule {
  return { id, enabled: false, event, providers: ["*"], tests: defaultTests(event),
    actions: [{ ...newHookAction(eventActions[event][0], targets), stepId: newStepId() }] };
}
export function TargetEditor({ draft, theme, change, singleTarget }: {
  draft: TargetDraft;
  singleTarget: boolean;
  theme: Theme;
  change(update: (previous: TargetDraft) => TargetDraft): void;
}) {
  const { tx } = useI18n();
  return <View style={{ gap: 10 }}>
      {!draft.rows.length && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>{tx("尚未登记通知目标或 MCP 服务，点击下方按钮添加。")}</Text>}
      {draft.rows.map(({ key, target, rawFields }) => {
        const patch = (update: Partial<Target>, rawEdit?: TargetRawEdit) => change(previous => patchTargetDraft(previous, key, update, rawEdit));
        return <View key={key} testID={`target-draft-row-${key}`}><RuleCard theme={theme}>
          {!singleTarget && <View style={{ gap: 4 }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("目标种类")}</Text>
            <SegmentedControl label={tx("目标种类")} value={target.kind} options={[{ value: "webhook", label: "Webhook" }, { value: "mcp", label: "MCP" }]} theme={theme}
              onValueChange={kind => {
                if (kind === target.kind) return;
                patch({
                  kind, transport: undefined, command: undefined, args: undefined, env: undefined,
                  method: undefined, body: undefined, bodyFormat: undefined, timeoutMs: undefined,
                  allowPrivateNetwork: undefined, alwaysLoad: undefined,
                });
              }} />
          </View>}
          <Field label={tx("目标标识")} value={target.id} theme={theme} onChange={id => patch({ id })} />
          <TargetConnectionEditor target={target} theme={theme} change={patch} rawFields={rawFields} />
          {!singleTarget && <View style={{ flexDirection: "row" }}>
            <ActionButton label={tx("移除目标")} theme={theme} onPress={() => change(previous => removeTargetDraft(previous, key))} />
          </View>}
        </RuleCard></View>;
      })}
      {!singleTarget && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <ActionButton label={tx("登记目标")} theme={theme} onPress={() => change(previous => appendTargetDraft(previous, blankTarget("webhook")))} />
        <ActionButton label={tx("登记 MCP 服务")} theme={theme} onPress={() => change(previous => appendTargetDraft(previous, blankTarget("mcp")))} />
      </View>}
  </View>;
}
function ProviderScope({ providers, event, theme, change }: {
  providers: string[];
  event: HookEvent;
  theme: Theme;
  change(providers: string[]): void;
}) {
  const { tx } = useI18n();
  const colors = theme.colors;
  const closeMenu = useCloseRuleMenu();
  const pendingInputs = useContext(PendingRuleInputContext);
  const pendingId = pendingFieldId(["provider", event]);
  const [local, setLocal] = useState("");
  const customText = pendingInputs ? pendingInputs.values.get(pendingId) ?? "" : local;
  const writeCustomText = (value: string) => {
    if (pendingInputs) pendingInputs.set(pendingId, value || undefined);
    else setLocal(value);
  };
  const options = [...new Set(["*", "codex", "claude", ...providers])];
  const all = providers.includes("*");
  const toggle = (provider: string) => {
    closeMenu();
    if (provider === "*") {
      change(["*"]);
    } else if (all) {
      change([provider]);
    } else if (providers.includes(provider)) {
      change(providers.filter(other => other !== provider));
    } else {
      change([...providers, provider]);
    }
  };
  const customProviders = parseProviderScope(customText);
  const addCustomProviders = () => {
    if (customProviders.includes("*")) {
      change(["*"]);
    } else {
      const selected = all ? [] : providers;
      change([...new Set([...selected, ...customProviders])]);
    }
    writeCustomText("");
  };
  return <View style={{ minWidth: 0, gap: 6 }}>
    <Text style={{ color: providers.length ? colors.foreground : colors.statusDanger, fontSize: 13, fontWeight: "600" }}>{tx("会话引擎范围")}</Text>
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {options.map(provider => {
        const checked = provider === "*" ? all : !all && providers.includes(provider);
        const label = provider === "*" ? tx("全部引擎 (*)") : provider;
        return <Pressable
          key={provider}
          {...checkboxWebProps(false, () => toggle(provider))}
          accessibilityRole="checkbox"
          accessibilityLabel={label}
          accessibilityState={{ checked }}
          aria-checked={checked}
          onPress={() => toggle(provider)}
          style={state => ({
            maxWidth: "100%",
            minHeight: 36,
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            paddingHorizontal: 12,
            paddingVertical: 6,
            borderRadius: 999,
            borderWidth: 1,
            borderColor: checked ? colors.accent : colors.border,
            backgroundColor: state.pressed ? colors.surface2 : checked ? withAlpha(colors.accent, 0.1) : isHovered(state) ? colors.surface1 : colors.surface0,
          })}>
          {checked && <Icon name="Check" color={colors.foreground} size={13} />}
          <Text style={{ flexShrink: 1, color: colors.foreground, fontSize: 13 }}>{label}</Text>
        </Pressable>;
      })}
    </View>
    <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <RuleInput label={tx("自定义会话引擎")} value={customText} placeholder={tx("例如 opencode")} theme={theme} onChange={writeCustomText} />
      </View>
      <ActionButton label={tx("添加引擎")} theme={theme} disabled={!customProviders.length} onPress={addCustomProviders} />
    </View>
    <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{tx("自定义引擎可用逗号分隔。")}</Text>
  </View>;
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
  const pendingInputs = useContext(PendingRuleInputContext);
  const patch = (update: Partial<HookRule>) => change({ ...rule, ...update });
  const groups = rule.tests ?? [];
  const fields = fieldKeys(rule.event);
  const blank = (): Predicate => ({ field: fields[0], op: "equal", value: "" });
  const providerScope = hasProviderScope(rule.event);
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
  if (providerScope && !rule.providers.includes("*")) filters.push("provider ∈ " + JSON.stringify(rule.providers));
  if (rule.workspaceIds) filters.push("workspace.id ∈ " + JSON.stringify(rule.workspaceIds));
  if (actions.some(a => a.type === "permission")) filters.push(conditionText(permissionBinding.condition));
  if (groups.length) filters.push("(" + groups.map(group => group.map(conditionText).join(" AND ")).join(" OR ") + ")");
  const actionTypes = actions.map(a => canonicalType(a)).join(" → ");
  return <RuleForm displayName={rule.displayName} description={rule.description} onDetails={patch}
    theme={theme} id={rule.id} idError={issues.idIssue} enabled={rule.enabled} workspaceIds={rule.workspaceIds}
    scopeRequired={actions.some(action => needsWorkspace(rule.event, action))}
    onId={id => patch({ id })} onEnabled={enabled => patch({ enabled })}
    onScope={hasWorkspaceScope(rule.event) ? workspaceIds => patch({ workspaceIds }) : undefined}
    providerScope={providerScope && <ProviderScope key={rule.event} providers={rule.providers} event={rule.event} theme={theme} change={providers => patch({ providers })} />}
    expression={"[" + filters.join(" AND ") + "] -> " + (actionTypes || tx("请选择动作"))}
    conditions={<><ConditionGroups groups={groups} theme={theme} compact={compact} maxGroups={32} allowEmpty
      onAddGroup={() => patch({ tests: [...groups, [blank()]] })}
      onAddCondition={i => setGroup(i, [...groups[i], blank()])}
      onDelete={(i, j) => {
        removePendingCondition(pendingInputs, rule.event, i, j, groups[i].length === 1);
        setGroup(i, groups[i].filter((_, index) => index !== j));
      }}
      controls={(test, i, j) => {
        const update = (next: Predicate) => setGroup(i, groups[i].map((old, n) => n === j ? canonicalPredicate(next) : old));
        const field = <EventFieldPicker wrapSelectedValue scope={["condition", rule.event, i, j]} label={tx("字段")} value={test.field} event={rule.event} options={fields.map(value => ({ value, label: fieldDefinition(rule.event, value)?.label ?? value }))} theme={theme}
          onSelect={field => update({ field, op: operators(field, rule.event)[0], value: fieldDefinition(rule.event, field)?.values?.[0] ?? "" })} />;
        const options = operators(test.field, rule.event).map(value => operatorChoice(test.field, value, rule.event, locale));
        const operator = <RuleSelect wrapSelectedValue label={tx("比较方式")} value={test.op} options={options} theme={theme}
          onSelect={op => {
            const currentValues = fieldDefinition(rule.event, test.field)?.values;
            const nextVal = isPresence(op) ? "" : op === "in"
              ? Array.isArray(test.value) ? test.value : [String(test.value || currentValues?.[0] || "")]
              : Array.isArray(test.value) ? test.value[0] : (test.value === "" || test.value === undefined || test.value === null) ? (currentValues?.[0] ?? "") : test.value;
            update({ ...test, op, value: nextVal });
          }} />;
        const target = isPresence(test.op) ? null : <PredicateInput event={rule.event} test={test} theme={theme} change={update} />;
        const issue = conditionIssue(rule.event, test) ?? conditionValueIssue(test, "strict", rule.event);
        return { field, operator, target, validationMessage: issue && builtin(issue) };
      }} />
      {hasExactWait(groups) && <ExactWaitWarning theme={theme} />}
      {needsThreshold && <ActionButton label={tx("补上默认阈值")} theme={theme} onPress={() => {
        patch({ tests: groups.length ? groups.map(group => missingThreshold(group, required) ? [...group, { ...required }] : group) : [[required]] });
      }} />}</>}
    actionTitle={tx("执行步骤")} actions={<>
      <ActionListBinding rule={rule} lists={config.actionLists} templates={templates} targets={config.targets ?? []} theme={theme} change={change} />
      {rule.event === "completed" && actions.some(isModelAction) && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("模型动作需用 /hook-input 发起任务，并指定工作区。")}</Text>}
      {actions.some(action => action.type === "permission") && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("固定条件：请求类型为工具（request.kind = tool）；应答只能放在最后一步。")}</Text>}
      {rule.event === "contextHigh" && actions.some(isModelAction) && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("上下文阈值压缩必须单独执行，此规则只能包含一个步骤。")}</Text>}
      {rule.actionListId && <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("共享动作链")} {rule.actionListId} {tx("· 更换或调整步骤会复制该链到当前规则。")}</Text>}
      {!!issues.form.length && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12 }}>{issues.form.map(builtin).join("\n")}</Text>}
      <RuleActions actions={actions} event={rule.event} theme={theme} compact={compact}
      templates={templates} targets={config.targets ?? []} change={actions => patch({ actions, actionListId: undefined })} /></>} />;
}
