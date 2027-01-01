import { randomUUID } from "node:crypto";
import type { PluginHookRequests, PluginHookWorkspace } from "@getpaseo/plugin/server";
import type { RecoverySettings } from "../shared/contracts";
import type { Facts, WorkspaceEvent } from "../shared/event-catalog";
import { parameterFields } from "../shared/execution-contract";
import { evaluateHookRule, hookActions, renderActions, selectHookRule, workspaceEventFields } from "../shared/hook-actions";
import { RegexWorkBudget, REGEX_BUDGET_REASON } from "../shared/safe-regex";
import type { Controller } from "./controller";
import { deliverWorkspaceNotification, NOTIFY_QUOTA_EXCEEDED, NotificationNotSent, refundNotificationQuota } from "./feedback";
import { applyInitialMetadata } from "./metadata";
import { ruleVersion } from "./recovery";
import type { PaseoApi } from "./sdk-types";
import { terminal } from "./store";

const AGENT_PAGE_SIZE = 100;

type NotificationEvent = "workspaceCreated" | "workspaceArchived";

function matchWorkspaceRule(settings: RecoverySettings, event: WorkspaceEvent,
  facts: Facts, workspaceId?: string) {
  const selection = selectHookRule(settings.hookRules, event, undefined, workspaceId, facts, settings.actionLists);
  if (selection.status === "budget-exhausted") throw new Error(REGEX_BUDGET_REASON);
  if (selection.status === "matched") return selection.rule;
}

export class WorkspaceHooks {
  constructor(private controller: Controller) {}

  async beforeCreate(request: PluginHookRequests["workspace.create.before"], signal: AbortSignal) {
    const settings = await this.controller.settings();
    if (!settings.enabled || signal.aborted) return;
    const { source } = request;
    let cwd: string | undefined;
    if (source.kind === "directory") cwd = source.path;
    if (source.kind === "worktree") cwd = source.cwd;
    const workspace = {
      sourceKind: source.kind,
      name: request.title,
      metadata: request.metadata,
      projectId: "projectId" in source ? source.projectId : undefined,
      cwd,
    };
    const facts = workspaceEventFields("workspaceCreating", { workspace });
    const rule = matchWorkspaceRule(settings, "workspaceCreating", facts);
    if (!rule) return;
    const result = { ...request };
    const actions = hookActions(rule, settings.actionLists);
    for (const action of renderActions(actions, facts, "workspaceCreating")) {
      if (action.type === "workspaceTitle") result.title = action.text;
      else if (action.type === "metadata.set") result.metadata = applyInitialMetadata(result.metadata, action);
      else throw new Error("工作区创建前的动作无效");
    }
    return result;
  }

  // A preview and a non-forced archive run the same check. Only read state here.
  async beforeArchive(workspace: PluginHookWorkspace, paseo: PaseoApi, signal: AbortSignal) {
    const settings = await this.controller.settings();
    if (!settings.enabled || signal.aborted) return;
    const budget = new RegexWorkBudget();
    let activity: Awaited<ReturnType<typeof this.readActivity>> | undefined;
    let recovery: Awaited<ReturnType<typeof this.readRecovery>> | undefined;
    const loadFields = async (fields: string[]) => {
      const needsRecovery = fields.includes("workspace.hasActiveRecovery") || fields.includes("workspace.hasUncertainRecovery");
      const needsAgents = fields.includes("workspace.hasRunningAgents") || fields.includes("workspace.hasPendingPermissions");
      if (needsAgents || needsRecovery) {
        activity ??= await this.readActivity(workspace.id, paseo, signal);
      }
      if (needsRecovery && activity) recovery ??= await this.readRecovery(activity.agentIds, signal);
      return workspaceEventFields("workspaceArchiving", { workspace: { ...workspace, ...activity, ...recovery } });
    };
    for (const rule of settings.hookRules) {
      if (!rule.enabled || rule.event !== "workspaceArchiving") continue;
      if (rule.workspaceIds && !rule.workspaceIds.includes(workspace.id)) continue;
      const conditions = rule.tests?.flat() ?? [];
      const facts = await loadFields(conditions.map(condition => condition.field));
      if (signal.aborted) return;
      const result = evaluateHookRule(rule, rule.event, undefined, workspace.id, facts, settings.actionLists, budget);
      if (result.budgetExhausted) throw new Error(REGEX_BUDGET_REASON);
      if (!result.matches) continue;

      const actions = hookActions(rule, settings.actionLists);
      const inputs = await loadFields(actions.flatMap(parameterFields));
      if (signal.aborted) return;
      const warnings = renderActions(actions, inputs, rule.event).map(action => {
        if (action.type !== "workspaceWarning") throw new Error("归档前只能返回警告");
        return { code: rule.id, message: action.text };
      });
      return { warnings };
    }
  }

