// The agent of a discussion on the Claude Agent SDK (src/sdk.ts): its tools, and what is
// particular to a discussion: once a round is shown, the rest of the turn is only its end.

import { cliName, type AgentConfig } from '../agent.ts';
import { openSession, type Zod } from '../sdk.ts';
import { MAX_PLAN, type Draft, type Question } from './log.ts';
import type { OpenSession, Session } from './session.ts';

export { installSdk, limits, sdkOld, sdkState } from '../sdk.ts';

/** The model for a discussion: the one set for claude. Another CLI's model means nothing to it, so claude's own default then. */
export const discussModel = (config: AgentConfig): string | undefined => (cliName(config.agent.command) === 'claude' ? config.agent.model : undefined);

/** The shapes of the tools, as in src/discuss/log.ts. What a round or a draft may hold is checked by the handlers. */
function shapes(z: Zod) {
  const s = (d: string) => z.string().describe(d);
  const targets = (d: string) => z.array(z.string()).describe(d);
  const question = () =>
    z.object({
      id: s('A short id, new for a new question; the id of an open question asks that one again'),
      title: s('Two to five words, for a list'),
      question: s('The question itself, one sentence'),
      why: s('What this part does, in plain words, and why the answer matters'),
      targets: targets('The elements the question is about; the first is the main one').min(1),
      options: z
        .array(
          z.object({
            key: s('A short id, e.g. "a"'),
            label: s('The choice, in a few words'),
            consequence: s('One line: what it gives'),
            cost: s('One line: what it costs, or what gets worse'),
            targets: targets('The elements this choice would change; empty when it changes none'),
          }),
        )
        .min(2)
        .max(4)
        .describe('The recommended one first. The person can always write an answer of their own instead'),
      dependsOn: z.array(z.string()).describe('Ids of decided questions this one only makes sense after; usually empty'),
    });
  return {
    round: { questions: z.array(question()).min(1).max(4) },
    plan: { items: z.array(question()).min(1).max(MAX_PLAN) },
    drafts: {
      drafts: z.array(
        z.object({
          id: s('A short id'),
          decisions: z.array(z.string()).min(1).describe('The ids of the decisions it carries out'),
          targets: targets('The elements to change').min(1),
          text: s('What to change and why, in one or two sentences'),
        }),
      ),
      noChange: z.array(z.object({ decision: s('A question id'), reason: s('Why the design needs no change') })),
    },
  };
}

export const openSdkSession: OpenSession = ({ system, model, resume, handlers, design }) => {
  /** The running turn has shown a round; and its message was the person's own question. */
  let asked = false;
  let back = false;
  const answer = (refused: string | null, shown: string) =>
    refused === null ? { ok: true, text: shown } : { ok: false, text: `Not shown to the person: ${refused}. Fix it and call the tool again.` };

  const sdk = openSession({
    system,
    model,
    resume,
    design,
    stopped: 'The person stopped this turn; nothing was shown. End it now.',
    onTool: s => handlers.onTool?.(s),
    onAsk: (a, signal) => handlers.onAsk?.(a, signal) ?? Promise.resolve('deny'),
    onDenied: d => handlers.onDenied?.(d),
    trusted: () => handlers.trusted?.() ?? [],
    // After a round, text only says that the cards are there, which the skill asks it not to write;
    // unless the person asked something: then it may be the answer.
    onText: text => {
      if (!asked || back) handlers.onText(text);
    },
    tools: [
      {
        name: 'ask_round',
        description: 'Show the person a round of 1 to 3 independent questions, which they see one at a time. Returns at once, without the answers: end your turn after it. The answers come as the next message.',
        shape: z => shapes(z).round,
        run: (a: { questions: Question[] }) => {
          const refused = handlers.onRound(a.questions);
          if (refused === null) asked = true;
          return answer(refused, 'Shown. End your turn now, without any text.');
        },
      },
      {
        name: 'propose_plan',
        description: 'Show the person, as one list, what you would settle yourself: each item with your recommendation first. They accept it as a whole, or open the items they want to change. Only once in a discussion, after the questions. End your turn after it.',
        shape: z => shapes(z).plan,
        run: (a: { items: Question[] }) => {
          const refused = handlers.onPlan(a.items);
          if (refused === null) asked = true;
          return answer(refused, 'Shown. End your turn now, without any text.');
        },
      },
      {
        name: 'propose_comments',
        description: 'Show the person the comment drafts made from the decisions. Call it only when asked to. Every decision is in one draft or in noChange.',
        shape: z => shapes(z).drafts,
        run: (a: { drafts: Draft[]; noChange: { decision: string; reason: string }[] }) =>
          answer(handlers.onDrafts(a.drafts, a.noChange), 'Shown. Name in a line or two what is still open, if anything, and end your turn.'),
      },
    ],
  });

  const self: Session = {
    send: (text, { askedBack = false } = {}) => {
      const running = sdk.running();
      if (running && asked) return running.then(e => (e.ok ? self.send(text, { askedBack }) : e));
      if (!running) [asked, back] = [false, askedBack];
      return sdk.send(text);
    },
    stop: sdk.stop,
    close: sdk.close,
  };
  return self;
};
