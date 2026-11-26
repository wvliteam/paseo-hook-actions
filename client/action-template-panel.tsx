import { useRef, useState } from "react";
import type { PluginSurfaceProps, SettingsState } from "@getpaseo/plugin/client";
import { Icon, Modal, SettingsCard, SettingsSection } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import { templateLibrarySchema, type ActionTemplate } from "../shared/action-templates";
import { extraActionNames, type ActionKind } from "../shared/event-catalog";
import { newHookAction, type Target } from "../shared/hook-actions";
import { actionTypes } from "../shared/rules";
import { ActionParameters, Field } from "./action-parameters";
import { RuleButton, RuleFooter } from "./rule-form";
import { RuleEditorScroll, RuleSelect } from "./rule-select";

type Edit = { mode: "save" | "delete"; revision: string; original?: string; draft: ActionTemplate };
const types = [
  ...actionTypes,
  ...Object.entries(extraActionNames).map(([value, label]) => ({ value: value as ActionKind, label: value + " · " + label })),
];

function parameterSummary({ action }: ActionTemplate) {
  if ("prompt" in action) return action.prompt || "提示文本待填写";
  if ("text" in action) return action.text || "文本待填写";
  switch (action.type) {
    case "env": return action.key || "变量名待填写";
    case "permission": return action.decision === "option" ? action.option || "选项 ID 待填写" : action.decision === "allow" ? "允许" : "拒绝";
    case "tool": return action.name;
    case "mcp": return action.target || "服务待选择";
    case "command": case "compact": return "/compact";
  }
}

export function ActionTemplatePanel({ state, theme, compact, targets }: {
  state: SettingsState<typeof templateLibrarySchema>; theme: PluginSurfaceProps["theme"]; compact: boolean; targets: Target[];
}) {
  const [edit, setEdit] = useState<Edit | null>(null);
  const [error, setError] = useState("");
  const saving = useRef(false);
  const colors = theme.colors;
  if (state.status !== "ready") return <SettingsSection title="动作管理"><SettingsCard><View style={{ padding: 16, gap: 8 }}>
    <Text style={{ color: colors.foregroundMuted }}>{state.status === "loading" ? "正在读取动作模板…" : state.error}</Text>
    {state.status !== "loading" && <RuleButton theme={theme} label="重新读取模板" onPress={() => void state.reload()} />}
  </View></SettingsCard></SettingsSection>;

  const { templates } = state.values;
  const open = (template?: ActionTemplate, mode: Edit["mode"] = "save") => {
    setError("");
    setEdit({ mode, revision: state.revision, original: template?.name,
      draft: template ? structuredClone(template) : { name: "", action: newHookAction("prompt") } });
  };
  const update = (patch: Partial<ActionTemplate>) => {
    if (saving.current) return;
    setError("");
    setEdit(current => current && { ...current, draft: { ...current.draft, ...patch } });
  };
  const close = () => { if (!saving.current) setEdit(null); };
  const submit = async () => {
    if (!edit || saving.current) return;
    if (edit.revision !== state.revision) {
      setError("模板列表已更新，请重新打开模板后再保存。");
      return;
    }
    const next = edit.mode === "delete" ? templates.filter(t => t.name !== edit.original) :
      edit.original ? templates.map(t => t.name === edit.original ? edit.draft : t) : [...templates, edit.draft];
    const parsed = templateLibrarySchema.safeParse({ templates: next });
    if (!parsed.success) { setError(parsed.error.issues.map(issue => issue.message).join("\n")); return; }
    saving.current = true;
    try {
      if (await state.save(parsed.data, edit.revision)) setEdit(null);
      else setError("模板保存失败，请查看保存提示后重试。");
    } finally { saving.current = false; }
  };

  return <>
    <SettingsSection title="动作管理" trailing={<Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{templates.length} 个动作模板</Text>}>
      <SettingsCard>
        <View style={{ padding: compact ? 16 : 20, gap: 12 }}>
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
            <Text style={{ flex: 1, minWidth: 150, color: colors.foregroundMuted, fontSize: 13 }}>
              {templates.length ? "在规则步骤中套用模板，再按需调整参数。" : "将常用动作和参数存为模板，在规则中重复使用。"}
            </Text>
            <Pressable accessibilityRole="button" accessibilityLabel="新建动作模板" disabled={state.saving} onPress={() => open()}
              style={{ minHeight: 40, justifyContent: "center", paddingHorizontal: 12, borderRadius: 6, backgroundColor: colors.accent }}>
              <Text style={{ color: colors.accentForeground, fontWeight: "500" }}>＋ 新建模板</Text>
            </Pressable>
          </View>
          {templates.map(template => <View key={template.name} style={{ flexDirection: "row", alignItems: "center", gap: 4,
            borderTopWidth: 1, borderColor: colors.border, paddingTop: 8 }}>
            <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
              <Text numberOfLines={2} style={{ color: colors.foreground, fontSize: 14, fontWeight: "600" }}>{template.name}</Text>
              <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12 }}>{template.action.type} · {parameterSummary(template)}</Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel={"编辑模板 " + template.name} disabled={state.saving} onPress={() => open(template)}
              style={{ padding: 12 }}><Icon name="Pencil" size={16} color={colors.accent} /></Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel={"删除模板 " + template.name} disabled={state.saving} onPress={() => open(template, "delete")}
              style={{ padding: 12 }}><Icon name="Trash2" size={16} color={colors.statusDanger} /></Pressable>
          </View>)}
        </View>
      </SettingsCard>
    </SettingsSection>
    <Modal title={edit?.mode === "delete" ? "删除动作模板" : edit?.original ? "编辑动作模板" : "新建动作模板"} open={!!edit} onOpenChange={v => { if (!v) close(); }}>
      <Modal.Content scrollable={false} contentContainerStyle={{ flex: 1, padding: 0 }}>
        {edit && <RuleEditorScroll theme={theme} compact={compact}>
          {edit.mode === "delete" ? <Text style={{ color: colors.foreground }}>删除「{edit.original}」？已套用的规则保留各自的参数。</Text> : <>
            <Field label="模板名称" value={edit.draft.name} onChange={name => update({ name })} theme={theme} />
            <RuleSelect label="内置动作类型" value={edit.draft.action.type === "compact" ? "command" : edit.draft.action.type} options={types}
              theme={theme} onSelect={type => { if (type !== edit.draft.action.type) update({ action: newHookAction(type) }); }} />
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>参数可以留空，套用到规则时再补全。</Text>
            <ActionParameters action={edit.draft.action} targets={targets} theme={theme} change={action => update({ action })} />
          </>}
          <RuleFooter label={edit.mode === "delete" ? "确认删除" : "保存模板"} theme={theme} disabled={state.saving}
            error={[error, error && state.saveError].filter(Boolean).join("\n")} onCancel={close} onConfirm={() => void submit()} />
        </RuleEditorScroll>}
      </Modal.Content>
    </Modal>
  </>;
}
