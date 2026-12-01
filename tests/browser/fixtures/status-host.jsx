import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RecoveryPanel } from "../../../client/status";

const requests = [];
const callRpc = input => new Promise((resolve, reject) => requests.push({ input, resolve, reject }));
const readHistory = async () => host.history;
export const useRpc = contract => contract.name === "hooks.history" ? readHistory : callRpc;
export const useWorkspaces = () => [];
export const useWorkspace = () => null;
export function useAgent() {
  const [metadata, setMetadata] = useState(null);
  host.publish = setMetadata;
  return metadata;
}

export const SettingsCard = ({ children }) => children;
export const SettingsSection = SettingsCard;
export const Icon = () => null;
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

export const host = {
  requests,
  history: [],
  publish: null,
  open(agentId) {
    queryClient.clear();
    root.render(<QueryClientProvider client={queryClient}><RecoveryPanel params={{ agentId }} theme={defaultTheme} layout={{ compact: false }} /></QueryClientProvider>);
  },
};
