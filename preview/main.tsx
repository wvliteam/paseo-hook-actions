import { useEffect, useState, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { RecoverySettingsScreen } from "../client/settings";
import { PreviewSettingsProvider, usePreviewSettings } from "./settings-store";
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
        <div className="heading-icon" aria-hidden="true"><svg width="27" height="27" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6l-8-3Z" /><path d="m8.5 12 2.3 2.3 4.7-4.7" /></svg></div>
        <div><div className="eyebrow">PASEO / RECOVERY RULES</div><h1>自定义规则管理</h1><p>设置匹配条件，编排恢复动作，在原会话中继续任务。</p></div>
      </header>
      <RecoverySettingsScreen theme={theme} layout={{ compact, platform: "web" }} host={{ id: "h5-preview", label: "H5 预览" }} />
      <footer className="preview-footer">复用插件配置页与规则编辑器；宿主控件使用 Web 适配，保存仅作用于当前浏览器。</footer>
    </main>
  </div>;
}

createRoot(document.getElementById("root")!).render(<PreviewSettingsProvider><App /></PreviewSettingsProvider>);
