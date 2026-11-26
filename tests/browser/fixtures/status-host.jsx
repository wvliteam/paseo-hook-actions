import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { RecoveryPanel } from "../../../client/status";

const requests = [];
const callRpc = () => new Promise((resolve, reject) => requests.push({ resolve, reject }));
export const useRpc = () => callRpc;
export function useAgent() {
  const [metadata, setMetadata] = useState(null);
  host.publish = setMetadata;
  return metadata;
}

export const SettingsCard = ({ children }) => children;
export const SettingsSection = SettingsCard;
export function SettingsAction({ disabled, onPress, actionLabel }) {
  return <button disabled={disabled} onClick={onPress}>{actionLabel}</button>;
}

const root = createRoot(document.getElementById("root"));
export const host = {
  requests,
  publish: null,
  open(agentId) {
    root.render(<RecoveryPanel params={{ agentId }} theme={{ colors: {} }} layout={{ compact: false }} />);
  },
};
