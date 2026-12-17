import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { RecoverySettingsScreen } from "../client/settings";
import { PreviewSettingsProvider, usePreviewSettings } from "./settings-store";
import { PreviewToastViewport } from "./host-ui";
import { UiLocaleProvider } from "../client/i18n";
import { uiLocale, uiText, type UiLocale } from "../shared/i18n";
import hookSvg from "../client/hook.svg?raw";
import "./styles.css";

const themes: Record<"light" | "dark", PluginSurfaceProps["theme"]> = {
  light: {
    colors: {
      surface0: "#ffffff",
      surface1: "#f5f7fb",
      surface2: "#ebeff6",
      border: "#dfe5ef",
      foreground: "#0f172a",
      foregroundMuted: "#5b6b82",
      accent: "#2563eb",
      accentForeground: "#ffffff",
      statusSuccess: "#059669",
      statusWarning: "#c26d00",
      statusDanger: "#dc2626",
    },
  },
  dark: {
    colors: {
      surface0: "#131926",
      surface1: "#0b0f17",
      surface2: "#1d2638",
      border: "#253147",
      foreground: "#edf2fb",
      foregroundMuted: "#8e9fb9",
      accent: "#4f7cff",
      accentForeground: "#ffffff",
      statusSuccess: "#34d399",
      statusWarning: "#f5b942",
      statusDanger: "#f87171",
    },
  },
};

function App() {
  const [language, setLanguage] = useState<UiLocale>(() => uiLocale(new URLSearchParams(window.location.search).get("lang") ?? undefined));
  const tx = (source: string) => uiText(source, language);
  const [appearance, setAppearance] = useState<"light" | "dark">("light");
  const [compact, setCompact] = useState(() => window.innerWidth < 720);
  const { resetDemo, saved, saveFailed } = usePreviewSettings();
  useEffect(() => {
    const query = window.matchMedia("(max-width: 719px)");
    const update = () => setCompact(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const theme = themes[appearance];
  const style = Object.fromEntries(Object.entries(theme.colors).map(([key, value]) => ["--" + key, value])) as CSSProperties;
  return <UiLocaleProvider locale={language}><div className="preview-app" data-theme={appearance} lang={language} style={style}>
    <div className="preview-toolbar">
      <div className="preview-toolbar-inner">
        <span className="preview-env-pill"><span className="preview-dot" />{tx("H5 预览")}<span className="preview-note">{tx(" · 浏览器演示数据")}</span></span>
        <div className="preview-actions">
          <span role="status" className={`save-status${saved && !saveFailed ? " is-saved" : ""}`}>{tx(saveFailed ? "预览数据未保存" : saved ? "已保存预览数据" : "独立预览环境")}</span>
          <button aria-label={tx("切换语言")} onClick={() => setLanguage(current => current === "en" ? "zh-CN" : "en")}>{language === "en" ? "简体中文" : "English"}</button>
          <button onClick={resetDemo}>{tx("重置演示")}</button>
          <button aria-label={tx("切换配色")} aria-pressed={appearance === "dark"} onClick={() => setAppearance(appearance === "light" ? "dark" : "light")}>{tx(appearance === "light" ? "深色模式" : "浅色模式")}</button>
        </div>
      </div>
    </div>
    <main className="preview-main">
      <header className="page-heading">
        <div className="heading-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: hookSvg }} />
        <div className="heading-copy">
          <div className="eyebrow">HOOKS · CONDITIONS · ACTIONS</div>
          <h1>Paseo Hook Actions</h1>
          <p>{tx("配置自动化触发条件与可复用动作，按优先级顺序执行恢复与事件响应链。")}</p>
        </div>
      </header>
      <RecoverySettingsScreen theme={theme} layout={{ compact, platform: "web" }} host={{ id: "h5-preview", label: tx("H5 预览") }} />
      <footer className="preview-footer">{tx("复用插件配置页与规则编辑器；宿主控件使用 Web 适配，保存仅作用于当前浏览器。")}</footer>
    </main>
    <div id="preview-overlays" />
    <PreviewToastViewport />
  </div></UiLocaleProvider>;
}

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
createRoot(document.getElementById("root")!).render(<QueryClientProvider client={queryClient}><PreviewSettingsProvider><App /></PreviewSettingsProvider></QueryClientProvider>);
