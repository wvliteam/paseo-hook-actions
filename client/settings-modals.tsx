import { AndroidEditorDialog } from "./android-editor-dialog";
import { ObservationComparison } from "./observation-panel";
import { RuleVersions } from "./rule-versions";
import { useI18n } from "./i18n";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Modal, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { hasShortcutReference, type ActionTemplate } from "../shared/action-templates";
import type { RecoverySettings } from "../shared/contracts";
import type { ActionList, HookConfig, HookRule, Target } from "../shared/hook-actions";
import type { RecoveryRule, RuleSample } from "../shared/rules";
import { DryRun, TargetEditor, type DryRunFields } from "./hook-settings";
import { useDirtyModalGuard } from "./modal-dirty-guard";
import { formatConflictValidationError, type ConflictOverwriteItem, type ConflictOverwritePlan } from "./revision-conflict";
import { targetDraftSnapshot, type TargetDraft, type TargetEdit } from "./target-editor-state";
import { RuleFooter } from "./rule-form";
import {
  exportDependencyIds, exportRulesConfigJson, importChanges, parseImportedRulesConfig,
  type ExportableRulesBundle, type ImportMode,
} from "./rule-import-export";
import { RuleEditorScroll, RuleSelect } from "./rule-select";
import { RULE_IMPORT_TOO_LARGE, ruleImportFits } from "./rule-import-budget";
import { copyToClipboard, downloadRules, pickRulesFile, supportsLocalFiles } from "./rule-files";
import { AlertBanner, Checkbox, CountPill, isHovered, SegmentedControl, StatusPill, UiButton, withAlpha } from "./ui-primitives";

type Theme = PluginSurfaceProps["theme"];

export function TargetsModal({ state, error, disabled, saving, theme, compact, nativeRuleTarget = false, change, close, confirm }: {
  state: TargetEdit | null;
  error: string;
  disabled: boolean;
  saving: boolean;
  theme: Theme;
  compact: boolean;
  nativeRuleTarget?: boolean;
  change(update: (previous: TargetDraft) => TargetDraft): void;
  close(): void;
  confirm(): void;
}) {
  const { tx, builtin } = useI18n();
  const destination = state?.destination;
  const stage = destination?.mode === "stage";
  const singleTarget = stage && !!destination.registration;
  const errorDetails = builtin(error || "");
  const guard = useDirtyModalGuard({
    open: !!state,
    snapshot: state ? targetDraftSnapshot(state.draft) : null,
    initialSnapshot: state?.initialSnapshot,
    saving,
    onDiscard: close,
  });
  const title = tx("通知目标和 MCP 服务");
  const body = state && <RuleEditorScroll
    theme={theme}
    compact={compact}
    errorDetails={errorDetails}
    footer={
      <RuleFooter
        theme={theme}
        bordered={false}
        androidImeActions={nativeRuleTarget}
        label={stage ? tx("加入规则草稿") : tx("保存目标")}
        error={errorDetails}
        disabled={disabled || saving || (stage && !guard.isDirty)}
        cancelDisabled={saving}
        onCancel={guard.requestClose}
        onConfirm={confirm}
        discardPrompt={{
          visible: guard.showConfirm,
          onKeepEditing: guard.keepEditing,
          onDiscardChanges: guard.confirmDiscardClose,
        }}
      />
    }
  >
    {stage && (
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>
        {tx("这里只编辑新增目标。加入草稿后，点击「保存规则」才会生效。")}
      </Text>
    )}
    {saving
      ? <Text accessibilityLiveRegion="polite" style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{tx("正在保存…")}</Text>
      : <TargetEditor draft={state.draft} theme={theme} change={change} singleTarget={singleTarget} />}
  </RuleEditorScroll>;

  if (nativeRuleTarget) {
    return <AndroidEditorDialog title={title} theme={theme} open={!!state} onClose={guard.requestClose}
      onBack={guard.showConfirm ? guard.keepEditing : guard.requestClose}>
      {body}
    </AndroidEditorDialog>;
  }

  return <Modal title={title} open={!!state} onOpenChange={open => { if (!open && !saving) guard.requestClose(); }}>
    <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
      {body}
    </Modal.Content>
  </Modal>;
}

