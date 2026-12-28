import { useRpc, useWorkspace, useWorkspaces, type PluginSurfaceProps, type WorkspaceRef } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsSection } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import type { HookRule } from "../shared/hook-actions";
import { firstNoteRule, firstRuleText, setupHealthRpc } from "../shared/setup-health";
import { ActionButton } from "./hook-settings";
import { useI18n } from "./i18n";
import { calibrateReadableColor, StatusPill } from "./ui-primitives";

type Availability = "ready" | "partial" | "loading" | "unavailable";
type Health = "unchecked" | "checking" | "on" | "off" | "unavailable" | "unknown";
const healthMessage: Record<Health, string> = {
  unchecked: "尚未检查 daemon", checking: "正在检查 daemon…", on: "daemon 可用，自动规则已开启",
  off: "daemon 可用，但自动规则已关闭", unavailable: "daemon 无法读取有效设置，请检查配置与动作库",
  unknown: "无法确认 daemon 状态，请检查 Paseo 连接后重试",
};
const availabilityMessage: Record<Availability, string> = {
  ready: "可读", partial: "部分配置不可用", loading: "正在读取…", unavailable: "不可用",
};
const WORKSPACE_LIST_MAX_HEIGHT = 176;

export function SetupPanel({ theme, host, revisionKey, rules, actions, disabled, build, explain, located }: {
  theme: PluginSurfaceProps["theme"]; host: PluginSurfaceProps["host"]; revisionKey: string; rules: Availability; actions: Availability;
  disabled: boolean; build?: (rule: HookRule) => void;
  explain?: (rule: HookRule) => { kind: "unknown" | "clear" } | { kind: "shadowed" | "possible"; ruleId: string };
  located?: { id: string; locate(): void };
}) {
  const { tx } = useI18n();
  // Loading is an expected transient state. Expand only when the loaded result
  // needs user attention; otherwise the panel would open and close as requests settle.
  const configurationNeedsAttention = [rules, actions].some(state => state === "partial" || state === "unavailable");
  const [show, setShow] = useState(configurationNeedsAttention);
  useEffect(() => {
    // Loading is not an attention state. Synchronize only when the derived
    // attention state changes, not for every loading/ready field transition.
    setShow(configurationNeedsAttention);
  }, [configurationNeedsAttention]);
  const [healthResult, setHealth] = useState<{ key: string; value: Health }>();
  const health: Health = healthResult?.key === revisionKey ? healthResult.value : "unchecked";
  const [selecting, setSelecting] = useState(false);
  const [workspaceId, setWorkspaceId] = useState("");
  const workspaces = useWorkspaces({ hosts: [host.id] });
  const workspace = workspaces.find(value => value.id === workspaceId);
  const workspaceName = useWorkspace(workspace ?? "", ws => ws.title || ws.name);
  const note = show && workspace ? firstNoteRule(workspace.id, [], tx(firstRuleText)) : undefined;
  const result = note && explain?.(note);
  let priorityMessage: string | undefined;
  if (result?.kind === "shadowed") {
    priorityMessage = tx("此合成示例会先命中前序规则 {{p0}}；新规则不会运行。", { p0: result.ruleId });
  } else if (result?.kind === "possible") {
    priorityMessage = tx("前序规则 {{p0}} 可能遮挡新规则。该示例缺少引擎或条件信息。", { p0: result.ruleId });
  } else if (result?.kind === "clear") {
    priorityMessage = tx("此合成示例未发现遮挡；不保证实际轮次命中。");
  } else if (result) {
    priorityMessage = tx("无法确认此合成示例的规则优先级。");
  }
  const read = useRpc(setupHealthRpc);
  const healthRequest = useRef(0);
  const check = async () => {
    const request = ++healthRequest.current;
    setHealth({ key: revisionKey, value: "checking" });
    try {
      const result = await read({});
      if (request === healthRequest.current) setHealth({ key: revisionKey, value: result.effective === "ready" ? (result.enabled ? "on" : "off") : "unavailable" });
    } catch {
      if (request === healthRequest.current) setHealth({ key: revisionKey, value: "unknown" });
    }
  };
  const colors = theme.colors;
  let healthColor = colors.foregroundMuted;
  if (health === "on") {
    healthColor = calibrateReadableColor(colors.statusSuccess, colors.surface0);
  } else if (health === "off" || health === "checking") {
    healthColor = calibrateReadableColor(colors.statusWarning, colors.surface0);
  } else if (health === "unavailable" || health === "unknown") {
    healthColor = calibrateReadableColor(colors.statusDanger, colors.surface0);
  }
  const textStyle = { color: colors.foreground, fontSize: 13, lineHeight: 19 };
  const headingStyle = { ...textStyle, fontWeight: "600" as const };
  const mutedTextStyle = { ...textStyle, color: colors.foregroundMuted };
  const availabilityItems = [
    { label: "规则设置：{{p0}}", state: rules },
    { label: "动作库：{{p0}}", state: actions },
  ];
  return (
    <SettingsSection title={tx("安装体检与第一条规则")}>
      <SettingsCard>
        <View style={{ gap: 12, padding: 12 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <View style={{
              flex: 1,
              flexDirection: "row",
              flexWrap: "wrap",
              alignItems: "center",
              columnGap: 10,
              rowGap: 2,
              minWidth: 160,
            }}>
              <Text style={{ ...textStyle, flexShrink: 1 }}>{host.label ? tx("Paseo 中的连接：{{p0}}", { p0: host.label }) : tx("无法确认当前连接的名称。")}</Text>
              <Text accessibilityLiveRegion="polite" style={{ color: healthColor, fontSize: 13, lineHeight: 19, flexShrink: 1 }}>{tx(healthMessage[health])}</Text>
            </View>
            {located && <ActionButton theme={theme} label={tx("定位首条规则：{{p0}}", { p0: located.id })} onPress={located.locate} />}
            <ActionButton theme={theme} label={tx(show ? "收起安装体检" : "打开安装体检")} onPress={() => setShow(!show)} />
          </View>
          {show && (
            <>
              <View style={{ gap: 8, paddingTop: 12, borderTopWidth: 1, borderColor: colors.border }}>
                <Text style={headingStyle}>{tx("步骤 1：核对连接与 daemon 状态")}</Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                  {availabilityItems.map(({ label, state }) => (
                    <StatusPill key={label} theme={theme} label={tx(label, { p0: tx(availabilityMessage[state]) })}
                      color={state === "ready" ? colors.statusSuccess : state === "unavailable" ? colors.statusDanger : colors.statusWarning} muted={state === "loading"} />
                  ))}
                  <ActionButton theme={theme} label={tx("检查当前 daemon")} disabled={health === "checking"} onPress={() => void check()} />
                </View>
              </View>
              <View style={{ gap: 8, paddingTop: 12, borderTopWidth: 1, borderColor: colors.border }}>
                <Text style={headingStyle}>{tx("步骤 2：在单个工作区试用首条备注规则")}</Text>
                <Text style={mutedTextStyle}>{tx("默认只在 Codex 遇到特定轮次上限时恢复。要试用，可先在一个工作区创建仅写时间线的规则。")}</Text>
                {build && (
                  <>
                    <ActionButton theme={theme} label={workspace ? workspaceName || workspace.id : tx("选择一个工作区")} disabled={disabled}
                      onPress={() => setSelecting(!selecting)} />
                    {selecting && (
                      workspaces.length === 0 ? <Text style={textStyle}>{tx("未找到工作区，请先在 Paseo 创建或打开一个。")}</Text> : (
                        <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{ maxHeight: WORKSPACE_LIST_MAX_HEIGHT }}
                          contentContainerStyle={{ gap: 4 }}>
                          {workspaces.map(ws => (
                            <WorkspaceOption key={ws.id} workspace={ws} theme={theme} disabled={disabled}
                              select={() => {
                                setWorkspaceId(ws.id);
                                setSelecting(false);
                              }} />
                          ))}
                        </ScrollView>
                      )
                    )}
                    {note && (
                      <>
                        <Text style={textStyle}>{tx("合成示例：该工作区的轮次成功后，计划写下「{{p0}}」。这不是实际执行。", { p0: tx(firstRuleText) })}</Text>
                        {priorityMessage && <Text accessibilityLiveRegion="polite" style={textStyle}>{priorityMessage}</Text>}
                        <ActionButton theme={theme} label={tx("添加停用草稿")} disabled={disabled} onPress={() => build(note)} />
                        <Text style={mutedTextStyle}>{tx("先保存停用草稿。准备好后，仅启用这一条规则并再次保存；总开关也必须开启。")}</Text>
                      </>
                    )}
                  </>
                )}
              </View>
            </>
          )}
        </View>
      </SettingsCard>
    </SettingsSection>
  );
}

function WorkspaceOption({ workspace, theme, disabled, select }: {
  workspace: WorkspaceRef;
  theme: PluginSurfaceProps["theme"]; disabled: boolean; select(): void;
}) {
  const name = useWorkspace(workspace, ws => ws.title || ws.name);
  return <ActionButton theme={theme} label={name ? `${name} · ${workspace.id}` : workspace.id} disabled={disabled} onPress={select} />;
}
