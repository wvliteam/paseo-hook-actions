import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import type { PressableStateCallbackType } from "react-native";
import { actionSizeForLayout, isHovered, UI_FONT, UI_HEIGHT, UI_RADIUS } from "./ui-primitives";

export function settingsTableStyles({ colors }: PluginSurfaceProps["theme"], saving: boolean, compact = false) {
  const row = { flexDirection: "row", alignItems: "center", paddingHorizontal: 14, gap: 14 } as const;
  const actionSize = actionSizeForLayout(compact);
  return {
    actionSize,
    frame: { borderWidth: 1, borderColor: colors.border, borderRadius: UI_RADIUS.lg, overflow: "hidden", backgroundColor: colors.surface0 },
    header: { ...row, minHeight: UI_HEIGHT.compact, backgroundColor: colors.surface1, borderBottomWidth: 1, borderColor: colors.border },
    heading: { color: colors.foregroundMuted, fontSize: UI_FONT.caption, fontWeight: "600", letterSpacing: 0.3 },
    row: { ...row, minHeight: 62, paddingVertical: 10, backgroundColor: colors.surface0 },
    action: (state: PressableStateCallbackType) => {
      const hovered = isHovered(state);
      return {
        width: actionSize,
        height: actionSize,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: UI_RADIUS.md,
        backgroundColor: state.pressed ? colors.surface2 : hovered ? colors.surface1 : "transparent",
        opacity: saving ? 0.5 : 1,
      } as const;
    },
  } as const;
}