export function DraftPreviewModal({
  open,
  config,
  savedConfig,
  hostId,
  enabled,
  libraryReady,
  templates = [],
  sample,
  draftState,
  theme,
  compact,
  change,
  onOpenChange,
}: {
  open: boolean;
  config: HookConfig;
  savedConfig?: HookConfig;
  hostId?: string;
  enabled: boolean | null;
  libraryReady: boolean;
  templates?: ActionTemplate[];
  sample: RuleSample;
  draftState?: { changeCount: number; revisionConflict?: boolean };
  theme: Theme;
  compact: boolean;
  change(sample: RuleSample): void;
  onOpenChange(open: boolean): void;
}) {
  const { tx } = useI18n();
  const [previewMode, setPreviewMode] = useState<"manual" | "observed">("manual");
  const [manualFields, setManualFields] = useState<DryRunFields>({ event: "failed", extra: {}, showMoreFields: false });
  const [observationHostId, setObservationHostId] = useState<string>();
  const activeMode = hostId ? previewMode : "manual";
  useEffect(() => {
    if (!open) {
      setPreviewMode("manual");
      setManualFields({ event: "failed", extra: {}, showMoreFields: false });
      setObservationHostId(undefined);
      return;
    }
    if (activeMode === "observed") {
      setObservationHostId(hostId);
      return;
    }
    setObservationHostId(current => current === hostId ? current : undefined);
  }, [open, hostId, activeMode]);
  const changeCount = draftState?.changeCount ?? 0;
  const revisionConflict = !!draftState?.revisionConflict;
  const hasDraftBasis = changeCount > 0 || revisionConflict;
  const modalTitle = hasDraftBasis ? tx("草稿预览匹配") : tx("预览规则匹配");
  const basisLabel = changeCount > 0 && revisionConflict
    ? tx("当前草稿（含 {{p0}} 处未保存更改 · 基于旧修订）", { p0: changeCount })
    : changeCount > 0
      ? tx("当前草稿（含 {{p0}} 处未保存更改）", { p0: changeCount })
      : revisionConflict
        ? tx("当前草稿（基于旧修订）")
        : enabled === null ? tx("上次读取的已保存规则") : tx("当前已保存规则");
  return <Modal title={modalTitle} open={open} onOpenChange={onOpenChange}>
    <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
      <RuleEditorScroll
        theme={theme}
        compact={compact}
        testID={!compact ? "wide-modal-viewport" : undefined}
        header={
          <>
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", maxWidth: "100%", minWidth: 0, flexShrink: 1, gap: 8 }}>
                <CountPill theme={theme}>{tx("试算依据：")}{basisLabel}</CountPill>
                {enabled === false && <StatusPill label={tx("自动规则已暂停")} color={theme.colors.statusWarning} theme={theme} />}
              </View>
              {hostId && (
                <SegmentedControl<"manual" | "observed">
                  label={tx("预览模式")}
                  value={activeMode}
                  fullWidth={compact}
                  options={[
                    { value: "manual", label: tx("手动构造样例") },
                    { value: "observed", label: tx("真实会话观察样本") },
                  ]}
                  theme={theme}
                  onValueChange={setPreviewMode}
                />
              )}
            </View>
            {enabled === null && (
              <AlertBanner tone="warning" theme={theme}>
                {tx("当前总开关状态无法确认。预览仅根据所示草稿或上次读取的配置试算，不会执行动作或修改设置。")}
              </AlertBanner>
            )}
            {enabled === false && (
              <AlertBanner tone="warning" theme={theme}>
                {tx("当前总开关已关闭，实际不会执行。以下「首条命中 / 到期触发」表示若开启自动规则时会命中的只读试算结果，不会执行任何动作或修改设置。")}
              </AlertBanner>
            )}
          </>
        }
      >
        {activeMode === "manual" && (
          !libraryReady && hasShortcutReference({ ...config, enabled: true }) ?
            <AlertBanner tone="warning" theme={theme}>
              {tx("动作库暂不可用。启用的规则依赖已保存动作，请在动作库恢复后重新预览。")}
            </AlertBanner> :
            <DryRun config={config} templates={templates} sample={sample} change={change} fields={manualFields} changeFields={setManualFields}
              theme={theme} compact={compact} enabled={enabled} basisLabel={basisLabel} />
        )}
        {open && hostId && (activeMode === "observed" || observationHostId === hostId) && (
          <ObservationComparison key={hostId} hostId={hostId} savedConfig={libraryReady ? savedConfig : undefined}
            config={config} templates={templates} enabled={enabled !== false} active={activeMode === "observed"}
            showDisabledBanner={false} theme={theme} compact={compact} />
        )}
      </RuleEditorScroll>
    </Modal.Content>
  </Modal>;
}

