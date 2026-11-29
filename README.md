# Paseo Hook Actions

<img src="assets/icon.png" alt="Paseo Hook Actions" width="96" height="96" />

Configure ordered error recovery, chain compaction, follow-up prompts and feedback after a confirmed user turn, and supply workspace-specific instructions when an interactive agent first opens. New success and startup rules are opt-in.

Paseo plugin with configurable error recovery rules. The default rule reacts to Codex's session_turn_limit_exceeded error. It sends /compact in the original agent session, observes the resulting timeline, then submits one continuation prompt. It stops instead of looping if the same limit recurs.

The plugin does not fork or create a new session. A completed compaction event does not prove that a third-party provider has reset its turn counter. The real provider's 100-turn reset behavior has not been verified; if the continuation still reaches the limit, the plugin stops and reports the incident.

## Install

Requires Paseo daemon 0.17.4+, with plugins enabled. After installing dependencies, run `paseo plugin install /absolute/path/to/paseo-hook-actions`.

The package and repository are named `paseo-hook-actions`. The runtime plugin ID remains `paseo-turn-limit-recovery` to preserve existing settings and recovery journals.

## Development

```sh
git clone https://github.com/wvliteam/paseo-hook-actions.git
cd paseo-hook-actions
npm ci
```

See [the browser preview guide](preview/README.md) for the standalone settings preview.

## Controls

- **Settings → Plugins → Paseo Hook Actions → 规则配置**: enable or disable automatic rules under **插件设置**, then configure matching conditions, action chains, and rule priority.
- Agent panel **规则执行状态**: inspect the current incident, manually retry a confirmed limit error, or cancel pending automatic work.
- Use `/hook-input <task>` to submit a task with a verifiable user-input ID. Its successful completion can trigger an ordered chain of feedback, compaction and workspace-scoped follow-up prompts. Ordinary completed turns with a stable turn ID can run feedback without this command; model follow-ups still require the verified input receipt.
- In **动作管理**, create a named action and set its parameters. Each rule step selects a compatible action. Editing a named action updates its linked rules for future runs.
- In **自定义规则管理 → 新增规则**, choose a hook, match fields using typed operators, and select an eligible action. The catalog includes lifecycle events, permission requests, timers, tool failures and context usage. Use **规则试跑** to preview a draft and **事件规则** to edit saved event rules and manage webhook or HTTP/SSE/stdio MCP destinations. Use **保存更改** to save the rules and their parameters. The agent panel shows the latest 20 executions. The recovery commands are `/turn-limit-status`, `/turn-limit-retry` and `/turn-limit-cancel`.

The default rule handles provider ID codex; custom rules support other provider IDs and error conditions. The plugin skips background agents. An enabled permission rule can respond to a matching pending tool request. Permission fields fall back from canonical detail to input aliases only when the higher-priority field is absent. Invalid or oversized request data blocks automatic responses and never satisfies a missing-field condition; the same checks apply immediately before submission. It stores a minimal journal with mode-0600 files in the daemon's plugin-data/paseo-turn-limit-recovery/ directory; it stores the matched rule snapshot, including its configured prompt, but no full chat history, raw permission input objects, or resolved connection credentials. Selected request commands, paths, URLs and option labels are persisted as rule facts; avoid placing secrets in these business fields. If delivery is uncertain, it stops and asks you to inspect the original session rather than risk duplicate work.

Search and filter rules in the settings screen. Select **新增规则** (Add rule) to create a rule, or **编辑** (Edit) to modify, enable, disable, delete, or reorder existing rules. Changes take effect when you select **保存更改** (Save changes). **取消** (Cancel) discards the shared draft.

In edit mode, drag the grip at the end of a row to change its priority. On phones, hold the grip briefly before dragging. The highlighted drop position shows where the rule will move. Tap or keyboard-activate the grip to choose a position in the complete list, including rules hidden by filters. Only the first enabled matching rule runs, except timeout escalation: each matching timeout rule can fire once per turn/request, in priority order when due.

Recovery timeouts and recovery frequency limits are internal safeguards. Success prompts have a separate configurable hourly limit per rule and agent. Notes use zero model turns. Their defaults remain a two-minute compact wait, a ten-minute prompt/continuation observation window, and three recovery attempts per session per hour. Previously saved values remain effective and are preserved when saving rules or toggling automatic rules.

Conditions match provider, error code, or error text using equality, inequality, case-insensitive contains, wildcard, or JavaScript regex. Conditions within a group use AND; groups use OR. Each rule can contain up to eight ordered actions. The `command` action supports `/compact`. Both `prompt` and `continue` wait for the corresponding turn by default. A final message can finish on SDK acceptance. `continue` starts with a suggested continuation prompt. Each compact step acquires its own concurrency slot and releases it after compaction and the settling window; later prompts do not hold that slot. Existing v1 settings and legacy rule formats remain supported. The `metadata.set` action writes named JSON values under the plugin’s custom namespace. Later hooks can read typed `metadata.custom.<string|number|boolean|json>.<key>` selectors; `metadata.customStatus` remains compatible. See [rule configuration and examples](RULES.md).

## Documents

- [Hooks, actions, and configurable parameters (Chinese)](HOOKS-ACTIONS.zh-CN.md)
- [Configuration UI naming and copy review (Chinese)](CONFIG-UI-COPY-REVIEW.zh-CN.md)
- [Dropdown localization and option help: implemented design (Chinese)](DROPDOWN-LOCALIZATION.zh-CN.md)
- [Detailed design (Chinese)](DESIGN.md)
- [Implementation notes (Chinese)](IMPLEMENTATION.md)

## Validation

Run `npm run typecheck`, `npm test`, `npm run build:preview`, and `npm run test:smoke`. The smoke test requires the `paseo` CLI, starts an isolated daemon and fake Codex app-server, and makes no provider network requests.
