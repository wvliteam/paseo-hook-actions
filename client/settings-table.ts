import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import type { PressableStateCallbackType } from "react-native";

export function settingsTableStyles({ colors }: PluginSurfaceProps["theme"], saving: boolean) {
  const row = { flexDirection: "row", alignItems: "center", paddingHorizontal: 14, gap: 14 } as const;
  return {
    frame: { borderWidth: 1, borderColor: colors.border, borderRadius: 10, overflow: "hidden", backgroundColor: colors.surface0 },
    header: { ...row, minHeight: 38, backgroundColor: colors.surface1, borderBottomWidth: 1, borderColor: colors.border },
    heading: { color: colors.foregroundMuted, fontSize: 11, fontWeight: "600", letterSpacing: 0.3 },
    row: { ...row, minHeight: 62, paddingVertical: 10, backgroundColor: colors.surface0 },
    action: (state: PressableStateCallbackType) => {
      const hovered = "hovered" in state && Boolean((state as { hovered?: boolean }).hovered);
      return {
        width: 36,
        height: 36,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 8,
        backgroundColor: state.pressed ? colors.surface2 : hovered ? colors.surface1 : "transparent",
        opacity: saving ? 0.5 : 1,
      } as const;
    },
  } as const;
}
