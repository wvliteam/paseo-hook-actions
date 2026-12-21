import { useI18n } from "./i18n";
import { useEffect, useRef, useState } from "react";
import type { PluginSurfaceProps, SettingsState } from "@getpaseo/plugin/client";
import { Icon, SettingsCard, SettingsSection, SettingsSwitch, useToast } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import { parseCompactTimeoutSeconds, parseIntegerRange, settingsSchema } from "../shared/contracts";
import { ActionButton } from "./hook-settings";
import { RuleInput } from "./rule-form";
import { AlertBanner, isHovered, primaryButtonFill, StatusPill } from "./ui-primitives";
import { adoptAdvancedConflicts, advancedDraftEqual, advancedDraftFromSettings, advancedDraftStateEqual, createAdvancedGuardDraftState, editAdvancedDraftField, isAdvancedDraftDirty, parseResumeObservationMilliseconds, reconcileStandaloneDraft, syncAdvancedDraftWithRemote, type AdvancedGuardDraft, type AdvancedGuardDraftState } from "./settings-draft";

const advancedGuardLabels: Record<keyof AdvancedGuardDraft, string> = {
  maxRecoveriesPerHourPerAgent: "每小时单会话恢复上限",
  maxConcurrentCompactions: "全局最大并发压缩数",
  resumeObservationTimeoutSec: "续执行观察超时",
  settleWindowMs: "压缩稳定核对窗口",
  maxHookTurnsPerHour: "成功后提示上限",
};

