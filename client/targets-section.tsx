import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, SettingsCard, SettingsSection } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import type { ActionList, HookConfig, Target } from "../shared/hook-actions";
import { actionListCopy, actionListReferences } from "./action-list-state";
import { useI18n } from "./i18n";
import { CountPill, isHovered } from "./ui-primitives";

type Theme = PluginSurfaceProps["theme"];

export function ActionListsSection({
  actionLists,
  config,
  theme,
  compact,
  disabled,
  onManage,
}: {
  actionLists: ActionList[];
  config: Pick<HookConfig, "rules" | "hookRules">;
  theme: Theme;
  compact: boolean;
  disabled: boolean;
  onManage(): void;
}) {
  const { tx } = useI18n();
  const colors = theme.colors;
  return (
    <SettingsSection
      title={tx(actionListCopy.title)}
      info={<CountPill theme={theme}>{actionLists.length} {tx("条")}</CountPill>}
      trailing={
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tx("共享动作链（{{p0}}）", { p0: actionLists.length })}
          disabled={disabled}
          onPress={onManage}
          style={s => {
            const hovered = isHovered(s);
            return {
              minHeight: 36,
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: 11,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: s.pressed ? colors.surface2 : hovered ? colors.surface1 : colors.surface0,
              opacity: disabled ? 0.45 : 1,
            };
          }}
        >
          <Text style={{ color: colors.foreground, fontSize: 12.5, fontWeight: "500" }}>{tx("管理共享动作链")}</Text>
          <Icon name="ChevronRight" size={14} color={colors.foregroundMuted} />
        </Pressable>
      }
    >
      <SettingsCard>
        <View style={{ padding: compact ? 12 : 16, gap: 10, minWidth: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
            <Text style={{ flex: 1, minWidth: 160, color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
              {tx("将多个有序步骤保存为动作链，供多条规则共同引用。修改后随规则草稿一并保存生效。")}
            </Text>
            <CountPill theme={theme}>{tx("多步编排 · 随规则草稿保存")}</CountPill>
          </View>
          {!actionLists.length ? (
            <Text style={{ color: colors.foregroundMuted, fontSize: 12.5, lineHeight: 18 }}>
              {tx(actionListCopy.empty)}
            </Text>
          ) : (
            <View style={{ gap: 8 }}>
              {actionLists.map(list => {
                const refs = actionListReferences(config, list.id);
                return (
                  <View key={list.id} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0 }}>
                    <View style={{ flex: 1, minWidth: 160, gap: 2 }}>
                      <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>
                        {list.name} · r{list.revision}
                      </Text>
                      <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                        {list.id} · {list.actions.length} {tx("个步骤 ·")}{refs.length} {tx("条规则引用")}
                      </Text>
                    </View>
                  </View>
                );
              })}
            </View>
          )}
        </View>
      </SettingsCard>
    </SettingsSection>
  );
}

export function TargetsSection({
  targets,
  theme,
  compact,
  disabled,
  blockedByDraft,
  onManage,
}: {
  targets: Target[];
  theme: Theme;
  compact: boolean;
  disabled: boolean;
  blockedByDraft: boolean;
  onManage(): void;
}) {
  const { tx } = useI18n();
  const colors = theme.colors;
  return (
    <SettingsSection
      title={tx("通知与 MCP")}
      info={<CountPill theme={theme}>{targets.length} {tx("个")}</CountPill>}
      trailing={
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={tx("通知与 MCP")}
          disabled={disabled}
          onPress={onManage}
          style={s => {
            const hovered = isHovered(s);
            return {
              minHeight: 36,
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: 11,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: colors.border,
              backgroundColor: s.pressed ? colors.surface2 : hovered ? colors.surface1 : colors.surface0,
              opacity: disabled ? 0.45 : 1,
            };
          }}
        >
          <Text style={{ color: colors.foreground, fontSize: 12.5, fontWeight: "500" }}>{tx("管理目标")}</Text>
          <Icon name="ChevronRight" size={14} color={colors.foregroundMuted} />
        </Pressable>
      }
    >
      <SettingsCard>
        <View style={{ padding: compact ? 12 : 16, gap: 10, minWidth: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
            <Text style={{ flex: 1, minWidth: 160, color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
              {blockedByDraft
                ? tx("编辑规则草稿时暂不可修改目标，请先保存或放弃规则草稿。")
                : tx("登记 Webhook 通知地址与 MCP 服务，供规则或可复用动作引用；保存后立即生效。")}
            </Text>
            <CountPill theme={theme}>{tx("外部目标 · 立即保存")}</CountPill>
          </View>
          {!targets.length ? (
            <Text style={{ color: colors.foregroundMuted, fontSize: 12.5, lineHeight: 18 }}>
              {tx("暂无已登记的通知目标或 MCP 服务。")}
            </Text>
          ) : (
            <View style={{ gap: 8 }}>
              {targets.map(target => (
                <View key={`${target.kind}:${target.id}`} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0 }}>
                  <View style={{ flex: 1, minWidth: 160, gap: 2 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 5, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}>
                        <Text style={{ color: colors.foregroundMuted, fontSize: 11, fontWeight: "500" }}>
                          {target.kind === "webhook" ? "Webhook" : "MCP"}
                        </Text>
                      </View>
                      <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: 13, fontWeight: "600" }}>
                        {target.id}
                      </Text>
                    </View>
                    <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontFamily: "monospace", fontSize: 11.5 }}>
                      {target.url}
                    </Text>
                  </View>
                </View>
              ))}
            </View>
          )}
        </View>
      </SettingsCard>
    </SettingsSection>
  );
}
