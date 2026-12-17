import { ObservationComparison } from "./observation-panel";
import { useI18n } from "./i18n";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Modal, useToast } from "@getpaseo/plugin/client/ui";
import { useMemo, useRef, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { hasShortcutReference, type ActionTemplate } from "../shared/action-templates";
import type { RecoverySettings } from "../shared/contracts";
import type { ActionList, HookConfig, HookRule, Target } from "../shared/hook-actions";
import type { RecoveryRule, RuleSample } from "../shared/rules";
import { DryRun, TargetEditor } from "./hook-settings";
import { RuleFooter } from "./rule-form";
import { exportRulesConfigJson, importChanges, parseImportedRulesConfig, type ExportableRulesBundle, type ImportMode } from "./rule-import-export";
import { RuleEditorScroll } from "./rule-select";
import { RULE_IMPORT_TOO_LARGE, ruleImportFits } from "./rule-import-budget";
import { copyToClipboard, downloadRules, pickRulesFile, supportsLocalFiles } from "./rule-files";
import { UiButton, AlertBanner, isHovered, primaryButtonFill, SegmentedControl } from "./ui-primitives";

type Theme = PluginSurfaceProps["theme"];

export function TargetsModal({ state, error, disabled, saving, theme, compact, change, close, save }: {
  state: { targets: Target[] } | null; error: string; disabled: boolean; saving: boolean; theme: Theme; compact: boolean; change(targets: Target[]): void; close(): void; save(): void;
}) {
  const { tx, locale, builtin } = useI18n();
  return <Modal title={tx("通知目标和 MCP 服务")} open={!!state} onOpenChange={open => { if (!open && !saving) close(); }}>
    <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
      {state && <RuleEditorScroll theme={theme} compact={compact}>
        {saving
          ? <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.foregroundMuted }}>{tx("正在保存…")}</Text>
          : <TargetEditor expanded targets={state.targets} theme={theme} change={change} />}
        <RuleFooter theme={theme} label={tx("保存目标")} error={builtin(error || "")} disabled={disabled || saving} cancelDisabled={saving} onCancel={close} onConfirm={save} />
      </RuleEditorScroll>}
    </Modal.Content>
  </Modal>;
}

