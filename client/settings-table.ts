import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import type { PressableStateCallbackType } from "react-native";

export function settingsTableStyles({ colors }: PluginSurfaceProps["theme"], saving: boolean) {
  const row = { flexDirection: "row", alignItems: "center", paddingHorizontal: 12, gap: 12 } as const;
  return {
    frame: { borderWidth: 1, borderColor: colors.border, borderRadius: 8, overflow: "hidden" },
    header: { ...row, minHeight: 40, backgroundColor: colors.surface1, borderBottomWidth: 1, borderColor: colors.border },
    heading: { color: colors.foregroundMuted, fontSize: 12, fontWeight: "600" },
    row: { ...row, minHeight: 64, backgroundColor: colors.surface0 },
    action: ({ pressed }: PressableStateCallbackType) => ({
      width: 44, height: 44, alignItems: "center", justifyContent: "center", borderRadius: 6,
      backgroundColor: pressed ? colors.surface2 : "transparent", opacity: saving ? 0.5 : 1,
    } as const),
  } as const;
}
