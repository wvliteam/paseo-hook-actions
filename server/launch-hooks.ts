import { realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type {
  PluginCommandRunRequest,
  PluginHookWorktree,
  PluginTerminalCreateRequest,
  PluginWorktreeCreateRequest,
} from "@getpaseo/plugin/server";
import type { LaunchEvent } from "../shared/event-catalog";
import { hookActions, launchEventFields, renderActions, selectHookRule, type EventFields } from "../shared/hook-actions";
import { REGEX_BUDGET_REASON } from "../shared/safe-regex";
import type { Controller } from "./controller";

type LaunchRequests = {
  terminalCreating: PluginTerminalCreateRequest;
  commandRunning: PluginCommandRunRequest;
};

async function checkWorktreePath(directory: string, path: string) {
  const root = await realpath(directory);
  const resolved = await realpath(join(root, path));
  const location = relative(root, resolved);
  if (location === ".." || location.startsWith(".." + sep) || isAbsolute(location)) {
    throw new Error("要求的路径指向工作树外部：" + path);
  }
}

export class LaunchHooks {
  constructor(private controller: Pick<Controller, "settings">) {}

  private async readActions(
    event: LaunchEvent,
    fields: EventFields,
    signal: AbortSignal,
    workspaceId?: string | null,
  ) {
    const settings = await this.controller.settings();
    if (!settings.enabled || signal.aborted) return;
    const selection = selectHookRule(settings.hookRules, event, undefined, workspaceId, fields, settings.actionLists);
    if (selection.status === "budget-exhausted") throw new Error(REGEX_BUDGET_REASON);
    if (selection.status !== "matched") return;
    const actions = hookActions(selection.rule, settings.actionLists);
    return renderActions(actions, fields, event);
  }

  async beforeWorktree(request: PluginWorktreeCreateRequest, signal: AbortSignal) {
    const fields = launchEventFields("worktreeCreating", { request });
    const actions = await this.readActions("worktreeCreating", fields, signal);
    if (!actions) return;
    const result = { ...request };
    for (const action of actions) {
      if (action.type === "deny") throw new Error(action.text);
      if (action.type !== "worktreeSet") throw new Error("工作树创建前的动作无效");
      result[action.key] = action.value;
    }
    return result;
  }

  async afterWorktree(worktree: PluginHookWorktree, signal: AbortSignal) {
    const fields = launchEventFields("worktreeCreated", { worktree });
    const actions = await this.readActions("worktreeCreated", fields, signal);
    if (!actions) return;
    for (const action of actions) {
      if (action.type === "deny") throw new Error(action.text);
      if (action.type !== "requirePath") throw new Error("工作树创建后的动作无效");
      await checkWorktreePath(worktree.path, action.path);
    }
  }

  async beforeLaunch<Event extends keyof LaunchRequests>(
    event: Event,
    request: LaunchRequests[Event],
    signal: AbortSignal,
  ) {
    const fields = launchEventFields(event, { request });
    const actions = await this.readActions(event, fields, signal, request.workspaceId);
    if (!actions) return;
    const result = { ...request };
    for (const action of actions) {
      switch (action.type) {
        case "env":
          result.env = { ...result.env, [action.key]: action.value };
          break;
        case "wrap":
          result.wrap = [action.executable, ...action.args];
          break;
        case "deny":
          throw new Error(action.text);
        default:
          throw new Error("终端或命令启动前的动作无效");
      }
    }
    return result;
  }
}
