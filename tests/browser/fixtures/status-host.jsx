import { matchesHistoryFilter } from "../../../shared/history-filter";
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RecoveryPanel } from "../../../client/status";
import { UiLocaleProvider } from "../../../client/i18n";

const requests = [];
const callRpc = input => new Promise((resolve, reject) => requests.push({ input, resolve, reject }));
const readHistory = async () => host.history;
const readHistoryPage = async (input = {}) => {
  host.historyCalls.push(input);
  if (host.holdNextHistoryRead) {
    host.holdNextHistoryRead = false;
    await new Promise(resolve => { host.resumeHistoryRead = resolve; });
  }
  if (host.rebuildError && input.rebuild) throw new Error("fixture: rebuild failed");
  const rows = host.history.filter(row => matchesHistoryFilter(row, input.filter));
  const start = input.rebuild ? 0 : Number(input.cursor ?? 0);
  const limit = input.limit ?? 20;
  const end = start + limit;
  if (host.partial) return { records: rows.slice(start, end), nextCursor: null, partial: true };
  return { records: rows.slice(start, end), nextCursor: end < rows.length ? String(end) : null };
};
async function readHookActivity({ agentId }) {
  if (!host.hookActivity.has(agentId)) throw new Error("fixture: activity RPC unavailable");
  return host.hookActivity.get(agentId);
}
export const useRpc = contract => contract.name === "hooks.history" ? readHistory
  : contract.name === "hooks.history-page" ? readHistoryPage
  : contract.name === "hooks.activity" ? readHookActivity
  : contract.name === "hooks.observe-rules" ? async input => {
    host.observationCalls.push(input);
    if (input.operation === "read" && host.failObservationReads > 0) {
      host.failObservationReads--;
      throw new Error("fixture: temporary observation read failure");
    }
    if (input.operation !== "read") {
      host.observation = input.operation === "start"
        ? { state: "active", windowId: "fixture-" + ++host.observationGeneration, startedAt: Date.now(), expiresAt: Date.now() + 60_000, entries: [] }
        : { state: "off", startedAt: null, expiresAt: null, entries: [] };
    }
    if (input.operation === "read" && host.holdObservationRead) {
      const snapshot = structuredClone(host.observation);
      return new Promise(resolve => { host.resumeObservationRead = () => resolve(snapshot); });
    }
    return host.observation;
  } : callRpc;
export const useAgents = () => [];
export const useWorkspaces = () => [];
export const useWorkspace = () => null;
export function useAgent() {
  const [metadata, setMetadata] = useState(null);
  host.publish = setMetadata;
  return metadata;
}

export const SettingsCard = ({ children }) => children;
export const SettingsSection = ({ children, trailing }) => <>{trailing}{children}</>;
export const Icon = () => null;
export const SettingsSwitch = () => null;
export const Modal = Object.assign(SettingsCard, { Content: SettingsCard });
export const useToast = () => ({ show() {} });
export const copyText = text => typeof navigator !== "undefined" && navigator.clipboard?.writeText
  ? navigator.clipboard.writeText(text)
  : Promise.reject(new Error("Clipboard unavailable"));
export function SettingsAction({ disabled, onPress, actionLabel }) {
  return <button disabled={disabled} onClick={onPress}>{actionLabel}</button>;
}

const root = createRoot(document.getElementById("root"));
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
const defaultTheme = {
  colors: {
    surface0: "#ffffff",
    surface1: "#f5f5f5",
    surface2: "#e5e5e5",
    border: "#d4d4d4",
    foreground: "#171717",
    foregroundMuted: "#737373",
    accent: "#2563eb",
    statusSuccess: "#16a34a",
    statusWarning: "#d97706",
    statusDanger: "#dc2626",
  },
};
function Surface({ agentId, locale }) {
  const [language, setLanguage] = useState(locale);
  host.setLanguage = setLanguage;
  return <UiLocaleProvider locale={language}><RecoveryPanel params={{ agentId }} theme={defaultTheme} layout={{ compact: false }} /></UiLocaleProvider>;
}

export const host = {
  requests,
  observationCalls: [],
  observationGeneration: 0,
  failObservationReads: 0,
  observation: { state: "off", startedAt: null, expiresAt: null, entries: [] },
  history: [],
  hookActivity: new Map(),
  historyCalls: [],
  publish: null,
  open(agentId, locale = "zh-CN") {
    queryClient.clear();
    root.render(<QueryClientProvider client={queryClient}><Surface key={agentId} agentId={agentId} locale={locale} /></QueryClientProvider>);
  },
};
