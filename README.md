# Paseo Hook Actions

<img src="assets/icon.png" alt="Paseo Hook Actions" width="96" height="96" />

Automate ordered hook-triggered actions for Paseo agents, starting with out-of-the-box error recovery for Codex turn limits.

By default, only one rule is enabled: when a Codex turn fails with `session_turn_limit_exceeded`, the plugin sends `/compact` in the original session, waits for the compaction event, and submits one continuation prompt. It never forks a session, replays tools, approves permissions, or loops if the limit recurs.

All other automation is opt-in: timeline notes, webhook notifications, custom session metadata updates, automatic tool-permission responses, follow-up prompt chains, and workspace-scoped session startup configuration (system instructions, session environment variables, built-in agent tools `session_context` / `hook_metadata_get` / `hook_metadata_set` / `hook_notify` / `hook_status`, and MCP servers).

> A completed compaction event does not prove that a third-party provider has reset its turn counter. If the continuation still reaches the limit, the plugin stops and reports the incident.

## Install

Requires Paseo daemon `>=0.17.4` with plugins enabled.

### From the Paseo plugin directory (recommended)

```sh
paseo plugin add wvliteam/hook-actions
```

### From a local checkout (development)

```sh
git clone https://github.com/wvliteam/paseo-hook-actions.git
cd paseo-hook-actions
npm ci
paseo plugin install /absolute/path/to/paseo-hook-actions
```

See [the browser preview guide](preview/README.md) for the standalone settings preview.

The repository and package are named `paseo-hook-actions`, and the registry listing ID is `wvliteam/hook-actions`. The runtime plugin ID remains `paseo-turn-limit-recovery` to preserve existing settings and recovery journals.

## Controls

The settings and status UI follows the host language, supporting Simplified Chinese and English; other languages fall back to English. Chinese control names below are reference labels and appear translated in an English UI.

- **Settings -> Plugins -> Paseo Hook Actions -> 插件设置**: toggle **启用自动规则**, manage reusable actions under **动作管理** and webhook/MCP targets under **通知与 MCP**, edit **失败规则** and **其他事件规则** (or start from built-in rule presets in **新增规则**), and test drafts with **预览匹配** in **更多规则操作**. Drag the row grip (or activate it via tap/keyboard) in edit mode to reorder priority, then select **保存规则** to apply.
- **Save boundaries**: the global switch takes effect immediately and is locked while a rule is being edited. Rule changes remain in a draft until **保存规则**; a failed save preserves that draft for retry. Opening a rule directly also records its original revision so external changes cannot be silently overwritten.
- **Rule editing**: edit action parameters inline, or select **转为内联编辑** to make an independent copy of a saved action. Copying either kind of rule creates a disabled rule with a unique ID. Other event rules support search, event and enabled-state filters; tap or keyboard priority selection still includes the full list while filtered, and dragging is disabled until filters are cleared.
- **Advanced execution guards (高级执行保护)**: configure recovery limits, concurrent compactions, continuation observation, settlement and follow-up prompt budgets. Each settings form keeps its own draft. Advanced guards merge external changes per field; **采用最新值** replaces only conflicting fields. See [the parameter reference](HOOKS-ACTIONS.zh-CN.md#11-高级执行保护) for units, ranges and defaults.
- **Webhook checks**: select **发送测试通知** in a target editor to send the current draft from the daemon before saving. This sends a real request. Editing the connection clears old results and prevents late responses from replacing the current result.
- **Agent panel (规则执行状态)**: inspect the current incident and, by default, the latest 20 executions. Use **加载更多记录** to fetch older pages or **重新读取原始记录** to bypass the display cache and restart from the first page. Filter loaded records by event or result, manually retry a confirmed limit error, release uncertain workflow locks, or cancel pending automatic work. SDK acceptance and manual release have separate labels from confirmed completion. You can also open it via the **查看规则执行状态** Command Center action when an agent is active.
- **Slash commands**:
  - `/hook-input <task>`: submit a task with a verifiable user-input receipt for success follow-up model prompts (pure feedback rules on completed turns work without this command).
  - `/turn-limit-status`, `/turn-limit-retry`, `/turn-limit-cancel`: inspect, retry, or cancel recovery actions.

## Safety and storage

- Background agents are skipped. Only the first enabled matching rule runs per event, except timeout escalations (`slowTurn` / `slowRequest`), where each due rule can fire once per turn or request in priority order.
- Permission auto-responses apply only to `tool` requests and re-validate the live request snapshot, options, workspace, and rule immediately before submission. Invalid or oversized request fields block automatic responses.
- Journals, workflow locks, and execution history are stored under `$PASEO_HOME/plugin-data/paseo-turn-limit-recovery/` (mode `0700` directories, mode `0600` files); `PASEO_HOME` defaults to `~/.paseo` when unset. Matched rule snapshots and selected request facts (commands, paths, URLs, option labels) are persisted; full chat history, raw permission input objects, and resolved connection credentials are not written to disk.
- Uncertain deliveries are never retried automatically. Configurable execution guards default to a 10-minute compact timeout, 10-minute resume observation window, 1-second settlement window, 2 concurrent compactions, 3 recoveries per session per hour, and 3 follow-up model prompts per rule and session per hour.
- Detailed terminal records in each agent's hook and recovery history are periodically limited to the newest 100 records within 30 days. Pending or uncertain executions and hook records referenced by active model work or live receipts are protected. Execution identities remain in a separate deduplication ledger after hook logs are pruned; pruning display history does not enable event replay.

## Documents

- [Hooks, actions, and configurable parameters (Chinese)](HOOKS-ACTIONS.zh-CN.md)
- [Rule configuration, examples, and compatibility (Chinese)](RULES.md)
- [Architecture and recovery design (Chinese)](DESIGN.md)
- [Standalone H5 settings preview](preview/README.md)

## Validation

```sh
npm run typecheck
npm test
npm run build:preview
npm run test:install
npm run test:smoke
```

`test:install` verifies that a clean release checkout without `node_modules` builds and runs on an isolated Paseo daemon. `test:smoke` starts an isolated daemon and fake Codex app-server without external provider network requests. Both require the `paseo` CLI.