export function DiscardRulesModal({ open, disabled, theme, onOpenChange, discard }: {
  open: boolean; disabled: boolean; theme: Theme; onOpenChange(open: boolean): void; discard(): void;
}) {
  const { tx, locale, builtin } = useI18n();
  const style = { minHeight: 40, justifyContent: "center" as const, paddingHorizontal: 14, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border };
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
  const current = useMemo(() => ({ rules, hookRules, actionLists }), [rules, hookRules, actionLists]);
  const [autoRename, setAutoRename] = useState(false);
  const [mappings, setMappings] = useState(new Map<string, string>());
  const readVersion = useRef(0);
  const isImportDirty = !exportSelection && (importText.trim() !== "" || !!inputError);
  const guard = useDirtyModalGuard({
    open: open && !exportSelection,
    dirty: isImportDirty,
    saving: disabled,
    onDiscard: () => {
      setImportText("");
      setInputError("");
      setShowError(false);
      onOpenChange(false);
    },
  });
  const exportBundle = exportSelection ?? current;
  const exportedJson = useMemo(() => exportRulesConfigJson(exportBundle), [exportBundle]);
  const dependencyIds = useMemo(() => exportDependencyIds(exportBundle, validation?.templates ?? []),
    [exportBundle, validation?.templates]);
  const loadImportText = (text: string, source: "editor" | "file" = "file") => {
    setMappings(new Map());
    setShowError(source === "file");
    if (!ruleImportFits(text)) {
      setInputError(RULE_IMPORT_TOO_LARGE);
      return;
    }
    setInputError("");
    setImportText(text);
  };
  const fileError = () => toast.show(tx("文件操作失败，请使用复制或粘贴。"), { variant: "error" });
  const pickFile = () => {
    const version = ++readVersion.current;
    pickRulesFile(text => {
      if (version !== readVersion.current) return;
      loadImportText(text);
    }, message => {
      if (version !== readVersion.current) return;
      if (message) setInputError(message);
      else fileError();
    });
  };

  const handleCopy = async (text: string, message: string) => {
    const copied = await copyToClipboard(text);
    toast.show(copied ? message : tx("当前环境不支持自动复制，请手动选择复制"),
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
    mappings,
    validation,
  }) : null, [inputError, importText, rules, hookRules, actionLists, reservedRuleIds, reservedActionListIds, mode, autoRename, mappings, validation]);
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

  const missingItems = error && result && !result.ok ? result.missing ?? [] : [];
  const importErrorDetails = error ? [builtin(error), ...missingItems].join("\n") : "";

  const footer = exportSelection ? (
    <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
      <UiButton theme={theme} label={tx("完成")} onPress={() => onOpenChange(false)} />
    </View>
  ) : (
    <RuleFooter
      theme={theme}
      bordered={false}
      label={tx("导入到草稿")}
      error={importErrorDetails}
      disabled={disabled || !!inputError || !importText.trim()}
      cancelDisabled={disabled}
      onCancel={guard.requestClose}
      onConfirm={handleImport}
      discardPrompt={{
        visible: guard.showConfirm,
        onKeepEditing: guard.keepEditing,
        onDiscardChanges: guard.confirmDiscardClose,
      }}
    />
  );

  return (
    <Modal title={tx(exportSelection ? "导出所选" : "导入 / 导出规则 JSON")} open={open} onOpenChange={next => {
      if (next) { onOpenChange(true); return; }
      if (disabled) return;
      if (exportSelection) onOpenChange(false);
      else guard.requestClose();
    }}>
      <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
        <RuleEditorScroll theme={theme} compact={compact} footer={footer} errorDetails={importErrorDetails}>
          {!exportSelection && <RuleVersions
            theme={theme}
            current={current}
            exportedJson={exportedJson}
            disabled={disabled}
            hasImport={isImportDirty}
            onPreview={json => {
              readVersion.current++;
              setMode("replace");
              loadImportText(json);
            }}
          />}
          <View style={{ gap: 8 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600" }}>
                {exportSelection ? tx("已选 {{p0}} 条", { p0: exportSelection.rules.length + exportSelection.hookRules.length }) : tx("导出当前规则")}
              </Text>
              {supportsLocalFiles && <UiButton theme={theme} label={tx("下载 JSON")} onPress={() => {
                try { downloadRules(exportedJson); } catch { fileError(); }
              }} />}
              <Pressable accessibilityRole="button" accessibilityLabel={tx("复制 JSON")} onPress={() => void handleCopy(exportedJson, tx("已复制规则 JSON"))}
                style={s => ({
                  minHeight: 36, justifyContent: "center", paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border,
                  backgroundColor: s.pressed ? theme.colors.surface2 : isHovered(s) ? theme.colors.surface1 : theme.colors.surface0,
                })}>
                <Text style={{ color: theme.colors.foreground, fontSize: 12, fontWeight: "500" }}>{tx("复制 JSON")}</Text>
              </Pressable>
            </View>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
              {tx("独立的目标配置不会导出；分享前请检查内联提示、环境变量和已保存动作的参数快照。")}
            </Text>
            {dependencyIds.length > 0 && <View style={{ gap: 6 }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>{tx("外部依赖清单")}</Text>
                <UiButton theme={theme} label={tx("复制依赖清单")}
                  onPress={() => void handleCopy(dependencyIds.join("\n"), tx("已复制依赖清单"))} />
              </View>
              <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
                {dependencyIds.join("\n")}
              </Text>
            </View>}
            {exportSelection && <Text style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 18 }}>
              {tx("建议使用合并模式导入所选规则。替换会删除文件中未包含的规则和动作链。")}
            </Text>}
            <TextInput accessibilityLabel={tx("导出的 JSON")} multiline readOnly value={exportedJson} selectTextOnFocus
              style={{ height: exportSelection ? 280 : 130, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface1, color: theme.colors.foreground, fontFamily: "monospace", fontSize: 12, lineHeight: 17 }} />
          </View>

          {!exportSelection && <View style={{ gap: 8, paddingTop: 4 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600" }}>{tx("导入规则 JSON")}</Text>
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
              onValueChange={value => {
                setMode(value);
                setMappings(new Map());
                setShowError(false);
              }}
            />
            {mode === "merge" && <Checkbox
              label={tx("自动重命名冲突项，停用重命名的规则")}
              checked={autoRename}
              theme={theme}
              onChange={checked => {
                setAutoRename(checked);
                setShowError(false);
              }}
            />}
            <TextInput
              accessibilityLabel={tx("导入 JSON 内容")}
              value={importText}
              onChangeText={value => {
                readVersion.current++;
                loadImportText(value, "editor");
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
            {!!result?.dependencies?.length && <View style={{ gap: 8 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600" }}>{tx("核对本地依赖")}</Text>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
                {tx("同标识项会使用本地配置。请核对实际用途，也可选择其他同类项。")}
              </Text>
              {result.dependencies.map(({ source, originalId, selectedId, candidates }) => {
                const available = candidates.includes(originalId);
                const original = available ? tx("沿用同标识项") : tx("缺失，请选择本地项");
                const options = [{ value: originalId, label: original }];
                for (const id of candidates) {
                  if (id !== originalId) options.push({ value: id, label: id });
                }
                return <RuleSelect
                  key={source}
                  theme={theme}
                  label={source}
                  value={selectedId}
                  options={options}
                  disabled={disabled || options.length === 1}
                  wrapSelectedValue
                  onSelect={id => {
                    const next = new Map(mappings);
                    next.set(source, id);
                    setMappings(next);
                    setShowError(true);
                  }}
                />;
              })}
              {!!result.localReferences?.length && <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
                {tx("本地动作与共享链使用的依赖")}{"\n"}{result.localReferences.join("\n")}
              </Text>}
            </View>}
            {changes && <Text accessibilityLiveRegion="polite" style={{
              color: changes.removed ? theme.colors.statusDanger : theme.colors.foreground, fontSize: 13, fontWeight: "600",
            }}>
              {tx("规则与动作链将新增 {{p0}} 项，更改 {{p1}} 项，删除 {{p2}} 项。", {
                p0: changes.added, p1: changes.changed, p2: changes.removed,
              })}
            </Text>}
            {result?.ok && mode === "merge" && result.renamed.length > 0 &&
              <Text selectable style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{result.renamed.join("\n")}</Text>}
          </View>}
        </RuleEditorScroll>
      </Modal.Content>
    </Modal>
  );
}

export function RevisionConflictModal({
  state,
  saving,
  theme,
  compact,
  onClose,
  onAcknowledge,
  onConfirm,
}: {
  state: {
    revision: string;
    comparisonKey: string;
    needsReview: boolean;
    canAcknowledge: boolean;
    readUnavailable?: string;
    error: string;
    remoteChanges: ConflictOverwriteItem[] | null;
    plan: ConflictOverwritePlan;
  } | null;
  saving: boolean;
  theme: Theme;
  compact: boolean;
  onClose(): void;
  onAcknowledge(): void;
  onConfirm(): void;
}) {
  const { tx, builtin } = useI18n();
  const actionLabels = {
    added: "新增",
    removed: "删除远端条目",
    changed: "覆盖修改",
    moved: "调整优先级",
    changedAndMoved: "覆盖修改并调整优先级",
    listMoved: "调整列表顺序",
    changedAndListMoved: "覆盖修改并调整列表顺序",
  } as const;
  const groupLabels = {
    rules: "失败恢复",
    hookRules: "事件规则",
    actionLists: "共享动作链",
    targets: "通知与 MCP",
  } as const;

  const remoteLabels = {
    added: "新增",
    removed: "远端已删除",
    changed: "修改",
    moved: "调整优先级",
    changedAndMoved: "修改并调整优先级",
    listMoved: "调整列表顺序",
    changedAndListMoved: "修改并调整列表顺序",
  } as const;
  const renderRows = (items: ConflictOverwriteItem[], overwrite: boolean) => (
    <View style={{ gap: 6, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: overwrite ? withAlpha(theme.colors.statusWarning, 0.35) : theme.colors.border, backgroundColor: theme.colors.surface1 }}>
      {items.map(item => {
        const groupLabel = item.group === "targets"
          ? `${tx(groupLabels.targets)} (${item.targetKind === "mcp" ? "MCP" : "Webhook"})`
          : tx(groupLabels[item.group]);
        const replacesContent = item.kind === "changed"
          || item.kind === "changedAndMoved"
          || item.kind === "changedAndListMoved";
        const danger = overwrite && (item.kind === "removed" || replacesContent);
        return (
          <View key={`${item.group}:${item.targetKind ?? ""}:${item.id}`} style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            <StatusPill label={tx((overwrite ? actionLabels : remoteLabels)[item.kind])} color={danger ? theme.colors.statusDanger : theme.colors.accent} theme={theme} />
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{groupLabel}</Text>
            <Text selectable style={{ color: theme.colors.foreground, fontFamily: "monospace", fontSize: 12, fontWeight: "600" }}>{item.id}</Text>
          </View>
        );
      })}
    </View>
  );

  // Combine the localized retry guidance with locally generated validation details.
  const conflictError = state ? [...new Set([state.error, formatConflictValidationError(state.plan, builtin)].filter(Boolean))].join("\n") : "";

  return (
    <Modal title={tx("核对冲突并确认覆盖")} open={!!state} onOpenChange={open => { if (!open && !saving) onClose(); }}>
      <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
        {state && (
          <RuleEditorScroll
            key={state.comparisonKey}
            theme={theme}
            compact={compact}
            errorDetails={conflictError}
            footer={
              <RuleFooter
                theme={theme}
                bordered={false}
                tone="danger"
                label={saving ? tx("正在保存…") : tx("确认覆盖并保存")}
                error={conflictError}
                disabled={saving || state.needsReview || !!state.readUnavailable || !!state.plan.validationError}
                cancelDisabled={saving}
                onCancel={onClose}
                onConfirm={onConfirm}
              />
            }
          >
            {!!state.readUnavailable && (
              <AlertBanner tone="warning" theme={theme}>
                {state.readUnavailable}
              </AlertBanner>
            )}
            {state.needsReview && (
              <AlertBanner tone="warning" theme={theme}>
                {tx("远端配置在确认前已再次更新，已刷新为最新差异，请重新核对后再确认。")}
              </AlertBanner>
            )}
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 20 }}>
              {tx("确认后将以当前本地草稿覆盖远端修订 {{p0}} 的规则与动作链；取消将保留你的本地草稿与撤销历史。", { p0: state.revision })}
            </Text>
            <View style={{ padding: 10, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1, gap: 4 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>
                {state.plan.preservedRemote.enabled
                  ? tx("远端总开关（已启用）、执行保护参数及通知与 MCP 目标将被保留，不会被本次保存覆盖。")
                  : tx("远端总开关（已停用）、执行保护参数及通知与 MCP 目标将被保留，不会被本次保存覆盖。")}
              </Text>
            </View>
            {state.plan.items.some(item => item.group === "targets" && item.kind === "added") && (
              <Text style={{ color: theme.colors.foreground, fontSize: 13 }}>
                {tx("本次保存还会追加下方列出的新增目标。")}
              </Text>
            )}
            <View testID="conflict-remote-changes" style={{ gap: 8 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>{tx("草稿开始后远端发生的变更")}</Text>
              {state.remoteChanges?.length ? renderRows(state.remoteChanges, false) :
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
                  {state.remoteChanges === null ? tx("无法核对草稿基线与远端版本的条目变化。") : tx("自草稿基线起，远端规则、动作链及目标未变化。")}
                </Text>}
            </View>
            {!state.plan.validationError && <View testID="conflict-overwrite-impact" style={{ gap: 8 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>
                {tx("本次保存相对于远端最新版本的实际变更")}
              </Text>
              {state.plan.items.length === 0 ? (
                <View style={{ padding: 12, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1 }}>
                  <Text style={{ color: theme.colors.foreground, fontSize: 12, lineHeight: 18 }}>
                    {tx("当前草稿与远端最新规则及动作链结果一致，确认保存不会覆盖或删除任何远端条目。")}
                  </Text>
                </View>
              ) : renderRows(state.plan.items, true)}
            </View>}
            {state.plan.protectedOrder.length > 0 && (
              <View style={{ gap: 8, padding: 10, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8 }}>
                <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>
                  {tx("实际保存顺序（含高版本保留规则）")}
                </Text>
                {state.plan.protectedOrder.map(({ group, entries }) => (
                  <Text key={group} selectable style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 20 }}>
                    {tx(groupLabels[group])}{": "}{entries.map(({ id, retained }) =>
                      id + (retained ? tx("（高版本保留）") : "")).join(" → ")}
                  </Text>
                ))}
              </View>
            )}
            {state.needsReview && !state.plan.validationError && (
              <View style={{ alignItems: "flex-start" }}>
                <UiButton label={tx("已核对最新差异")} onPress={onAcknowledge} theme={theme} disabled={saving || !!state.readUnavailable || !state.canAcknowledge} />
              </View>
            )}
          </RuleEditorScroll>
        )}
      </Modal.Content>
    </Modal>
  );
}
