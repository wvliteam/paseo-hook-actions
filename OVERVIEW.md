Define named actions with fixed parameters in Action Management. For each rule, select a hook, set field conditions, and choose actions in execution order. Events cover turns, permissions, tool failures, context usage, timers, and the session lifecycle. Actions include notes, notifications, permission responses, and launch configuration. Error recovery supports ordered action steps.

Supports configurable error recovery rules by provider, error code or message fragment. Actions support optional compact followed by one continuation. The following describes the default rule.

Automatically recovers a Codex chat after the provider reports session_turn_limit_exceeded. It sends /compact to the same session, waits for the compaction event, then submits one continuation prompt to that same session. The default recovery rule never forks, replays tools, approves permissions, or loops if the limit appears again.

Install on a Paseo 0.17.4 or newer daemon with plugins enabled. The plugin reads agent status and timeline events, and records recovery state under the daemon's plugin-data directory. You can disable automatic recovery, inspect its status, retry, or cancel pending automatic actions. An uncertain send is never retried automatically.

The behavior of third-party providers after compaction has not been verified. A completed compaction event does not guarantee that the provider has reset its turn counter; if the limit recurs, the plugin stops automatic recovery.
