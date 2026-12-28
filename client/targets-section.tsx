import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, SettingsCard, SettingsSection } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import type { ActionList, HookConfig, Target } from "../shared/hook-actions";
import { actionListCopy, actionListReferences } from "./action-list-state";
import { useI18n } from "./i18n";
import { CountPill, isHovered, UI_FONT, UI_HEIGHT, UI_RADIUS, UiButton } from "./ui-primitives";

type Theme = PluginSurfaceProps["theme"];

export function ActionListsSection({
  actionLists,
  config,
  theme,
  compact,
  disabled,
  onManage,
  onCreate,
}: {
  actionLists: ActionList[];
  config: Pick<HookConfig, "rules" | "hookRules">;
  theme: Theme;
  compact: boolean;
  disabled: boolean;
  onManage(): void;
  onCreate?(): void;
}) {
  const { tx } = useI18n();
  const colors = theme.colors;
  return (
    <SettingsSection
      title={tx(actionListCopy.title)}
      trailing={<Text style={{ color: colors.foregroundMuted, fontSize: UI_FONT.helper, fontVariant: ["tabular-nums"] }}>{actionLists.length} {tx("条")} · {tx("多步编排 · 随规则草稿保存")}</Text>}
    >
      <SettingsCard>
        <View style={{ padding: compact ? 12 : 16, gap: 10, minWidth: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
            <Text style={{ flex: 1, minWidth: 160, color: colors.foregroundMuted, fontSize: UI_FONT.helper, lineHeight: 18 }}>
              {tx("将多个有序步骤保存为动作链，供多条规则共同引用。修改后随规则草稿一并保存生效。")}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tx("共享动作链（{{p0}}）", { p0: actionLists.length })}
              disabled={disabled}
              onPress={onManage}
              style={s => {
                const hovered = isHovered(s);
                return {
                  minHeight: UI_HEIGHT.compact,
                  flexShrink: 1,
                  minWidth: 0,
                  maxWidth: "100%",
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingHorizontal: 11,
                  borderRadius: UI_RADIUS.md,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: s.pressed ? colors.surface2 : hovered ? colors.surface1 : colors.surface0,
                  opacity: disabled ? 0.45 : 1,
                };
              }}
            >
              <Text style={{ color: colors.foreground, fontSize: UI_FONT.body, fontWeight: "500" }}>{tx("管理共享动作链")}</Text>
              <Icon name="ChevronRight" size={14} color={colors.foregroundMuted} />
            </Pressable>
          </View>
          {!actionLists.length ? (
            <View style={{ gap: 10, padding: 12, borderRadius: UI_RADIUS.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}>
              <Text style={{ color: colors.foregroundMuted, fontSize: UI_FONT.body, lineHeight: 19 }}>
                {tx(actionListCopy.empty)}
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <UiButton
                  theme={theme}
                  disabled={disabled}
                  minHeight={compact ? UI_HEIGHT.touch : UI_HEIGHT.compact}
                  label={tx("＋ 新建动作链")}
                  onPress={onCreate ?? onManage}
                />
              </View>
            </View>
          ) : (
            <View style={{ gap: 8 }}>
              {actionLists.map(list => {
                const refs = actionListReferences(config, list.id);
                return (
                  <View key={list.id} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, paddingHorizontal: 12, paddingVertical: 10, borderRadius: UI_RADIUS.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0 }}>
                    <View style={{ flex: 1, minWidth: 160, gap: 2 }}>
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                        <Text numberOfLines={1} style={{ flexShrink: 1, color: colors.foreground, fontSize: UI_FONT.body, fontWeight: "600" }}>
                          {list.name}
                        </Text>
                        <CountPill theme={theme}>{tx("修订 {{p0}}", { p0: list.revision })}</CountPill>
                      </View>
                      <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: UI_FONT.helper }}>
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
  editingRules,
  stagedTargets,
  onManage,
  onCreateTarget,
}: {
  targets: Target[];
  theme: Theme;
  compact: boolean;
  disabled: boolean;
  editingRules: boolean;
  stagedTargets: Target[];
  onManage(): void;
  onCreateTarget?(kind: Target["kind"]): void;
}) {
  const { tx } = useI18n();
  const colors = theme.colors;
  return (
    <SettingsSection
      title={tx("通知与 MCP")}
      trailing={<Text style={{ color: colors.foregroundMuted, fontSize: UI_FONT.helper, fontVariant: ["tabular-nums"] }}>{targets.length} {tx("个")} · {editingRules ? tx("随规则保存") : tx("外部目标 · 立即保存")}</Text>}
    >
      <SettingsCard>
        <View style={{ padding: compact ? 12 : 16, gap: 10, minWidth: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
            <Text style={{ flex: 1, minWidth: 160, color: colors.foregroundMuted, fontSize: UI_FONT.helper, lineHeight: 18 }}>
              {editingRules
                ? tx("编辑规则时只能新增目标。已保存目标只读，新增目标保存后才能用于动作库。")
                : tx("登记 Webhook 通知地址与 MCP 服务，供规则或可复用动作引用；保存后立即生效。")}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={tx("通知与 MCP")}
              disabled={disabled}
              onPress={onManage}
              style={s => {
                const hovered = isHovered(s);
                return {
                  minHeight: UI_HEIGHT.compact,
                  flexShrink: 1,
                  minWidth: 0,
                  maxWidth: "100%",
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingHorizontal: 11,
                  borderRadius: UI_RADIUS.md,
                  borderWidth: 1,
                  borderColor: colors.border,
                  backgroundColor: s.pressed ? colors.surface2 : hovered ? colors.surface1 : colors.surface0,
                  opacity: disabled ? 0.45 : 1,
                };
              }}
            >
              <Text style={{ color: colors.foreground, fontSize: UI_FONT.body, fontWeight: "500" }}>{tx("管理目标")}</Text>
              <Icon name="ChevronRight" size={14} color={colors.foregroundMuted} />
            </Pressable>
          </View>
          {!targets.length ? (
            <View style={{ gap: 10, padding: 12, borderRadius: UI_RADIUS.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}>
              <Text style={{ color: colors.foregroundMuted, fontSize: UI_FONT.body, lineHeight: 19 }}>
                {tx("暂无已登记的通知目标或 MCP 服务。")}
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <UiButton
                  theme={theme}
                  disabled={disabled}
                  minHeight={compact ? UI_HEIGHT.touch : UI_HEIGHT.compact}
                  label={tx("＋ 登记 Webhook")}
                  onPress={() => (onCreateTarget ? onCreateTarget("webhook") : onManage())}
                />
                <UiButton
                  theme={theme}
                  disabled={disabled}
                  minHeight={compact ? UI_HEIGHT.touch : UI_HEIGHT.compact}
                  label={tx("＋ 登记 MCP 服务")}
                  onPress={() => (onCreateTarget ? onCreateTarget("mcp") : onManage())}
                />
              </View>
            </View>
          ) : (
            <View style={{ gap: 8 }}>
              {targets.map(target => (
                <View key={`${target.kind}:${target.id}`} style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 8, paddingHorizontal: 12, paddingVertical: 10, borderRadius: UI_RADIUS.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface0 }}>
                  <View style={{ flex: 1, minWidth: 160, gap: 2 }}>
                    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                      <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: UI_RADIUS.xs, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1 }}>
                        <Text style={{ color: colors.foregroundMuted, fontSize: UI_FONT.caption, fontWeight: "500" }}>
                          {target.kind === "webhook" ? "Webhook" : "MCP"}
                        </Text>
                      </View>
                      {stagedTargets.some(staged => staged.id === target.id) && (
                        <CountPill theme={theme}>{tx("未保存")}</CountPill>
                      )}
                      <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: UI_FONT.body, fontWeight: "600" }}>
                        {target.id}
                      </Text>
                    </View>
                    <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontFamily: "monospace", fontSize: UI_FONT.helper }}>
                      {target.url || target.command}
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
