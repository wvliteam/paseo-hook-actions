Configure ordered hook-triggered actions for Paseo agents, including error recovery chains, timeline notes, webhook notifications, automatic permission responses, and session startup configuration.

In Action Management, define reusable named actions with fixed parameters. In Custom Rule Management, choose a lifecycle hook (turn start or end, permission request, tool failure, context usage, timer, or session open/close), match fields with typed conditions, and run actions in priority order.

The built-in default recovery rule handles Codex `session_turn_limit_exceeded` errors. It sends `/compact` in the same session, waits for the compaction event, and submits one continuation prompt. It never forks a session, replays tools, approves permissions, or loops if the limit recurs. New success, permission, and startup rules are opt-in.

## Setup and settings

Requires a Paseo 0.17.4 or newer daemon with plugins enabled. The settings and status UI is currently in Simplified Chinese.

Open Settings -> Plugins -> Paseo Hook Actions -> 规则配置 to toggle automatic rules, create named actions, configure custom rules, test drafts, and manage webhook or MCP targets. Open the 规则执行状态 agent panel or run `/turn-limit-status`, `/turn-limit-retry`, or `/turn-limit-cancel` to inspect, manually retry, or cancel pending automatic work. Use `/hook-input <task>` when a follow-up model prompt rule requires a verified user-input receipt.

## Data access and limits

The plugin reads agent status, timeline events, session lifecycle events, permission requests, tool failures, and context usage on interactive agents. Background agents are skipped.

When a recovery or follow-up rule triggers, the plugin sends `/compact` or the configured prompt text to the agent's active provider in the original session; that provider processes the submitted text under its own policies.

Webhook notification targets send HTTP or HTTPS requests directly from the daemon to the URL you configure, without following redirects. Each request carries the configured JSON payload (defaulting to `text`, `event`, `agentId`, and `deliveryId`), configured headers, and an `idempotency-key` header.

MCP targets attach your configured HTTP, SSE, or stdio server definitions to interactive sessions on startup. Target headers and stdio environment variables can reference daemon environment variables by name. The plugin does not download or install external packages or binaries.

Recovery journals, workflow locks, and recent execution history are stored locally on the daemon host under `plugin-data/paseo-turn-limit-recovery/` with mode-0600 files. Journals record matched rule snapshots (including configured prompts) and selected request facts such as commands, paths, URLs, and option labels, so avoid placing secrets in those fields. Full chat history, raw permission input objects, and resolved connection credentials are not written to disk by the plugin.

An uncertain send is never retried automatically; the plugin stops and asks you to inspect the session. Third-party provider turn-counter reset behavior after compaction has not been verified, so if the limit appears again, automatic recovery stops. Invalid or oversized permission request payloads block automatic responses.
