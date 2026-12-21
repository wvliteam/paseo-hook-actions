import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { KeyboardAvoidingView, Modal as NativeModal, Pressable, Text, View } from "react-native";
import { useI18n } from "./i18n";
import { isDarkSurface, withAlpha } from "./ui-primitives";

/** Android editor window; the last opened native dialog owns system Back. */
export function AndroidEditorDialog({ title, theme, open, onClose, onBack, children }: {
  title: string;
  theme: PluginSurfaceProps["theme"];
  open: boolean;
  onClose(): void;
  onBack(): void;
  children: ReactNode;
}) {
  const { locale } = useI18n();
  // The native dialog requests closure before dismissing and its window resizes
  // for the Android IME where the host allows it. Avoid the keyboard explicitly
  // on edge-to-edge Android, where the dialog can keep its full window height.
  const colors = theme.colors;
  // This dismisses a dialog; the shared “关闭” catalog entry names a switch state (Off).
  const closeLabel = locale === "en" ? "Close" : "关闭";
  const scrim = withAlpha(isDarkSurface(colors.surface0) ? colors.surface0 : colors.foreground, 0.45);
  return <NativeModal accessibilityLabel={title} visible={open} transparent animationType="fade" onRequestClose={onBack}>
    <KeyboardAvoidingView behavior="height" style={{ flex: 1, justifyContent: "flex-end", alignItems: "center" }}>
      <Pressable importantForAccessibility="no" onPress={onClose}
        style={{ position: "absolute", top: 0, right: 0, bottom: 0, left: 0, backgroundColor: scrim }} />
      <View testID="android-editor-dialog" style={{ height: "92%", width: "100%", maxWidth: 660, minHeight: 0, overflow: "hidden",
        borderTopLeftRadius: 18, borderTopRightRadius: 18, backgroundColor: colors.surface0 }}>
        <View style={{ flexShrink: 0, minHeight: 52, paddingHorizontal: 16, flexDirection: "row", alignItems: "center",
          gap: 8, borderBottomWidth: 1, borderBottomColor: colors.border }}>
          <Text accessibilityRole="header" style={{ flex: 1, color: colors.foreground, fontSize: 17, fontWeight: "600" }}>{title}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={closeLabel} onPress={onClose}
            style={{ minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" }}>
            <Icon name="X" size={18} color={colors.foregroundMuted} />
          </Pressable>
        </View>
        <View style={{ flex: 1, minHeight: 0 }}>{children}</View>
      </View>
    </KeyboardAvoidingView>
  </NativeModal>;
}
