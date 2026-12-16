// A stand-in for the agent session (src/discuss/session.ts): each message sent runs the next
// step of a script, which may call the handlers as the agent's tools would. Never the real CLI.

import type { Handlers, OpenSession, TurnEnd } from '../src/discuss/session.ts';

/** One turn. Returning nothing ends it well; `'hang'` leaves it running until `stop` or `close`; a promise, until it resolves. */
export type Step = (handlers: Handlers, text: string) => TurnEnd | 'hang' | void | Promise<TurnEnd>;

export interface FakeSession {
  open: OpenSession;
  /** Every message sent, oldest first. */
  sent: string[];
  /** For each message, whether it was sent as the person's own question. */
  askedBack: boolean[];
  /** How many sessions were closed. */
  closed: number;
  /** What each session was opened with. */
  opened: { system: string; model?: string; resume: string | null }[];
}

/** Sessions that share one script; the native session ids are `fake-1`, `fake-2`… and a resumed one keeps its id. */
export function fakeSession(steps: Step[]): FakeSession {
  const script = [...steps];
  const fake: FakeSession = {
    sent: [],
    askedBack: [],
    closed: 0,
    opened: [],
    open: ({ handlers, ...o }) => {
      fake.opened.push(o);
      const session = o.resume ?? `fake-${fake.opened.length}`;
      let end: ((e: TurnEnd) => void) | null = null;
      const stop = () => {
        end?.({ ok: false, reason: 'stopped', detail: 'stopped' });
        end = null;
      };
      return {
        send: (text, opts) =>
          new Promise(resolve => {
            fake.sent.push(text);
            fake.askedBack.push(!!opts?.askedBack);
            const r = script.shift()?.(handlers, text) ?? { ok: true, session };
            if (r === 'hang') end = resolve;
            else resolve(r);
          }),
        stop,
        close: () => (fake.closed++, stop()),
      };
    },
  };
  return fake;
}
