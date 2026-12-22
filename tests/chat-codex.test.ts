import { describe, expect, test } from 'bun:test';
import { confined, defaultConfig } from '../src/agent.ts';
import { CODEX_CHAT_ARGS, chatConfig } from '../src/chat.ts';

describe('chatConfig', () => {
  test('Codex chat gets approve-for-me, network access and live web search in its workspace-write sandbox, and is then not taken as confined', () => {
    const cfg = chatConfig(defaultConfig('codex'));
    expect(cfg.agent.extraArgs).toEqual(CODEX_CHAT_ARGS);
    expect(cfg.agent.extraArgs).toEqual(['--approve-for-me', '-c', 'sandbox_workspace_write.network_access=true', '-c', 'web_search="live"']);
    expect(cfg.agent.command).toEqual(defaultConfig('codex').agent.command);
    // An automated reviewer may let a command run outside the sandbox: a change outside the design fails the round.
    expect(confined(cfg)).toBe(false);
    expect(confined(defaultConfig('codex'))).toBe(true);
  });

  test('Claude runs as configured', () => {
    const c = defaultConfig('claude');
    expect(chatConfig(c)).toBe(c);
  });

  test('what the extra args already say is kept and not repeated', () => {
    const base = defaultConfig('codex');
    const c = { ...base, agent: { ...base.agent, extraArgs: ['-c', 'web_search="cached"', '--approve-for-me'] } };
    expect(chatConfig(c).agent.extraArgs).toEqual(['-c', 'web_search="cached"', '--approve-for-me', '-c', 'sandbox_workspace_write.network_access=true']);
  });

  test('the config passed in is not changed', () => {
    const c = defaultConfig('codex');
    chatConfig(c);
    expect(c.agent.extraArgs).toBeUndefined();
  });
});
