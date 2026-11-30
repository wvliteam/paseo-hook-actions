# Paseo Hook Actions

<img src="assets/icon.png" alt="Paseo Hook Actions" width="96" height="96" />

Configure ordered error recovery, chain compaction, follow-up prompts and feedback after a confirmed user turn, and supply workspace-specific instructions when an interactive agent first opens. New success and startup rules are opt-in.

Paseo plugin with configurable error recovery rules. The default rule reacts to Codex's session_turn_limit_exceeded error. It sends /compact in the original agent session, observes the resulting timeline, then submits one continuation prompt. It stops instead of looping if the same limit recurs.

The plugin does not fork or create a new session. A completed compaction event does not prove that a third-party provider has reset its turn counter. The real provider's 100-turn reset behavior has not been verified; if the continuation still reaches the limit, the plugin stops and reports the incident.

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

The settings and status UI is currently in Simplified Chinese.

- **Settings -> Plugins -> Paseo Hook Actions -> 规则配置**: toggle **启用自动规则** under **插件设置**, manage reusable actions under **动作管理** and webhook/MCP targets under **管理通知目标和 MCP 服务**, edit **失败规则** and **其他事件规则**, and test drafts with **预览匹配**. Drag the row grip (or activate it via tap/keyboard) in edit mode to reorder priority, then select **保存更改** to apply.
- **Agent panel (规则执行状态)**: inspect the current incident and latest 20 executions, manually retry a confirmed limit error, release uncertain workflow locks, or cancel pending automatic work.
- **Slash commands**:
  - `/hook-input <task>`: submit a task with a verifiable user-input receipt for success follow-up model prompts (pure feedback rules on completed turns work without this command).
  - `/turn-limit-status`, `/turn-limit-retry`, `/turn-limit-cancel`: inspect, retry, or cancel recovery actions.

## Safety and storage

- Background agents are skipped. Only the first enabled matching rule runs per event, except timeout escalations (`slowTurn` / `slowRequest`), where each due rule can fire once per turn or request in priority order.
- Permission auto-responses apply only to `tool` requests and re-validate the live request snapshot, options, workspace, and rule immediately before submission. Invalid or oversized request fields block automatic responses.
- Journals, workflow locks, and execution history are stored under `$PASEO_HOME/plugin-data/paseo-turn-limit-recovery/` (mode `0700` directories, mode `0600` files). Matched rule snapshots and selected request facts (commands, paths, URLs, option labels) are persisted; full chat history, raw permission input objects, and resolved connection credentials are not written to disk.
- Uncertain deliveries are never retried automatically. Internal recovery safeguards default to a 2-minute compact timeout, 10-minute resume observation window, 2 concurrent compactions, and 3 recoveries per session per hour.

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
