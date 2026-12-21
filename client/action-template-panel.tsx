import { useI18n } from "./i18n";
import { useRef, useState } from "react";
import type { PluginSurfaceProps, SettingsState } from "@getpaseo/plugin/client";
import { Icon, Modal, SettingsCard, SettingsSection, useToast } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import { canonicalType } from "../shared/action-bindings";
import { newShortcutId, shortcutIdFor, shortcutIssue, templateLibrarySchema, type ActionTemplate } from "../shared/action-templates";
import { cloneJsonConfig } from "../shared/clone-json-config";
import { extraActionNames, type ActionKind } from "../shared/event-catalog";
import { newHookAction, type Target } from "../shared/hook-actions";
import { actionTypes } from "../shared/rules";
import { ActionParameters, Field } from "./action-parameters";
import { initialMetadataKey } from "./metadata-editor";
import { serializeDirtySnapshot } from "./config-snapshot";
import { clearPendingFields, hasPendingFields, pendingInputCopy, useDirtyModalGuard } from "./modal-dirty-guard";
import { RuleButton, RuleFooter } from "./rule-form";
import { RuleEditorScroll, RuleSelect } from "./rule-select";
import { settingsTableStyles } from "./settings-table";
import { shortcutSummary } from "./shortcut-summary";
import { accentTextColor, CountPill, isHovered, primaryButtonFill, SkeletonLines, useDelayedFlag } from "./ui-primitives";
import { actionChoice } from "./select-copy";

type Edit = { mode: "save" | "delete"; revision: string; originalId?: string; draft: ActionTemplate };
const columns = {
  name: { flex: 1.3, minWidth: 0 },
  type: { flex: 1, minWidth: 0 },
  parameters: { flex: 1.8, minWidth: 0 },
  actions: { width: 84 },
};

