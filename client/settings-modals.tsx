import { useI18n } from "./i18n";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Modal } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import type { ActionTemplate } from "../shared/action-templates";
import type { RecoverySettings } from "../shared/contracts";
import type { HookConfig, Target } from "../shared/hook-actions";
import type { RecoveryRule, RuleSample } from "../shared/rules";
import { DryRun, HookEditor, TargetEditor } from "./hook-settings";
import { hookDraftIssues } from "./hook-draft";
import { RuleFooter } from "./rule-form";
import { RuleEditorScroll } from "./rule-select";
import { isHovered } from "./ui-primitives";

type Theme = PluginSurfaceProps["theme"];
type EventSettings = Pick<RecoverySettings, "hookRules" | "actionLists" | "targets">;

export function TargetsModal({ state, error, disabled, theme, compact, change, close, save }: {
  state: { targets: Target[] } | null; error: string; disabled: boolean; theme: Theme; compact: boolean; change(targets: Target[]): void; close(): void; save(): void;
}) {
  const { tx, locale, builtin } = useI18n();
  return <Modal title={tx("通知目标和 MCP 服务")} open={!!state} onOpenChange={open => { if (!open && !disabled) close(); }}>
    <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
      {state && <RuleEditorScroll theme={theme} compact={compact}>
        <TargetEditor expanded targets={state.targets} theme={theme} change={change} />
        <RuleFooter theme={theme} label={tx("保存目标")} error={builtin(error || "")} disabled={disabled} onCancel={close} onConfirm={save} />
      </RuleEditorScroll>}
    </Modal.Content>
  </Modal>;
}

export function DraftPreviewModal({ open, config, sample, theme, compact, change, onOpenChange }: {
  open: boolean; config: HookConfig; sample: RuleSample; theme: Theme; compact: boolean; change(sample: RuleSample): void; onOpenChange(open: boolean): void;
}) {
  const { tx, locale, builtin } = useI18n();
  return <Modal title={tx("草稿预览匹配")} open={open} onOpenChange={onOpenChange}>
    <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
      <RuleEditorScroll theme={theme} compact={compact}><DryRun config={config} sample={sample} change={change} theme={theme} /></RuleEditorScroll>
    </Modal.Content>
  </Modal>;
}

export function EventRulesModal({ state, rules, templates, reservedRuleIds, maxHookTurnsPerHour, error, disabled, theme, compact, change, close, apply }: {
  state: EventSettings | null; rules: RecoveryRule[]; templates: ActionTemplate[]; reservedRuleIds: readonly string[]; maxHookTurnsPerHour: number;
  error: string; disabled: boolean; theme: Theme; compact: boolean; change(patch: Partial<HookConfig>): void; close(): void; apply(): void;
}) {
  const { tx, locale, builtin } = useI18n();
  return <Modal title={tx("其他事件规则")} open={state !== null} onOpenChange={open => { if (!open) close(); }}>
    <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
      {state && <RuleEditorScroll theme={theme} compact={compact} testID={state.hookRules.length ? undefined : "compact-modal-viewport"}>
        <HookEditor templates={templates} compact={compact} reservedRuleIds={reservedRuleIds} config={{ ...state, rules }} theme={theme} change={change} />
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
          {tx("成功后提示上限（当前")}{maxHookTurnsPerHour} {tx("次/小时）请在「插件设置 → 高级执行保护」中统一调整。")}</Text>
        <RuleFooter theme={theme} label={tx("应用到草稿")} error={builtin(error || "")} disabled={disabled || state.hookRules.some((rule, index) => hookDraftIssues(rule, state.actionLists, {
          rules, hookRules: state.hookRules, reservedRuleIds, currentHookIndex: index,
        }).all.length > 0)} onCancel={close} onConfirm={apply} />
      </RuleEditorScroll>}
    </Modal.Content>
  </Modal>;
}

export function DiscardRulesModal({ open, disabled, theme, onOpenChange, discard }: {
  open: boolean; disabled: boolean; theme: Theme; onOpenChange(open: boolean): void; discard(): void;
}) {
  const { tx, locale, builtin } = useI18n();
  const style = { minHeight: 38, justifyContent: "center" as const, paddingHorizontal: 14, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border };
  return <Modal title={tx("放弃未保存的更改")} open={open} onOpenChange={onOpenChange}>
    <Modal.Content><View style={{ gap: 16 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>{tx("放弃后，规则条件和执行步骤将恢复到上次保存的状态。")}</Text>
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <Pressable accessibilityRole="button" disabled={disabled} onPress={() => onOpenChange(false)} style={s => [style, { backgroundColor: s.pressed ? theme.colors.surface2 : isHovered(s) ? theme.colors.surface1 : theme.colors.surface0 }]}><Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "500" }}>{tx("继续编辑")}</Text></Pressable>
        <Pressable accessibilityRole="button" disabled={disabled} onPress={discard} style={{ ...style, borderWidth: 0, backgroundColor: theme.colors.statusDanger }}><Text style={{ color: theme.colors.accentForeground, fontSize: 13, fontWeight: "600" }}>{tx("放弃更改")}</Text></Pressable>
      </View>
    </View></Modal.Content>
  </Modal>;
}
