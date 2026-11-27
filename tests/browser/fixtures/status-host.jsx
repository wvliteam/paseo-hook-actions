import React, { useState } from "react";
import { createRoot } from "react-dom/client";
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
export const host = {
  requests,
  history: [],
  publish: null,
  open(agentId) {
    root.render(<RecoveryPanel params={{ agentId }} theme={{ colors: {} }} layout={{ compact: false }} />);
  },
};