/** Owns standalone execution forms while their hook state survives temporary loading/error screens. */
export function useExecutionGuardSettings(
  settings: SettingsState<typeof settingsSchema>,
  isEditing: boolean,
  theme: PluginSurfaceProps["theme"],
  layout: PluginSurfaceProps["layout"],
  pauseWhileEditing: () => Promise<boolean>,
) {
  const { tx, builtin } = useI18n();
  const toast = useToast();
  const [timeoutOpen, setTimeoutOpen] = useState(false);
  const [compactTimeoutInput, setCompactTimeoutInput] = useState("");
  const [compactTimeoutBase, setCompactTimeoutBase] = useState<string | null>(null);
  const [compactTimeoutConflict, setCompactTimeoutConflict] = useState(false);
  const [compactTimeoutError, setCompactTimeoutError] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [advancedState, setAdvancedState] = useState<AdvancedGuardDraftState>(() =>
    createAdvancedGuardDraftState({
      maxRecoveriesPerHourPerAgent: "3",
      maxConcurrentCompactions: "2",
      resumeObservationTimeoutSec: "600",
      settleWindowMs: "1000",
      maxHookTurnsPerHour: "3",
    }),
  );
  const [advancedError, setAdvancedError] = useState("");
  const [ownsSaveStatus, setOwnsSaveStatus] = useState(false);
  const [saveFailure, setSaveFailure] = useState<{ origin: "toggle" | "timeout" | "advanced"; requestedEnabled?: boolean; thrown?: string } | null>(null);
  const inFlight = useRef(false);
  const [containerWidth, setContainerWidth] = useState(0);
  const compactFields = layout.compact || (containerWidth > 0 && containerWidth < 560);

  useEffect(() => {
    if (settings.status !== "ready") return;
    const remoteCompact = String(Math.round(settings.values.compactTimeoutMs / 1000));
    const nextCompact = reconcileStandaloneDraft({
      draft: compactTimeoutInput,
      base: compactTimeoutBase,
      remote: remoteCompact,
      equals: (a, b) => a.trim() === b.trim(),
    });
    if (nextCompact.draft !== compactTimeoutInput) setCompactTimeoutInput(nextCompact.draft);
    if (nextCompact.base !== compactTimeoutBase) setCompactTimeoutBase(nextCompact.base);
    setCompactTimeoutConflict(nextCompact.conflict);
    if (nextCompact.conflict) setTimeoutOpen(true);
    if (!nextCompact.conflict && nextCompact.draft === remoteCompact) setCompactTimeoutError("");
  }, [settings.status === "ready" ? settings.revision : settings.status]);

  useEffect(() => {
    if (settings.status !== "ready") return;
    const remoteAdvanced = advancedDraftFromSettings(settings.values);
    setAdvancedState(prev => {
      const next = syncAdvancedDraftWithRemote(prev, remoteAdvanced);
      if (next.conflicts.length) setAdvancedOpen(true);
      return advancedDraftStateEqual(prev, next) ? prev : next;
    });
  }, [settings.status === "ready" ? settings.revision : settings.status]);

  useEffect(() => {
    if (settings.status !== "ready" || !advancedError) return;
    const remoteAdvanced = advancedDraftFromSettings(settings.values);
    if (!advancedState.conflicts.length && advancedDraftEqual(advancedState.draft, remoteAdvanced)) {
      setAdvancedError("");
    }
  }, [settings.status === "ready" ? settings.revision : settings.status, advancedState, advancedError]);

  const primaryFill = primaryButtonFill(theme);
  const buttonStyle = (primary = false) => ({
    minHeight: 40, justifyContent: "center" as const, paddingHorizontal: 14, borderRadius: 8,
    backgroundColor: primary ? primaryFill : theme.colors.surface0,
    borderWidth: primary ? 0 : 1, borderColor: theme.colors.border,
    opacity: settings.saving ? 0.5 : 1,
  });

  if (settings.status !== "ready") return null;

  const save = async (origin: "toggle" | "timeout" | "advanced", patch: Partial<typeof settings.values>) => {
    const draftPause = isEditing && origin === "toggle" && settings.values.enabled && patch.enabled === false;
    if (settings.saving || (isEditing && !draftPause) || inFlight.current) return false;
    inFlight.current = true;
    setOwnsSaveStatus(true);
    setSaveFailure(null);
    try {
      const ok = draftPause
        ? await pauseWhileEditing()
        : await settings.save({ ...settings.values, ...patch }, settings.revision);
      if (!ok) setSaveFailure({ origin, requestedEnabled: patch.enabled });
      return ok;
    } catch (error) {
      setSaveFailure({ origin, requestedEnabled: patch.enabled, thrown: error instanceof Error ? error.message : undefined });
      return false;
    } finally { inFlight.current = false; }
  };
  const saveFailureBanner = (origin: "toggle" | "timeout" | "advanced") => {
    if (saveFailure?.origin !== origin) return null;
    if (origin === "toggle") {
      // A failed write response does not prove whether the host committed the change.
      return <AlertBanner tone="danger" theme={theme}>
        {tx(saveFailure.requestedEnabled === false
          ? "未能确认自动规则已暂停。请核对开关状态后重试。"
          : "未能确认自动规则已启用。请核对开关状态后重试。")}
      </AlertBanner>;
    }
    const detail = saveFailure.thrown ?? settings.saveError;
    return <AlertBanner tone="danger" theme={theme}>
      {tx("执行设置保存失败")}{detail ? " · " + detail : ""}
    </AlertBanner>;
  };

  const remoteCompactTimeout = String(Math.round(settings.values.compactTimeoutMs / 1000));
  const parsedCompactTimeout = parseCompactTimeoutSeconds(compactTimeoutInput);
  const compactTimeoutDirty = compactTimeoutBase !== null && compactTimeoutInput.trim() !== compactTimeoutBase.trim();
  const saveCompactTimeout = async () => {
    if (settings.saving || isEditing) return;
    if (parsedCompactTimeout.error || parsedCompactTimeout.ms === undefined) {
      setCompactTimeoutError(parsedCompactTimeout.error ?? tx("请输入 30–600 之间的整数秒（30 秒至 10 分钟）。"));
      return;
    }
    setCompactTimeoutError("");
    if (await save("timeout", { compactTimeoutMs: parsedCompactTimeout.ms })) {
      const saved = String(Math.round(parsedCompactTimeout.ms / 1000));
      setCompactTimeoutInput(saved);
      setCompactTimeoutBase(saved);
      setCompactTimeoutConflict(false);
      toast.show(tx("压缩等待时长已保存"), { variant: "success" });
    }
  };

  const remoteAdvanced = advancedDraftFromSettings(settings.values);
  // Merge the render's current revision before constructing any save payload; the
  // synchronization effect may not have committed its state update yet.
  const advancedView = syncAdvancedDraftWithRemote(advancedState, remoteAdvanced);
  const advancedInputs = advancedView.draft;
  const advancedConflicts = advancedView.conflicts;
  const updateAdvancedField = (field: keyof AdvancedGuardDraft, value: string) => {
    setAdvancedError("");
    setAdvancedState(prev => editAdvancedDraftField(prev, field, value, remoteAdvanced));
  };
  const adoptLatestAdvancedConflicts = () => {
    setAdvancedState(prev => adoptAdvancedConflicts(prev, remoteAdvanced));
    setAdvancedError("");
  };
  const parsedMaxRecoveries = parseIntegerRange(advancedInputs.maxRecoveriesPerHourPerAgent, 1, 20, tx("每小时恢复上限"), tx("次"));
  const parsedMaxConcurrent = parseIntegerRange(advancedInputs.maxConcurrentCompactions, 1, 8, tx("最大并发压缩数"), tx("个"));
  const resumeObservationMs = parseResumeObservationMilliseconds(advancedInputs.resumeObservationTimeoutSec);
  const parsedSettleWindow = parseIntegerRange(advancedInputs.settleWindowMs, 500, 5000, tx("压缩稳定窗口"), tx("毫秒"));
  const parsedMaxHookTurns = parseIntegerRange(advancedInputs.maxHookTurnsPerHour, 1, 20, tx("成功后提示上限"), tx("次"));
  const advancedValidationError = parsedMaxRecoveries.error ?? parsedMaxConcurrent.error ?? (resumeObservationMs === undefined ? tx("续执行观察超时须在 30–3600 秒之间（最多三位小数）。") : undefined) ?? parsedSettleWindow.error ?? parsedMaxHookTurns.error ?? "";
  const advancedDirty = isAdvancedDraftDirty(advancedView, remoteAdvanced);
  const saveAdvancedGuards = async () => {
    if (settings.saving || isEditing) return;
    if (advancedValidationError) {
      setAdvancedError(advancedValidationError);
      return;
    }
    setAdvancedError("");
    const nextSaved: AdvancedGuardDraft = {
      maxRecoveriesPerHourPerAgent: String(parsedMaxRecoveries.value!),
      maxConcurrentCompactions: String(parsedMaxConcurrent.value!),
      resumeObservationTimeoutSec: String(resumeObservationMs! / 1000),
      settleWindowMs: String(parsedSettleWindow.value!),
      maxHookTurnsPerHour: String(parsedMaxHookTurns.value!),
    };
    if (await save("advanced", {
      maxRecoveriesPerHourPerAgent: parsedMaxRecoveries.value!,
      maxConcurrentCompactions: parsedMaxConcurrent.value!,
      resumeObservationTimeoutMs: resumeObservationMs!,
      settleWindowMs: parsedSettleWindow.value!,
      maxHookTurnsPerHour: parsedMaxHookTurns.value!,
    })) {
      setAdvancedState({ draft: nextSaved, base: nextSaved, conflicts: [] });
      toast.show(tx("高级执行保护设置已保存"), { variant: "success" });
    }
  };

  const globalHint = isEditing
    ? settings.values.enabled
      ? tx("可立即暂停；未保存的规则草稿会保留。")
      : tx("编辑规则时不可重新启用；请先保存或退出编辑。")
    : settings.values.enabled
      ? tx("更改立即生效")
      : tx("自动规则已暂停");

  const activationSection = (
    <SettingsSection
      title={tx("插件设置")}
      trailing={<StatusPill
        label={settings.values.enabled ? tx("已启用") : tx("已停用")}
        color={settings.values.enabled ? theme.colors.statusSuccess : theme.colors.foregroundMuted}
        muted={!settings.values.enabled}
        theme={theme}
      />}
    >
      <SettingsCard>
        <SettingsSwitch
          label={tx("启用自动规则")}
          value={settings.values.enabled}
          disabled={settings.saving || (isEditing && !settings.values.enabled)}
          onValueChange={enabled => void save("toggle", { enabled })}
          hint={globalHint}
        />
        {saveFailureBanner("toggle")}
      </SettingsCard>
    </SettingsSection>
  );

  const expanderHeaderStyle = (state: unknown) => {
    const hovered = isHovered(state);
    const pressed = !!state && typeof state === "object" && "pressed" in state && Boolean((state as { pressed?: boolean }).pressed);
    return {
      flexDirection: "row" as const,
      alignItems: "center" as const,
      justifyContent: "space-between" as const,
      gap: 12,
      minHeight: layout.compact ? 50 : 54,
      paddingHorizontal: layout.compact ? 12 : 16,
      paddingVertical: 12,
      backgroundColor: pressed ? theme.colors.surface2 : hovered ? theme.colors.surface1 : theme.colors.surface0,
    };
  };

  const executionSettingsSection = (
    <SettingsSection title={tx("执行设置")}>
      <SettingsCard>
        <View onLayout={event => setContainerWidth(event.nativeEvent.layout.width)} style={{ minWidth: 0 }}>
        <View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tx("压缩等待时长")}
            accessibilityState={{ expanded: timeoutOpen }}
            aria-expanded={timeoutOpen}
            onPress={() => setTimeoutOpen(v => !v)}
            style={expanderHeaderStyle}
          >
            <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600" }}>{tx("压缩等待时长")}</Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontVariant: ["tabular-nums"] }}>
                {remoteCompactTimeout} {tx("秒")}
              </Text>
              <Icon name={timeoutOpen ? "ChevronUp" : "ChevronDown"} size={15} color={theme.colors.foregroundMuted} />
            </View>
          </Pressable>
          {timeoutOpen && <View style={{ paddingHorizontal: layout.compact ? 12 : 16, paddingBottom: 14, gap: 10 }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
              {tx("发送 /compact 后等待压缩开始或完成的基础时长（默认 600 秒，范围 30–600 秒）；检测到压缩仍在进行时自动延长至最长 30 分钟，保存后对之后的恢复生效。")}
            </Text>
            <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
              <View style={{ width: layout.compact ? 116 : 108 }}>
                <RuleInput label={tx("压缩等待时长（秒）")} value={compactTimeoutInput} placeholder="600" theme={theme}
                  disabled={settings.saving || isEditing} invalid={!!compactTimeoutError}
                  onChange={value => {
                    setCompactTimeoutInput(value);
                    setCompactTimeoutError(parseCompactTimeoutSeconds(value).error ?? "");
                  }} />
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel={tx("保存压缩等待时长")}
                disabled={settings.saving || isEditing || !compactTimeoutDirty || !!compactTimeoutError}
                onPress={() => void saveCompactTimeout()}
                style={s => {
                  const disabled = settings.saving || isEditing || !compactTimeoutDirty || !!compactTimeoutError;
                  const hovered = isHovered(s);
                  return [buttonStyle(true), { minHeight: 40, opacity: disabled ? 0.45 : s.pressed ? 0.85 : hovered ? 0.92 : 1 }];
                }}>
                <Text style={{ color: theme.colors.accentForeground, fontSize: 13, fontWeight: "600" }}>{tx("保存等待时长")}</Text>
              </Pressable>
            </View>
            {saveFailureBanner("timeout")}
            {!!compactTimeoutError && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12, lineHeight: 18 }}>{builtin(compactTimeoutError || "")}</Text>}
            {compactTimeoutConflict && <AlertBanner tone="warning" theme={theme} action={<ActionButton theme={theme} label={tx("采用最新值")} onPress={() => { setCompactTimeoutInput(remoteCompactTimeout); setCompactTimeoutBase(remoteCompactTimeout); setCompactTimeoutConflict(false); setCompactTimeoutError(""); }} />}>{tx("压缩等待时长已在其他位置更新为")}{remoteCompactTimeout} {tx("秒，当前保留你的未保存输入；点击「保存」将覆盖，或采用最新值。")}</AlertBanner>}
          </View>}
        </View>

        <View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={tx("高级执行保护")}
            accessibilityState={{ expanded: advancedOpen }}
            aria-expanded={advancedOpen}
            onPress={() => setAdvancedOpen(v => !v)}
            style={expanderHeaderStyle}
          >
            <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600" }}>{tx("高级执行保护")}</Text>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("限频与并发")}</Text>
              <Icon name={advancedOpen ? "ChevronUp" : "ChevronDown"} size={15} color={theme.colors.foregroundMuted} />
            </View>
          </Pressable>
          {advancedOpen && <View style={{ paddingHorizontal: layout.compact ? 12 : 16, paddingBottom: 14, gap: 12 }}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
              {tx("调整单会话恢复限频、压缩并发数、续执行观察超时与稳定窗口。")}
            </Text>
            <View style={{ flexDirection: compactFields ? "column" : "row", gap: 10 }}>
              <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("每小时单会话恢复上限（1–20 次）")}</Text>
                <RuleInput label={tx("每小时单会话恢复上限")} value={advancedInputs.maxRecoveriesPerHourPerAgent} placeholder="3" theme={theme}
                  disabled={settings.saving || isEditing} invalid={!!parsedMaxRecoveries.error}
                  onChange={v => updateAdvancedField("maxRecoveriesPerHourPerAgent", v)} />
              </View>
              <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("全局最大并发压缩数（1–8 个）")}</Text>
                <RuleInput label={tx("全局最大并发压缩数")} value={advancedInputs.maxConcurrentCompactions} placeholder="2" theme={theme}
                  disabled={settings.saving || isEditing} invalid={!!parsedMaxConcurrent.error}
                  onChange={v => updateAdvancedField("maxConcurrentCompactions", v)} />
              </View>
            </View>
            <View style={{ flexDirection: compactFields ? "column" : "row", gap: 10 }}>
              <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("续执行观察超时（30–3600 秒）")}</Text>
                <RuleInput label={tx("续执行观察超时（秒）")} value={advancedInputs.resumeObservationTimeoutSec} placeholder="600" theme={theme}
                  disabled={settings.saving || isEditing} invalid={resumeObservationMs === undefined}
                  onChange={v => updateAdvancedField("resumeObservationTimeoutSec", v)} />
              </View>
              <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("压缩稳定核对窗口（500–5000 毫秒）")}</Text>
                <RuleInput label={tx("压缩稳定核对窗口（毫秒）")} value={advancedInputs.settleWindowMs} placeholder="1000" theme={theme}
                  disabled={settings.saving || isEditing} invalid={!!parsedSettleWindow.error}
                  onChange={v => updateAdvancedField("settleWindowMs", v)} />
              </View>
            </View>
            <View style={{ flexDirection: compactFields ? "column" : "row", alignItems: compactFields ? "stretch" : "flex-end", gap: 10 }}>
              <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{tx("成功后提示上限（1–20 次/小时）")}</Text>
                <RuleInput label={tx("成功后提示上限（次/小时）")} value={advancedInputs.maxHookTurnsPerHour} placeholder="3" theme={theme}
                  disabled={settings.saving || isEditing} invalid={!!parsedMaxHookTurns.error}
                  onChange={v => updateAdvancedField("maxHookTurnsPerHour", v)} />
              </View>
              <Pressable accessibilityRole="button" accessibilityLabel={tx("保存高级执行保护设置")}
                disabled={settings.saving || isEditing || !advancedDirty || !!advancedValidationError}
                onPress={() => void saveAdvancedGuards()}
                style={s => {
                  const disabled = settings.saving || isEditing || !advancedDirty || !!advancedValidationError;
                  const hovered = isHovered(s);
                  return [buttonStyle(true), { minHeight: 40, opacity: disabled ? 0.45 : s.pressed ? 0.85 : hovered ? 0.92 : 1 }];
                }}>
                <Text style={{ color: theme.colors.accentForeground, fontSize: 13, fontWeight: "600" }}>{tx("保存保护参数")}</Text>
              </Pressable>
            </View>
            {saveFailureBanner("advanced")}
            {!!(advancedError || (advancedDirty && advancedValidationError)) && <Text accessibilityRole="alert" style={{ color: theme.colors.statusDanger, fontSize: 12, lineHeight: 18 }}>{builtin(advancedError || advancedValidationError || "")}</Text>}
            {!!advancedConflicts.length && <AlertBanner tone="warning" theme={theme} action={<ActionButton theme={theme} label={tx("采用最新值")} onPress={adoptLatestAdvancedConflicts} />}>{advancedConflicts.map(field => tx(advancedGuardLabels[field])).join("、")}{tx("已在其他位置更新，当前保留你的未保存输入；点击「保存保护参数」将覆盖这些冲突字段，或采用最新值。其他字段的修改已合并。")}</AlertBanner>}
          </View>}
        </View>
        </View>
      </SettingsCard>
    </SettingsSection>
  );

  return { activationSection, executionSettingsSection, ownsSaveStatus,
    clearSaveStatus() { setOwnsSaveStatus(false); setSaveFailure(null); } };
}
