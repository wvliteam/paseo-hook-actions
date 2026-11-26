import { useEffect, useState, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { RecoverySettingsScreen } from "../client/settings";
import { PreviewSettingsProvider, usePreviewSettings } from "./settings-store";
import { PreviewToastViewport } from "./host-ui";
import hookSvg from "../client/hook.svg?raw";
import "./styles.css";

const themes: Record<"light" | "dark", PluginSurfaceProps["theme"]> = {
  light: { colors: { surface0: "#ffffff", surface1: "#f7f9fc", surface2: "#e6ebf3", border: "#e1e7f0", foreground: "#17263f", foregroundMuted: "#687a94", accent: "#3566f5", accentForeground: "#ffffff", statusSuccess: "#009c73", statusWarning: "#bb7100", statusDanger: "#cf3d4c" } },
  dark: { colors: { surface0: "#111820", surface1: "#18212d", surface2: "#293648", border: "#293648", foreground: "#e5ecf7", foregroundMuted: "#9aadc7", accent: "#7ba1ff", accentForeground: "#101c38", statusSuccess: "#4bd6ab", statusWarning: "#e8b45f", statusDanger: "#fb8995" } },
};

function App() {
  const [appearance, setAppearance] = useState<"light" | "dark">("light");
  const [compact, setCompact] = useState(() => window.innerWidth < 720);
  const { resetDemo, saved } = usePreviewSettings();
  useEffect(() => {
    const query = window.matchMedia("(max-width: 719px)");
    const update = () => setCompact(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const theme = themes[appearance];
  const style = Object.fromEntries(Object.entries(theme.colors).map(([key, value]) => ["--" + key, value])) as CSSProperties;
  return <div className="preview-app" data-theme={appearance} style={style}>
    <div className="preview-toolbar">
      <span><span className="preview-dot" />H5 预览<span className="preview-note"> · 浏览器演示数据</span></span>
      <div className="preview-actions">
        <span role="status" className="save-status">{saved ? "已保存预览数据" : "独立预览环境"}</span>
        <button onClick={resetDemo}>重置演示</button>
        <button aria-label="切换配色" aria-pressed={appearance === "dark"} onClick={() => setAppearance(appearance === "light" ? "dark" : "light")}>{appearance === "light" ? "深色模式" : "浅色模式"}</button>
      </div>
    </div>
    <main className="preview-main">
      <header className="page-heading">
        <div className="heading-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: hookSvg }} />
        <div><div className="eyebrow">HOOKS / CONDITIONS / ACTIONS</div><h1>Paseo Hook Actions</h1><p>配置触发条件，按规则执行动作链。</p></div>
      </header>
      <RecoverySettingsScreen theme={theme} layout={{ compact, platform: "web" }} host={{ id: "h5-preview", label: "H5 预览" }} />
      <footer className="preview-footer">复用插件配置页与规则编辑器；宿主控件使用 Web 适配，保存仅作用于当前浏览器。</footer>
    </main>
    <div id="preview-overlays" />
    <PreviewToastViewport />
  </div>;
}

createRoot(document.getElementById("root")!).render(<PreviewSettingsProvider><App /></PreviewSettingsProvider>);
