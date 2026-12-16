// A stand-in for the chat session (src/chat-session.ts): each message sent runs the next step of a
// script, which may edit the design and write text as the agent would. Never the real CLI.
import type { ChatHandlers, OpenChatSession } from '../src/chat-session.ts';
import type { TurnEnd } from '../src/sdk.ts';

/** One turn. Returning nothing ends it well; `'hang'` leaves it running until `stop` or `close`; a promise, until it resolves. */
export type ChatStep = (handlers: ChatHandlers, text: string) => TurnEnd | 'hang' | void | Promise<TurnEnd | void>;

export interface FakeChat {
  open: OpenChatSession;
  /** Every message sent, oldest first. */
  sent: string[];
  /** How many sessions were closed. */
  closed: number;
  /** What each session was opened with. */
  opened: { system: string; model?: string; resume: string | null }[];
}

/** Sessions that share one script; the native ids are `fake-1`, `fake-2`… A resumed one keeps its id, until it is gone. */
export function fakeChat(steps: ChatStep[]): FakeChat {
  const script = [...steps];
  const fake: FakeChat = {
    sent: [],
    closed: 0,
    opened: [],
    open: ({ handlers, ...o }) => {
      fake.opened.push(o);
      let session = o.resume ?? `fake-${fake.opened.length}`;
      let end: ((e: TurnEnd) => void) | null = null;
      const stop = () => {
        end?.({ ok: false, reason: 'stopped', detail: 'stopped' });
        end = null;
      };
      return {
        send: text =>
          new Promise(resolve => {
            end = resolve;
            fake.sent.push(text);
            const r = script.shift()?.(handlers, text);
            if (r === 'hang') return;
            void Promise.resolve(r).then(e => {
              if (e && !e.ok && e.reason === 'gone') session += '-new';
              resolve(e ?? { ok: true, session });
            });
          }),
        stop,
        close: () => (fake.closed++, stop()),
      };
    },
  };
  return fake;
}
