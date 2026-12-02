import type { PaseoAgent, PaseoAgentHandle, PaseoAgentTimelineEvent } from "./sdk-types";
import type { PluginHookEvents } from "@getpaseo/plugin/server";
export type TurnEvent = PluginHookEvents["agent.turn.after"];
export type Page = Awaited<ReturnType<PaseoAgentHandle["timeline"]["refetch"]>>;
export type Entry = Page["entries"][number];
export type Live = PaseoAgentTimelineEvent;
export interface Session {
  readonly id: string;
  snapshot(): Promise<PaseoAgent>;
  commands(): Promise<boolean>;
  page(): Promise<Page>;
  after(epoch: string, seq: number): Promise<Page>;
  observe(listener: (event: Live) => void): { ready: Promise<unknown>; close(): void };
  send(text: string, messageId: string): Promise<void>;
  setMetadata?: PaseoAgentHandle["setMetadata"];
  appendNote(id: string, text: string): Promise<void>;
  publishHookExecution?(status: import("../shared/contracts").HookExecutionStatus): Promise<void>;
  publish(status: import("./store").Journal): Promise<void>;
}

export class DeliveryUncertain extends Error {}
