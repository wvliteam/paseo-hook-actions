#!/usr/bin/env node
// Deterministic local Codex app-server fixture. Never calls a model or reads credentials.
import { createInterface } from 'node:readline';
import { appendFileSync, existsSync } from 'node:fs';
if (process.argv.includes('--version')) { process.stdout.write('codex-cli 0.150.0\n'); process.exit(0); }
const threadId = 'recovery-fixture-thread';
// The app-server transport requires a numeric JSON-RPC request ID.
const approvalId = 1;
let approvalTurn;
let turns = 0;
let compacted = false;
const send = data => process.stdout.write(JSON.stringify(data) + '\n');
const notify = (method, params) => send({ method, params });
for await (const line of createInterface({ input: process.stdin })) {
  let request;
  try { request = JSON.parse(line); } catch { continue; }
  if (request.id === approvalId && !request.method && approvalTurn) {
    const decision = request.result?.decision;
    appendFileSync(process.env.RECOVERY_FIXTURE_LOG, JSON.stringify({ method: 'approval-result', decision }) + '\n');
    notify('turn/completed', { threadId, turn: { id: approvalTurn, status: 'completed', error: null } });
    approvalTurn = undefined;
    continue;
  }
  if (!request.method || request.id === undefined) continue;
  const { id, method, params = {} } = request;
  if (process.env.RECOVERY_FIXTURE_LOG) {
    const entry = { method };
    if (method === 'thread/start') {
      entry.hasStartupInstruction = JSON.stringify(params).includes('HOOK_STARTUP_FIXTURE');
      entry.hasStartupEnv = process.env.HOOK_COMBINED === 'yes';
      entry.hasStartupWrap = process.env.HOOK_WRAP === 'two words';
    }
    appendFileSync(process.env.RECOVERY_FIXTURE_LOG, JSON.stringify(entry) + '\n');
  }
  let result = {};
  switch (method) {
    case 'initialize': result = { userAgent: 'codex/0.150.0' }; break;
    case 'collaborationMode/list': case 'skills/list': case 'thread/loaded/list': case 'thread/backgroundTerminals/list':
      result = { data: method === 'thread/loaded/list' ? [threadId] : [], nextCursor: null }; break;
    case 'model/list': result = { data: [{ id: 'gpt-5.4', model: 'gpt-5.4', displayName: 'Fixture', isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'medium', description: 'fixture' }] }] }; break;
    case 'config/read': case 'getUserSavedConfig': result = { config: {} }; break;
    case 'account/read': result = { account: null, requiresOpenaiAuth: false }; break;
    case 'thread/start': result = { thread: { id: threadId, turns: [] }, model: 'gpt-5.4' }; break;
    case 'thread/resume': case 'thread/read': result = { thread: { id: threadId, turns: [] } }; break;
    case 'turn/start': {
      const turnId = `fixture-turn-${++turns}`;
      const gate = JSON.stringify(params).includes('Write custom metadata.')
        ? process.env.RECOVERY_FIXTURE_METADATA_GATE : undefined;
      const gateDeadline = Date.now() + 12_000;
      result = { turn: { id: turnId } };
      setTimeout(() => {
        notify('turn/started', { threadId, turnId });
        if (JSON.stringify(params).includes('Ask for a tool decision.')) {
          approvalTurn = turnId;
          send({
            id: approvalId,
            method: 'item/commandExecution/requestApproval',
            params: { threadId, turnId, itemId: 'fixture-command-approval', command: 'git status', cwd: process.cwd() },
          });
          return;
        }
        const finish = () => {
          if (gate && !existsSync(gate)) {
            if (Date.now() < gateDeadline) { setTimeout(finish, 20); return; }
            notify('turn/completed', { threadId, turn: { id: turnId, status: 'failed', error: { message: 'metadata fixture gate timed out' } } });
            return;
          }
          if (!compacted) {
            const message = JSON.stringify({ error: { code: 'session_turn_limit_exceeded', message: 'fixture turn limit' } });
            notify('turn/completed', { threadId, turn: { id: turnId, status: 'failed', error: { message } } });
          } else {
            notify('item/completed', { threadId, turnId, item: { type: 'agentMessage', id: 'fixture-answer', text: 'RECOVERY_FIXTURE_SUCCESS' } });
            notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed', error: null } });
          }
        };
        setTimeout(finish, 80);
      }, 10);
      break;
    }
    case 'thread/compact/start': {
      compacted = true;
      setTimeout(() => {
        notify('item/started', { threadId, turnId: 'fixture-compaction', item: { type: 'contextCompaction', id: 'fixture-compaction-item' } });
        setTimeout(() => {
          notify('item/completed', { threadId, turnId: 'fixture-compaction', item: { type: 'contextCompaction', id: 'fixture-compaction-item' } });
          notify('thread/compacted', { threadId, turnId: 'fixture-compaction' });
        }, 80);
      }, 10);
      break;
    }
  }
  send({ id, result });
}