export function DraftPreviewModal({ open, config, savedConfig, hostId, enabled = true, libraryReady, templates = [], sample, theme, compact, change, onOpenChange }: {
  open: boolean; config: HookConfig; savedConfig?: HookConfig; hostId?: string; enabled?: boolean; libraryReady: boolean; templates?: ActionTemplate[]; sample: RuleSample; theme: Theme; compact: boolean;
  change(sample: RuleSample): void; onOpenChange(open: boolean): void;
}) {
  const { tx } = useI18n();
  return <Modal title={tx("草稿预览匹配")} open={open} onOpenChange={onOpenChange}>
    <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
      <RuleEditorScroll theme={theme} compact={compact}>
        {!libraryReady && hasShortcutReference({ ...config, enabled: true }) ?
          <AlertBanner tone="warning" theme={theme}>
            {tx("动作库暂不可用。启用的规则依赖已保存动作，请在动作库恢复后重新预览。")}
          </AlertBanner> :
          <DryRun config={config} templates={templates} sample={sample} change={change} theme={theme} />}
        {open && hostId && <ObservationComparison key={hostId} hostId={hostId} savedConfig={libraryReady ? savedConfig : undefined}
          config={config} templates={templates} enabled={enabled} theme={theme} />}
      </RuleEditorScroll>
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

export function RuleImportExportModal({
  open,
  rules,
  hookRules,
  actionLists,
  reservedRuleIds,
  exportSelection,
  reservedActionListIds,
  validation,
  disabled,
  theme,
  compact,
  onOpenChange,
  onImport,
}: {
  open: boolean;
  rules: RecoveryRule[];
  hookRules: HookRule[];
  actionLists: ActionList[];
  exportSelection?: ExportableRulesBundle | null;
  reservedRuleIds: readonly string[];
  reservedActionListIds: readonly string[];
  validation?: {
    baseSettings: RecoverySettings;
    savedSettings: RecoverySettings;
    templates: ActionTemplate[];
    targets: Target[];
    protectedActionListIds?: readonly string[];
  };
  disabled: boolean;
  theme: Theme;
  compact: boolean;
  onOpenChange(open: boolean): void;
  onImport(next: { rules: RecoveryRule[]; hookRules: HookRule[]; actionLists: ActionList[] }): void;
}) {
  const { tx, builtin } = useI18n();
  const toast = useToast();
  const [importText, setImportText] = useState("");
  const [mode, setMode] = useState<ImportMode>("merge");
  const [showError, setShowError] = useState(false);
  const [inputError, setInputError] = useState("");
  const current = { rules, hookRules, actionLists };
  const [autoRename, setAutoRename] = useState(false);
  const readVersion = useRef(0);
  const exportedJson = useMemo(() => exportRulesConfigJson(exportSelection ?? { rules, hookRules, actionLists }),
    [exportSelection, rules, hookRules, actionLists]);
  const fileError = () => toast.show(tx("文件操作失败，请使用复制或粘贴。"), { variant: "error" });
  const pickFile = () => {
    const version = ++readVersion.current;
    pickRulesFile(text => {
      if (version !== readVersion.current) return;
      setInputError("");
      setImportText(text);
      setShowError(true);
    }, message => {
      if (version !== readVersion.current) return;
      if (message) setInputError(message);
      else fileError();
    });
  };
  const primaryFill = primaryButtonFill(theme);

  const handleCopy = async () => {
    const copied = await copyToClipboard(exportedJson);
    toast.show(copied ? tx("已复制规则 JSON") : tx("当前环境不支持自动复制，请手动选择复制"),
      { variant: copied ? "success" : "info" });
  };

  const result = useMemo(() => !inputError && importText.trim() ? parseImportedRulesConfig(importText, {
    currentRules: rules,
    currentHookRules: hookRules,
    currentActionLists: actionLists,
    reservedRuleIds,
    reservedActionListIds,
    mode,
    autoRename,
    validation,
  }) : null, [inputError, importText, rules, hookRules, actionLists, reservedRuleIds, reservedActionListIds, mode, autoRename, validation]);
  const error = inputError || (showError && result && !result.ok ? result.error : "");
  const changes = result?.ok ? importChanges(current, result) : null;
  const handleImport = () => {
    if (!result?.ok) {
      setShowError(true);
      return;
    }
    setShowError(false);
    onImport({ rules: result.rules, hookRules: result.hookRules, actionLists: result.actionLists });
    setImportText("");
    onOpenChange(false);
    toast.show(tx("已导入到草稿，请点击“保存规则”生效"), { variant: "success" });
  };

  return (
    <Modal title={tx(exportSelection ? "导出所选" : "导入 / 导出规则 JSON")} open={open} onOpenChange={onOpenChange}>
      <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
        <RuleEditorScroll theme={theme} compact={compact}>
          <View style={{ gap: 8 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: 13.5, fontWeight: "600" }}>
                {exportSelection ? tx("已选 {{p0}} 条", { p0: exportSelection.rules.length + exportSelection.hookRules.length }) : tx("导出当前规则")}
              </Text>
              {supportsLocalFiles && <UiButton theme={theme} label={tx("下载 JSON")} onPress={() => {
                try { downloadRules(exportedJson); } catch { fileError(); }
              }} />}
              <Pressable accessibilityRole="button" accessibilityLabel={tx("复制 JSON")} onPress={() => void handleCopy()}
                style={s => ({
                  minHeight: 32, justifyContent: "center", paddingHorizontal: 10, borderRadius: 7, borderWidth: 1, borderColor: theme.colors.border,
                  backgroundColor: s.pressed ? theme.colors.surface2 : isHovered(s) ? theme.colors.surface1 : theme.colors.surface0,
                })}>
                <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "500" }}>{tx("复制 JSON")}</Text>
              </Pressable>
            </View>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
              {tx("独立的目标配置不会导出；分享前请检查内联提示、环境变量和已保存动作的参数快照。")}
            </Text>
            {exportSelection && <Text style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 18 }}>
              {tx("建议使用合并模式导入所选规则。替换会删除文件中未包含的规则和动作链。")}
            </Text>}
            <TextInput accessibilityLabel={tx("导出的 JSON")} multiline readOnly value={exportedJson} selectTextOnFocus
              style={{ height: exportSelection ? 280 : 130, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface1, color: theme.colors.foreground, fontFamily: "monospace", fontSize: 11.5, lineHeight: 17 }} />
          </View>

          {exportSelection ? <UiButton theme={theme} label={tx("完成")} onPress={() => onOpenChange(false)} /> : <View style={{ gap: 8, paddingTop: 4 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: 13.5, fontWeight: "600" }}>{tx("导入规则 JSON")}</Text>
              {supportsLocalFiles && <UiButton theme={theme} label={tx("选择 JSON 文件")} disabled={disabled} onPress={pickFile} />}
            </View>
            <SegmentedControl<ImportMode>
              label={tx("导入模式")}
              value={mode}
              options={[
                { value: "merge", label: tx("合并到现有草稿") },
                { value: "replace", label: tx("替换当前草稿") },
              ]}
              theme={theme}
              onValueChange={value => { setMode(value); setShowError(false); }}
            />
            {mode === "merge" && <Pressable accessibilityRole="checkbox" aria-checked={autoRename} accessibilityState={{ checked: autoRename }}
              onPress={() => { setAutoRename(!autoRename); setShowError(false); }} style={{ flexDirection: "row", gap: 8, alignItems: "center", minHeight: 36 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: 17 }}>{autoRename ? "☑" : "☐"}</Text>
              <Text style={{ flex: 1, color: theme.colors.foreground, fontSize: 13 }}>{tx("自动重命名冲突项，停用重命名的规则")}</Text>
            </Pressable>}
            <TextInput
              accessibilityLabel={tx("导入 JSON 内容")}
              value={importText}
              onChangeText={value => {
                readVersion.current++;
                setShowError(false);
                if (!ruleImportFits(value)) { setInputError(RULE_IMPORT_TOO_LARGE); return; }
                setInputError("");
                setImportText(value);
              }}
              multiline
              placeholder={tx("粘贴导出的规则 JSON…")}
              placeholderTextColor={theme.colors.foregroundMuted}
              style={{
                minHeight: 120,
                padding: 10,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: error ? theme.colors.statusDanger : theme.colors.border,
                backgroundColor: theme.colors.surface0,
                color: theme.colors.foreground,
                fontFamily: "monospace",
                fontSize: 12,
                textAlignVertical: "top",
              }}
            />
            {changes && <Text accessibilityLiveRegion="polite" style={{
              color: changes.removed ? theme.colors.statusDanger : theme.colors.foreground, fontSize: 13, fontWeight: "600",
            }}>
              {tx("规则与动作链将新增 {{p0}} 项，更改 {{p1}} 项，删除 {{p2}} 项。", {
                p0: changes.added, p1: changes.changed, p2: changes.removed,
              })}
            </Text>}
            {result?.ok && mode === "merge" && result.renamed.length > 0 &&
              <Text selectable style={{ color: theme.colors.foregroundMuted }}>{result.renamed.join("\n")}</Text>}
            {!!error && <AlertBanner tone="danger" theme={theme}>{builtin(error)}{result && !result.ok && result.missing ? "\n" + result.missing.join("\n") : ""}</AlertBanner>}
            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
              <Pressable accessibilityRole="button" disabled={disabled} onPress={() => onOpenChange(false)}
                style={s => ({
                  minHeight: 36, justifyContent: "center", paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border,
                  backgroundColor: s.pressed ? theme.colors.surface2 : isHovered(s) ? theme.colors.surface1 : theme.colors.surface0,
                })}>
                <Text style={{ color: theme.colors.foreground, fontSize: 12.5, fontWeight: "500" }}>{tx("取消")}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel={tx("导入到草稿")} disabled={disabled || !!inputError || !importText.trim()} onPress={handleImport}
                style={s => ({
                  minHeight: 36, justifyContent: "center", paddingHorizontal: 14, borderRadius: 8, backgroundColor: primaryFill,
                  opacity: disabled || inputError || !importText.trim() ? 0.45 : s.pressed ? 0.85 : isHovered(s) ? 0.92 : 1,
                })}>
                <Text style={{ color: theme.colors.accentForeground, fontSize: 12.5, fontWeight: "600" }}>{tx("导入到草稿")}</Text>
              </Pressable>
            </View>
          </View>}
        </RuleEditorScroll>
      </Modal.Content>
    </Modal>
  );
}
