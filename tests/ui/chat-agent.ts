// The scripted agent of the Chat tab's continuous session, on fixtures/coffee: what it does follows from
// the message, so a test can take the conversation anywhere. `gate` files let a test hold a turn at a step.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ChatHandlers, OpenChatSession } from '../../src/chat-session.ts';
import { fakeChat, type ChatStep } from '../fake-chat.ts';

const edit = (h: ChatHandlers, ...pairs: [old: string, next: string][]) => {
  const r = h.onEdits(pairs.map(([old, next]) => ({ old, new: next })));
  if (!r.ok) throw new Error(`the script's edit was refused: ${r.text}`);
};

const WAITLIST = `
\`\`\`sequence id=waitlist
sequenceDiagram
  participant user as 使用者
  participant app as App
  user->>app: 加入候補
  app-->>user: 已加入
\`\`\`
`;
const TABLE = `Table waitlist_entries {
  id int [pk]
  class_id int
  email varchar
}

`;

export function chatAgent(root: string): OpenChatSession {
  /** Waits until the test made the file `gate-<n>`. */
  const gate = async (n: number) => {
    while (!existsSync(join(root, `gate-${n}`))) await new Promise(r => setTimeout(r, 25));
  };
  const step: ChatStep = async (h, text) => {
    const said = /<message-(\w+)>\n([\s\S]*?)\n<\/message-\1>/.exec(text)![2]!;
    if (said.startsWith('wait ')) {
      h.onText('在想');
      await gate(Number(said.slice(5, 6)));
    }
    if (said.startsWith('say ')) return h.onText(said.slice(4));
    // Claude Code's own tools: steps, a call auto mode asks about, and one it refuses.
    if (said === 'look up') {
      h.onTool?.({ tool: 'WebSearch', kind: 'web', summary: 'Stripe refund policy' });
      h.onTool?.({ tool: 'Bash', kind: 'git', summary: '~/code/api · git log -S "0.8"' });
      const answer = await h.onAsk!(
        { tool: 'Bash', kind: 'bash', summary: 'curl -s https://staging.example/refund', detail: 'curl -s https://staging.example/refund', why: 'It reaches an outside address.', session: 'Bash(curl:*)' },
        new AbortController().signal,
      );
      return h.onText(`answer: ${answer}`);
    }
    // The browser: a page read, then an action on it, which is asked with the whole call.
    if (said === 'browse') {
      h.onTool?.({ tool: 'mcp__browser__navigate_page', kind: 'browser', summary: 'https://wiki.example/pages/42' });
      const detail = 'click {\n  "uid": "1_7"\n}';
      const answer = await h.onAsk!({ tool: 'mcp__browser__click', kind: 'browser', summary: 'click {"uid":"1_7"}', detail }, new AbortController().signal);
      return h.onText(`answer: ${answer}`);
    }
    if (said === 'blocked') {
      h.onTool?.({ tool: 'Bash', kind: 'bash', summary: 'rm -rf /tmp/x' });
      h.onDenied?.({ tool: 'Bash', kind: 'bash', summary: 'rm -rf /tmp/x', detail: 'rm -rf /tmp/x', why: 'It deletes files.' });
      return h.onText('I could not run it.');
    }
    if (said === 'no shell') {
      h.onDenied?.({ tool: 'Bash', kind: 'bash', summary: 'Bash', detail: '', why: 'no sandbox', cut: true, notice: 'noShell' });
      return h.onText('I have no shell here.');
    }
    if (said === 'no browser') {
      h.onDenied?.({ tool: 'browser', kind: 'browser', summary: 'browser', detail: '', why: 'no node', cut: true, notice: 'noBrowser' });
      return h.onText('I have no browser here.');
    }
    if (said === 'too long') {
      h.onDenied?.({ tool: 'Bash', kind: 'bash', summary: 'echo', detail: `echo ${'x'.repeat(4000)}…`, why: 'too long to show in full', cut: true });
      return h.onText('I could not run it.');
    }
    if (said === 'fail') return { ok: false, reason: 'agent', detail: 'It broke' };
    if (said === 'rename') edit(h, ['  app->>api: POST /bookings\n', '  app->>api: POST /bookings, seats first\n']);
    // Four edits, one at a time: every view changes, and the step "pick" goes.
    if (said === 'steps') {
      edit(h, ['  pick[選時段]\n', ''], ['  browse --> pick\n  pick --> fill\n', '  browse --> fill\n']);
      await gate(1);
      edit(h, ['  app->>api: POST /bookings\n', '  app->>api: POST /reservations\n'], ['  %% @api POST /bookings\n', '  %% @api POST /reservations\n']);
      await gate(2);
      edit(h, ['  created_at timestamp\n}', '  created_at timestamp\n  party_size int\n}'], ['      summary: 建立預約\n', '      summary: 建立預約（含人數）\n'], ['付款、候補名單與取消預約不在這一版。', '付款不在這一版。']);
      await gate(3);
    }
    if (said === 'hold') {
      edit(h, ['  fill[填資料]\n', '  fill[填資料與人數]\n']);
      await gate(9);
    }
    if (said === 'add waitlist') edit(h, ['<!-- @id h-data -->', `${WAITLIST.trim()}\n\n<!-- @id h-data -->`], ['Ref: bookings.class_id', `${TABLE}Ref: bookings.class_id`]);
    if (said === 'drop waitlist') {
      const design = /```sequence id=waitlist\n[\s\S]*?```\n\n/;
      const from = /<design-(\w+)>\n([\s\S]*?)\n<\/design-\1>/.exec(text)?.[2];
      const block = from && design.exec(from)?.[0];
      if (!block) throw new Error('the script needs the design in the message');
      edit(h, [block, ''], [TABLE, '']);
    }
    // Nine steps more in the flow.
    if (said === 'many') edit(h, ['  submit --> done\n', `  submit --> done\n${Array.from({ length: 11 }, (_, i) => `  x${i}[步驟 ${i}]\n`).join('')}`], ['  pick[選時段]\n', ''], ['  browse --> pick\n  pick --> fill\n', '  browse --> fill\n']);
    h.onText('好了。');
  };
  return fakeChat(Array<ChatStep>(60).fill(step)).open;
}