export function ActionTemplatePanel({ state, theme, compact, compactTable, targets, onManageTargets, targetsDisabled, writeBlockedReason, validateChange }: {
  state: SettingsState<typeof templateLibrarySchema>; theme: PluginSurfaceProps["theme"]; compact: boolean; compactTable: boolean; targets: Target[];
  onManageTargets?(): void; targetsDisabled?: boolean; writeBlockedReason?: string; validateChange?(previous: ActionTemplate, next?: ActionTemplate): string | undefined;
}) {
  const { tx, locale, builtin } = useI18n();
  const types = [
    ...actionTypes.map(action => actionChoice(action.value, locale)),
    ...Object.keys(extraActionNames).map(value => actionChoice(value as ActionKind, locale)),
  ];
  const [edit, setEdit] = useState<Edit | null>(null);
  const [metadataKey, setMetadataKey] = useState("");
  const [error, setError] = useState<{ message: string; local: boolean; saveRejected?: boolean } | null>(null);
  const toast = useToast();
  const [expanded, setExpanded] = useState<string | null>(null);
  const [panelWidth, setPanelWidth] = useState(0);
  const saving = useRef(false);
  const [savingFlag, setSavingFlag] = useState(false);
  const close = () => { if (!saving.current && !state.saving) setEdit(null); };
  const guard = useDirtyModalGuard({
    open: edit?.mode === "save",
    snapshot: edit?.mode === "save" ? serializeDirtySnapshot({ draft: edit.draft, metadataKey }) : null,
    saving: savingFlag || state.saving,
    onDiscard: close,
  });
  const effectiveCompactTable = compact || (panelWidth > 0 ? panelWidth < 600 : compactTable);
  const showSkeleton = useDelayedFlag(state.status === "loading", 300, 500, state.status === "error" || state.status === "invalid");
  const colors = theme.colors;
  const primaryFill = primaryButtonFill(theme);
  const linkAccent = accentTextColor(theme);
  const baseError = error ? (error.local ? builtin(error.message) : error.message) : "";
  const errorText = error?.saveRejected && state.saveError ? [baseError, state.saveError].filter(Boolean).join("\n") : baseError;
  const isError = state.status === "error" || state.status === "invalid";
  const panelUnavailable = state.status !== "ready" || (showSkeleton && !edit);
  const effectiveWriteBlock = state.status === "ready" ? writeBlockedReason :
    tx("动作库暂不可用，已保留输入，恢复后才能保存动作。");
  let pendingIssue = "";
  if (edit?.mode === "save") {
    if (hasPendingFields(guard.pendingInputs, ["template"])) {
      pendingIssue = tx(pendingInputCopy.field);
    } else if (edit.draft.action.type === "metadata.set" && metadataKey.trim() &&
        metadataKey !== initialMetadataKey(edit.draft.action.patch)) {
      pendingIssue = tx(pendingInputCopy.metadataKey);
    }
  }
  const details = [pendingIssue, effectiveWriteBlock, errorText].filter(Boolean).join("\n");
  const templates = state.status === "ready" ? state.values.templates : [];
  const table = settingsTableStyles(theme, state.saving, effectiveCompactTable);
  const open = (entry?: ActionTemplate, mode: Edit["mode"] = "save") => {
    if (state.status !== "ready") return;
    setError(null);
    const id = entry ? shortcutIdFor(entry) : newShortcutId();
    const draft = entry ? { ...cloneJsonConfig(entry), id } : { id, name: "", action: newHookAction("prompt") };
    setMetadataKey(draft.action.type === "metadata.set" ? initialMetadataKey(draft.action.patch) : "");
    setEdit({ mode, revision: state.revision, originalId: entry && id, draft });
  };
  const update = (patch: Pick<Partial<ActionTemplate>, "name" | "action">) => {
    if (saving.current) return;
    setError(null);
    if (patch.action && patch.action.type !== edit?.draft.action.type) {
      clearPendingFields(guard.pendingInputs, ["template"]);
      setMetadataKey(patch.action.type === "metadata.set" ? initialMetadataKey(patch.action.patch) : "");
    }
    setEdit(current => current && { ...current, draft: { ...current.draft, ...patch } });
  };
  const submit = async () => {
    if (state.status !== "ready" || !edit || saving.current || effectiveWriteBlock || pendingIssue) return;
    if (edit.revision !== state.revision) {
      setError({ message: "动作列表已更新，请重新打开此动作后再保存。", local: true });
      return;
    }
    const previous = templates.find(entry => shortcutIdFor(entry) === edit.originalId);
    if (edit.originalId && !previous) { setError({ message: "此动作已被移除，请重新打开动作列表。", local: true }); return; }
    const deleting = edit.mode === "delete";
    const draft = { ...edit.draft, name: edit.draft.name.trim(), action: { ...edit.draft.action } };
    // An action in the library owns its parameters. Rule-step identities belong to consumers.
    delete draft.action.stepId;
    delete draft.action.shortcutId;
    const issue = deleting ? undefined : !draft.name ? "请填写动作名称" : shortcutIssue(draft, targets);
    if (issue) { setError({ message: issue, local: true }); return; }
    const next = deleting ? templates.filter(entry => shortcutIdFor(entry) !== edit.originalId) :
      previous ? templates.map(entry => shortcutIdFor(entry) === edit.originalId ? draft : entry) : [...templates, draft];
    const parsed = templateLibrarySchema.safeParse({ ...state.values, templates: next });
    if (!parsed.success) { setError({ message: parsed.error.issues.map(item => item.message).join("\n"), local: true }); return; }
    if (previous && validateChange) {
      const conflict = validateChange(previous, deleting ? undefined : parsed.data.templates.find(entry => shortcutIdFor(entry) === edit.originalId));
      if (conflict) { setError({ message: conflict, local: true }); return; }
    }
    saving.current = true;
    setSavingFlag(true);
    try {
      if (await state.save(parsed.data, edit.revision)) {
        setEdit(null);
        toast.show(deleting ? tx("动作已删除") : tx("动作已保存"), { variant: "success" });
      }
      else setError({ message: "动作保存失败，请查看提示后重试。", local: true, saveRejected: true });
    } catch (error) { setError(error instanceof Error ? { message: error.message, local: false } : { message: "动作保存失败", local: true }); }
    finally { saving.current = false; setSavingFlag(false); }
  };

  const targetsTrigger = onManageTargets ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={tx("通知与 MCP")}
      disabled={targetsDisabled || state.saving}
      onPress={onManageTargets}
      style={s => {
        const hovered = isHovered(s);
        return {
          minHeight: 36,
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          paddingHorizontal: templates.length ? 10 : 4,
          borderRadius: 8,
          borderWidth: templates.length ? 1 : 0,
          borderColor: colors.border,
          backgroundColor: s.pressed ? colors.surface2 : hovered ? colors.surface1 : templates.length ? colors.surface0 : "transparent",
          opacity: targetsDisabled || state.saving ? 0.45 : 1,
        };
      }}
    >
      <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "500" }}>{tx("通知与 MCP")}</Text>
      <Icon name="ChevronRight" size={14} color={colors.foregroundMuted} />
    </Pressable>
  ) : null;

  // The library list can independently disappear on read failure. Keep the
  // modal mounted so raw input local to action controls isn't reconstructed.
  return <>
    {panelUnavailable ? <SettingsSection title={tx("动作管理")}><SettingsCard>
      <View style={{ padding: 16, gap: 10, minHeight: 68 }} aria-busy={!isError || undefined}>
        {isError ? <>
          <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 13 }}>{state.error}</Text>
          <View style={{ flexDirection: "row" }}><RuleButton theme={theme} label={tx("重新读取动作")} onPress={() => void state.reload()} /></View>
        </> : showSkeleton ? <SkeletonLines theme={theme} rows={2} /> : null}
      </View>
    </SettingsCard></SettingsSection> : <SettingsSection title={tx("动作管理")} trailing={<Text style={{ color: colors.foregroundMuted, fontSize: 12, fontVariant: ["tabular-nums"] }}>{templates.length} {tx("个")} · {tx("单步复用 · 立即保存")}</Text>}>
      <SettingsCard>
        <View onLayout={event => setPanelWidth(event.nativeEvent.layout.width)} style={{ minWidth: 0 }}>
          {!templates.length ? (
            <View style={{ padding: effectiveCompactTable ? 12 : 16, gap: 6, minWidth: 0 }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: "600", flex: 1, minWidth: 0 }}>
                  {tx("暂无已保存动作")}
                </Text>
                <Pressable accessibilityRole="button" accessibilityLabel={tx("新建动作")} disabled={state.saving} onPress={() => open()}
                  style={s => {
                    const hovered = isHovered(s);
                    return {
                      minHeight: 40,
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                      paddingHorizontal: 12,
                      borderRadius: 8,
                      borderWidth: 1,
                      borderColor: colors.border,
                      backgroundColor: s.pressed ? colors.surface2 : hovered ? colors.surface1 : colors.surface0,
                      opacity: state.saving ? 0.5 : 1,
                    };
                  }}>
                  <Icon name="Plus" size={14} color={colors.foreground} />
                  <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "500" }}>{tx("新建动作")}</Text>
                </Pressable>
              </View>
              <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
                {tx("保存常用提示或通知，供多条规则复用。")}
              </Text>
              {targetsTrigger && <View style={{ flexDirection: "row", alignItems: "center", marginTop: 2 }}>
                {targetsTrigger}
              </View>}
            </View>
          ) : (
            <View style={{ padding: effectiveCompactTable ? 12 : 16, gap: 12, minWidth: 0 }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
                <Text style={{ flex: 1, minWidth: 160, color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
                  {tx("在此配置完整参数。引用同一已保存动作的规则会使用其最新配置。")}
                </Text>
                <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                  {targetsTrigger}
                  <Pressable accessibilityRole="button" accessibilityLabel={tx("新建动作")} disabled={state.saving} onPress={() => open()}
                    style={s => {
                      const hovered = isHovered(s);
                      return {
                        minHeight: 36,
                        flexDirection: "row",
                        alignItems: "center",
                        gap: 5,
                        paddingHorizontal: 12,
                        borderRadius: 8,
                        backgroundColor: primaryFill,
                        opacity: state.saving ? 0.5 : s.pressed ? 0.85 : hovered ? 0.92 : 1,
                      };
                    }}>
                    <Icon name="Plus" size={14} color={colors.accentForeground} />
                    <Text style={{ color: colors.accentForeground, fontSize: 13, fontWeight: "600" }}>{tx("新建动作")}</Text>
                  </Pressable>
                </View>
              </View>
              <View role="table" accessibilityLabel={tx("已保存动作列表")} style={table.frame}>
                <View role="row" style={table.header}>
                  <Text role="columnheader" style={[table.heading, columns.name]}>{tx("动作名称")}</Text>
                  {!effectiveCompactTable && <>
                    <Text role="columnheader" style={[table.heading, columns.type]}>{tx("动作类型")}</Text>
                    <Text role="columnheader" style={[table.heading, columns.parameters]}>{tx("动作参数")}</Text>
                  </>}
                  <Text role="columnheader" style={[table.heading, columns.actions, { textAlign: "right" }]}>{tx("操作")}</Text>
                </View>
                {templates.map((entry, index) => {
                  const id = shortcutIdFor(entry);
                  const kind = canonicalType(entry.action);
                  const typeLabel = types.find(t => t.value === kind)?.label ?? kind;
                  const issue = shortcutIssue(entry, targets);
                  const summary = shortcutSummary(entry.action, locale);
                  const expandable = summary.length > 80 || summary.split("\n").length > 2;
                  const parameters = <View role={effectiveCompactTable ? undefined : "cell"} style={effectiveCompactTable ? undefined : columns.parameters}>
                    <Text selectable numberOfLines={expandable && expanded !== id ? 2 : undefined}
                      style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>{summary}</Text>
                    {expandable && <Pressable accessibilityRole="button" accessibilityLabel={(expanded === id ? tx("收起参数 ") : tx("展开参数 ")) + entry.name}
                      accessibilityState={{ expanded: expanded === id }} onPress={() => setExpanded(expanded === id ? null : id)}
                      style={{ minHeight: 36, alignSelf: "flex-start", justifyContent: "center" }}>
                      <Text style={{ color: linkAccent, fontSize: 12, fontWeight: "500" }}>{expanded === id ? tx("收起参数") : tx("展开参数")}</Text>
                    </Pressable>}
                  </View>;
                  return <View key={id} role="row" style={[table.row, {
                    borderTopWidth: index ? 1 : 0, borderColor: colors.border }]}>
                    <View role="cell" style={[columns.name, { gap: 4 }]}>
                      <Text numberOfLines={2} style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>{entry.name}</Text>
                      {!!issue && <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.statusWarning }} />
                        <Text style={{ color: colors.statusWarning, fontSize: 12, fontWeight: "500" }}>{tx("待补全 ·")}{builtin(issue || "")}</Text>
                      </View>}
                      {effectiveCompactTable && <><View style={{ alignSelf: "flex-start", paddingHorizontal: 7, paddingVertical: 2, borderRadius: 4, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}>
                        <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 11, fontWeight: "500" }}>{typeLabel}</Text>
                      </View>{parameters}</>}
                    </View>
                    {!effectiveCompactTable && <>
                      <View role="cell" style={[columns.type, { alignItems: "flex-start" }]}>
                        <View style={{ maxWidth: "100%", paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}>
                          <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 12, fontWeight: "500" }}>{typeLabel}</Text>
                        </View>
                      </View>
                      {parameters}
                    </>}
                    <View role="cell" style={[columns.actions, { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 4 }]}>
                      <Pressable accessibilityRole="button" accessibilityLabel={tx("编辑动作 ") + entry.name} disabled={state.saving} onPress={() => open(entry)} style={table.action}>
                        <Icon name="Pencil" size={15} color={linkAccent} />
                      </Pressable>
                      <Pressable accessibilityRole="button" accessibilityLabel={tx("删除动作 ") + entry.name} disabled={state.saving} onPress={() => open(entry, "delete")} style={table.action}>
                        <Icon name="Trash2" size={15} color={colors.statusDanger} />
                      </Pressable>
                    </View>
                  </View>;
                })}
              </View>
            </View>
          )}
        </View>
      </SettingsCard>
    </SettingsSection>}
    <Modal title={edit?.mode === "delete" ? tx("删除动作") : edit?.originalId ? tx("编辑动作") : tx("新建动作")} open={!!edit} onOpenChange={v => {
      if (!v && !saving.current && !state.saving) {
        if (edit?.mode === "save") guard.requestClose();
        else close();
      }
    }}>
      {edit?.mode === "delete" ? <Modal.Content>
        <View style={{ gap: 16 }}>
          <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 20 }}>{tx("删除已保存动作「")}{edit.draft.name}」？</Text>
          <RuleFooter label={tx("确认删除")} tone="danger" theme={theme} disabled={state.saving || savingFlag || !!effectiveWriteBlock} cancelDisabled={state.saving || savingFlag}
            error={details} onCancel={close} onConfirm={() => void submit()} />
        </View>
      </Modal.Content> : <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
        {edit && <RuleEditorScroll
          theme={theme}
          compact={compact}
          errorDetails={details}
          pendingInputs={guard.pendingInputs}
          footer={
            <RuleFooter
              label={tx("保存动作")}
              theme={theme}
              bordered={false}
              disabled={state.saving || savingFlag || !!effectiveWriteBlock || !!pendingIssue}
              cancelDisabled={state.saving || savingFlag}
              error={details}
              onCancel={guard.requestClose}
              onConfirm={() => void submit()}
              discardPrompt={{
                visible: guard.showConfirm,
                onKeepEditing: guard.keepEditing,
                onDiscardChanges: guard.confirmDiscardClose,
              }}
            />
          }
        >
          <Field label={tx("动作名称")} value={edit.draft.name} onChange={name => update({ name })} theme={theme} />
          <RuleSelect label={tx("动作类型")} value={canonicalType(edit.draft.action) as ActionKind} options={types}
            theme={theme} onSelect={type => { if (type !== edit.draft.action.type) update({ action: newHookAction(type, targets) }); }} />
          <ActionParameters scope={["template"]} action={edit.draft.action} targets={targets} theme={theme}
            metadataKeyDraft={{ value: metadataKey, onChange: setMetadataKey }} change={action => update({ action })} />
        </RuleEditorScroll>}
      </Modal.Content>}
    </Modal>
  </>;
}
