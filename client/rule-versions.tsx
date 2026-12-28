import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useMemo, useState } from "react";
import { Text, View } from "react-native";
import { ruleVersions } from "../shared/rule-versions";
import { useI18n } from "./i18n";
import { RuleInput } from "./rule-form";
import { parseImportedRulesConfig, type ExportableRulesBundle } from "./rule-import-export";
import { draftChanges } from "./rule-management";
import { RuleSelect } from "./rule-select";
import { AlertBanner, UiButton, UI_FONT } from "./ui-primitives";

type Theme = PluginSurfaceProps["theme"];

export function RuleChanges({ changes, theme }: {
  changes: ReturnType<typeof draftChanges>;
  theme: Theme;
}) {
  const { tx } = useI18n();
  const operations = {
    added: "新增",
    removed: "删除",
    changed: "修改",
    moved: "移动",
    changedAndMoved: "修改并移动",
    listMoved: "调整列表顺序",
    changedAndListMoved: "修改并调整列表顺序",
  };
  const groups = { rules: "失败恢复", hookRules: "事件规则", actionLists: "共享动作链" };
  return <>{changes.map(({ id, kind, group }) =>
    <Text key={group + ":" + id} selectable style={{ fontSize: UI_FONT.body, color: theme.colors.foreground }}>
      {tx(operations[kind])} · {tx(groups[group])} · {id}
    </Text>
  )}</>;
}

type VersionProps = {
  theme: Theme;
  current: ExportableRulesBundle;
  exportedJson: string;
  disabled: boolean;
  hasImport: boolean;
  onPreview(json: string): void;
};

function parseVersion(json: string) {
  return parseImportedRulesConfig(json, {
    mode: "replace",
    currentRules: [],
    currentHookRules: [],
    currentActionLists: [],
  });
}

export function RuleVersions(props: VersionProps) {
  const { tx } = useI18n();
  const [open, setOpen] = useState(false);
  return <View style={{ gap: 8 }}>
    <UiButton theme={props.theme} label={open ? tx("收起规则版本") : tx("规则版本")} onPress={() => setOpen(!open)} />
    {open && <VersionList {...props} />}
  </View>;
}

function VersionList({ theme, current, exportedJson, disabled, hasImport, onPreview }: VersionProps) {
  const { tx, locale, builtin } = useI18n();
  const versionSettings = useSettings(ruleVersions);
  const [name, setName] = useState("");
  const [selectedName, setSelectedName] = useState("");
  const [deleteRevision, setDeleteRevision] = useState<string>();
  const source = useMemo(() => parseVersion(exportedJson), [exportedJson]);
  const selected = versionSettings.status === "ready"
    ? versionSettings.values.versions.find(version => version.name === selectedName)
    : undefined;
  const parsed = useMemo(() => selected && parseVersion(selected.json), [selected]);
  const hint = { fontSize: UI_FONT.helper, color: theme.colors.foregroundMuted };
  if (versionSettings.status === "loading") return <Text style={hint}>{tx("正在加载")}</Text>;
  const reload = <UiButton theme={theme} label={tx("重新读取版本")} onPress={() => void versionSettings.reload()} />;
  if (versionSettings.status !== "ready") {
    return <AlertBanner theme={theme} tone="danger" action={reload}>{tx("无法读取规则版本。")}</AlertBanner>;
  }

  const { versions } = versionSettings.values;
  const busy = disabled || versionSettings.saving;
  const title = name.trim();
  const duplicate = versions.some(version => version.name === title);
  const changes = parsed?.ok ? draftChanges(current, parsed) : [];
  const saveVersion = async () => {
    const version = { name: title, createdAt: Date.now(), json: exportedJson };
    if (await versionSettings.save({ versions: [version, ...versions] }, versionSettings.revision)) {
      setSelectedName(title);
      setName("");
    }
  };
  const removeVersion = async () => {
    const remaining = versions.filter(version => version !== selected);
    if (await versionSettings.save({ versions: remaining }, versionSettings.revision)) setSelectedName("");
    setDeleteRevision(undefined);
  };

  return <View style={{ gap: 8 }}>
    <Text style={hint}>{tx("版本保存在当前宿主，包含当前草稿的规则和共享动作链。内联参数会原样保存，不包含连接配置或动作库。")}</Text>
    <RuleInput theme={theme} label={tx("版本名称")} value={name} onChange={setName} disabled={busy} invalid={duplicate} />
    {duplicate && <AlertBanner theme={theme} tone="warning">{tx("该版本名称已使用，请换一个名称。")}</AlertBanner>}
    {!source.ok && <AlertBanner theme={theme} tone="danger">{builtin(source.error)}</AlertBanner>}
    <UiButton theme={theme} label={tx("保存当前规则为版本")} disabled={busy || !title || duplicate || !source.ok} onPress={saveVersion} />
    {versionSettings.saveError && <AlertBanner theme={theme} tone="danger" action={reload}>
      {tx("版本写入失败。请重新读取版本后重试。")}
    </AlertBanner>}
    {versions.length > 0 && <RuleSelect
      theme={theme}
      label={tx("选择历史版本")}
      disabled={busy}
      value={selected?.name ?? ""}
      options={versions.map(version => ({
        value: version.name,
        label: version.name + " · " + new Date(version.createdAt).toLocaleString(locale),
      }))}
      onSelect={value => {
        setSelectedName(value);
        setDeleteRevision(undefined);
      }}
    />}
    {selected && <>
      {parsed?.ok && <>
        <Text style={hint}>{changes.length ? tx("版本快照与当前草稿的差异") : tx("此版本与当前草稿相同。")}</Text>
        <Text style={hint}>{tx("恢复时会使用当前宿主的动作和目标，实际更改以导入预览为准。")}</Text>
        <RuleChanges changes={changes} theme={theme} />
        {hasImport && <Text style={hint}>{tx("请先清空待导入内容，再预览版本恢复。")}</Text>}
        <UiButton theme={theme} label={tx("预览恢复到草稿")} disabled={busy || hasImport}
          onPress={() => onPreview(selected.json)} />
      </>}
      {parsed && !parsed.ok && <AlertBanner theme={theme} tone="danger">{builtin(parsed.error)}</AlertBanner>}
      {deleteRevision === versionSettings.revision ? <>
        <Text style={hint}>{tx("确认删除版本「{{name}}」？当前草稿不受影响。", { name: selected.name })}</Text>
        <UiButton theme={theme} label={tx("确认删除")} disabled={busy} onPress={removeVersion} />
        <UiButton theme={theme} label={tx("取消")} onPress={() => setDeleteRevision(undefined)} />
      </> : <UiButton theme={theme} label={tx("删除版本")} disabled={busy} onPress={() => setDeleteRevision(versionSettings.revision)} />}
    </>}
  </View>;
}