  private async readActivity(workspaceId: string, paseo: PaseoApi, signal: AbortSignal) {
    const agentIds: string[] = [];
    let hasRunningAgents = false;
    let hasPendingPermissions = false;
    let cursor: string | undefined;
    do {
      if (signal.aborted) return;
      const page = await paseo.agents.list({
        filter: { workspaceId, includeBackground: true },
        page: { cursor, limit: AGENT_PAGE_SIZE },
        signal,
      });
      for (const { agent } of page.entries) {
        agentIds.push(agent.id);
        hasRunningAgents ||= agent.status === "running";
        hasPendingPermissions ||= agent.pendingPermissions.length > 0;
      }
      cursor = page.pageInfo.nextCursor ?? undefined;
    } while (cursor);
    return { agentIds, hasRunningAgents, hasPendingPermissions };
  }

  private async readRecovery(agentIds: string[], signal: AbortSignal) {
    let hasActiveRecovery = false;
    let hasUncertainRecovery = false;
    for (const id of agentIds) {
      if (signal.aborted) return;
      const status = await this.controller.inspect(id);
      const unfinished = status.phase !== "idle" && !terminal.has(status.phase);
      hasActiveRecovery ||= this.controller.busy(id) || unfinished;
      hasUncertainRecovery ||= status.phase === "uncertain";
      if (hasActiveRecovery && hasUncertainRecovery) break;
    }
    return { hasActiveRecovery, hasUncertainRecovery };
  }

  async notify(event: NotificationEvent, workspace: PluginHookWorkspace, signal: AbortSignal) {
    const settings = await this.controller.settings();
    if (!settings.enabled || signal.aborted) return;
    const facts = workspaceEventFields(event, { workspace });
    const rule = matchWorkspaceRule(settings, event, facts, workspace.id);
    if (!rule) return;
    const actions = hookActions(rule, settings.actionLists);
    const revision = ruleVersion(rule, settings.actionLists);
    const workspaceId = workspace.id;
    for (const action of renderActions(actions, facts, event)) {
      if (action.type !== "notify") throw new Error("工作区创建或归档后只能发送通知");
      const config = await this.controller.settings();
      if (!config.enabled || signal.aborted) return;
      const current = matchWorkspaceRule(config, event, facts, workspaceId);
      if (!current || ruleVersion(current, config.actionLists) !== revision) return;
      const quota = action.maxPerHour === undefined ? undefined :
        await this.controller.hooks.reserveNotificationAttempt({ workspaceId }, rule.id, action.maxPerHour);
      if (action.maxPerHour !== undefined && !quota) {
        console.warn(NOTIFY_QUOTA_EXCEEDED, { workspaceId, ruleId: rule.id });
        return;
      }
      try {
        await deliverWorkspaceNotification({ action, config, deliveryId: randomUUID(), event, workspaceId, signal });
      } catch (error) {
        if (error instanceof NotificationNotSent) await refundNotificationQuota(quota);
        throw error;
      }
    }
  }
}
