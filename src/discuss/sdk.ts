// The agent session on the Claude Agent SDK, run on the `claude` already on the PATH, with
// its login (design §4.3). Only Discuss uses the SDK, so it is not a dependency: it is
// installed the first time, after the person agrees, in `<designs folder>/.specfit/sdk/`,
// without its own copy of Claude Code, and imported from there.
//
// The agent has no file, shell or web tools: only the two below, which run in this process.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cliName, NOT_LOGGED_IN, type AgentConfig } from '../agent.ts';
import { designHome } from '../home.ts';
import type { Draft, Question } from './log.ts';
import type { OpenSession, Session, TurnEnd } from './session.ts';

const SDK = '@anthropic-ai/claude-agent-sdk';
const PINNED: Record<string, string> = { [SDK]: '0.3.348', zod: '4.6.7' };

/** How long a session stays open with nothing to do, and how long a turn may go without output. */
export const limits = { idleMs: 10 * 60_000, silentMs: 5 * 60_000 };

// The parts of the two packages used here; their own types are only there once installed.
interface Schema { min(n: number): Schema; max(n: number): Schema; describe(s: string): Schema }
interface Zod { string(): Schema; array(x: Schema): Schema; object(shape: Record<string, Schema>): Schema }
interface ToolResult { isError?: boolean; content: { type: 'text'; text: string }[] }
interface Message {
  type: string;
  session_id?: string;
  parent_tool_use_id?: string | null;
  error?: string;
  message?: { content: { type: string; text?: string }[] };
  is_error?: boolean;
  result?: string;
  errors?: string[];
}
interface Sdk {
  query(p: { prompt: AsyncIterable<unknown>; options: Record<string, unknown> }): AsyncIterable<Message> & { close(): void };
  tool(name: string, description: string, shape: Record<string, Schema>, handler: (args: any) => Promise<ToolResult>): unknown;
  createSdkMcpServer(o: { name: string; version: string; alwaysLoad: boolean; tools: unknown[] }): unknown;
}

// ---------------------------------------------------------------- install

/** The same folder for every design, also with `--here`: never inside a project. */
const specfitDir = () => join(designHome({ cwd: process.cwd(), env: process.env }), '.specfit');
const sdkDir = () => join(specfitDir(), 'sdk');
const claudePath = () => Bun.which('claude', { PATH: process.env.PATH ?? '' });

const installed = () =>
  Object.entries(PINNED).every(([name, version]) => {
    try {
      return JSON.parse(readFileSync(join(sdkDir(), 'node_modules', name, 'package.json'), 'utf8')).version === version;
    } catch {
      return false;
    }
  });

export const sdkState = (): 'ready' | 'absent' | 'noCli' => (!claudePath() ? 'noCli' : installed() ? 'ready' : 'absent');

let installing: Promise<void> | null = null;
/**
 * Installs the SDK; `onLine` gets what bun prints. Throws with bun's last lines when it fails, and then the state is
 * `absent`. Called again meanwhile (from another design), it is the same install.
 */
export const installSdk = (onLine: (l: string) => void): Promise<void> => (installing ??= install(onLine).finally(() => (installing = null)));

async function install(onLine: (l: string) => void): Promise<void> {
  const dir = sdkDir();
  mkdirSync(dir, { recursive: true });
  // The designs folder may be in a git repo.
  writeFileSync(join(specfitDir(), '.gitignore'), '*\n');
  // Without a package.json here, bun would add the packages to a project above.
  if (!existsSync(join(dir, 'package.json'))) writeFileSync(join(dir, 'package.json'), '{ "name": "specfit-sdk", "private": true }\n');
  const lines: string[] = [];
  const code = await new Promise<number | null>((resolve, reject) => {
    const child = spawn('bun', ['add', '--omit=optional', ...Object.entries(PINNED).map(([n, v]) => `${n}@${v}`)], { cwd: dir, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const out of [child.stdout, child.stderr]) {
      let rest = '';
      const line = (l: string) => {
        if (l.trim()) (lines.push(l), onLine(l));
      };
      out.setEncoding('utf8');
      out.on('data', (s: string) => {
        const parts = (rest + s).split(/\r?\n/);
        rest = parts.pop()!;
        parts.forEach(line);
      });
      out.on('end', () => line(rest));
    }
    child.on('error', e => reject(new Error(`bun could not run: ${e.message}`)));
    child.on('close', resolve);
  });
  if (code === 0 && installed()) return;
  // Half an install must not look like a whole one.
  rmSync(join(dir, 'node_modules'), { recursive: true, force: true });
  throw new Error(`bun add failed (exit code ${code}): ${lines.slice(-5).join('\n')}`);
}

/** The model for a discussion: the one set for claude. Another CLI's model means nothing to it, so claude's own default then. */
export const discussModel = (config: AgentConfig): string | undefined => (cliName(config.agent.command) === 'claude' ? config.agent.model : undefined);

// ---------------------------------------------------------------- the session

async function load(): Promise<{ sdk: Sdk; z: Zod }> {
  const sdk = (await import(Bun.resolveSync(SDK, sdkDir()))) as Sdk;
  const { z } = (await import(Bun.resolveSync('zod', sdkDir()))) as { z: Zod };
  return { sdk, z };
}

/** The shapes of the two tools, as in src/discuss/log.ts. What a round or a draft may hold is checked by the handlers. */
function shapes(z: Zod) {
  const s = (d: string) => z.string().describe(d);
  const targets = (d: string) => z.array(z.string()).describe(d);
  return {
    round: {
      questions: z
        .array(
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
                  consequence: s('One line: what it gives and what it costs'),
                  targets: targets('The elements this choice would change; empty when it changes none'),
                }),
              )
              .min(2)
              .max(4)
              .describe('The recommended one first. The person can always write an answer of their own instead'),
            dependsOn: z.array(z.string()).describe('Ids of decided questions this one only makes sense after; usually empty'),
          }),
        )
        .min(1)
        .max(4),
    },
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

/** The messages to the CLI, as they come; ends with `end`. */
function inbox() {
  const waiting: string[] = [];
  let ended = false;
  let wake = () => {};
  return {
    push: (text: string) => (waiting.push(text), wake()),
    end: () => ((ended = true), wake()),
    async *[Symbol.asyncIterator]() {
      for (;;) {
        while (waiting.length) yield { type: 'user', message: { role: 'user', content: waiting.shift()! }, parent_tool_use_id: null };
        if (ended) return;
        await new Promise<void>(r => (wake = r));
      }
    },
  };
}

/** What the CLI says when it is told to resume a session it does not have. */
const NO_SESSION = /no conversation found/i;

interface Live { push(text: string): void; close(): void }

/**
 * A session on the SDK. The CLI runs from the first message until it has been idle for a while,
 * and the next message starts it again on the same native session. A turn that fails, is stopped
 * or goes silent ends the CLI too.
 */
export function openSdkSession(...[{ system, model, resume, handlers }]: Parameters<OpenSession>): Session {
  let session = resume; // the native session of the last turn that ended well
  let live: Live | null = null;
  let turn: { resolve(e: TurnEnd): void; ended: Promise<TurnEnd>; askedBack: boolean; spoke: boolean; asked: boolean } | null = null;
  let closed = false;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let silent: ReturnType<typeof setTimeout> | undefined;

  const drop = () => {
    clearTimeout(idle);
    const l = live;
    live = null;
    l?.close();
  };
  const finish = (e: TurnEnd) => {
    clearTimeout(silent);
    const t = turn;
    turn = null;
    if (!e.ok) drop();
    t?.resolve(e);
  };
  const failed = (detail: string, login = false) => {
    const gone = !!session && NO_SESSION.test(detail);
    if (gone) session = null;
    finish({ ok: false, reason: gone ? 'gone' : login || NOT_LOGGED_IN.test(detail) ? 'login' : 'agent', detail });
  };
  const heard = () => {
    clearTimeout(silent);
    if (turn) silent = setTimeout(() => finish({ ok: false, reason: 'timeout', detail: `no output for ${Math.round(limits.silentMs / 60_000)} minutes` }), limits.silentMs);
  };

  const start = ({ sdk, z }: { sdk: Sdk; z: Zod }): Live => {
    const input = inbox();
    let stderr = '';
    let login = false;
    const shape = shapes(z);
    const answer = (refused: string | null, shown: string): ToolResult =>
      live !== me || !turn
        ? { isError: true, content: [{ type: 'text', text: 'The person stopped this turn; nothing was shown. End it now.' }] }
        : refused === null
          ? { content: [{ type: 'text', text: shown }] }
          : { isError: true, content: [{ type: 'text', text: `Not shown to the person: ${refused}. Fix it and call the tool again.` }] };
    const here = (run: () => string | null) => (live === me && turn ? run() : null);
    const showRound = (qs: Question[]) => {
      const refused = handlers.onRound(qs);
      if (refused === null && turn) turn.asked = true;
      return refused;
    };
    const q = sdk.query({
      prompt: input,
      options: {
        cwd: sdkDir(), // native sessions are kept per folder, so always the same one
        pathToClaudeCodeExecutable: claudePath()!,
        ...(model ? { model } : {}),
        ...(session ? { resume: session } : {}),
        systemPrompt: system,
        tools: [],
        settingSources: [],
        strictMcpConfig: true,
        allowedTools: ['mcp__specfit__ask_round', 'mcp__specfit__propose_comments'],
        mcpServers: {
          specfit: sdk.createSdkMcpServer({
            name: 'specfit',
            version: '1',
            alwaysLoad: true,
            tools: [
              sdk.tool('ask_round', 'Show the person a round of 1 to 4 independent questions. Returns at once, without the answers: end your turn after it. The answers come as the next message.', shape.round, async (a: { questions: Question[] }) =>
                answer(here(() => showRound(a.questions)), 'Shown. End your turn now, without any text.'),
              ),
              sdk.tool('propose_comments', 'Show the person the comment drafts made from the decisions. Call it only when asked to. Every decision is in one draft or in noChange.', shape.drafts, async (a: { drafts: Draft[]; noChange: { decision: string; reason: string }[] }) =>
                answer(here(() => handlers.onDrafts(a.drafts, a.noChange)), 'Shown. Name in a line or two what is still open, if anything, and end your turn.'),
              ),
            ],
          }),
        },
        verbatimPrompts: true, // an "@path" in the design must not pull in a file
        includePartialMessages: true, // a long answer being written is output too
        stderr: (s: string) => void (stderr = (stderr + s).slice(-4000)),
      },
    });
    const me: Live = { push: input.push, close: () => (input.end(), q.close()) };

    const onMessage = (m: Message) => {
      heard();
      if (m.type === 'assistant' && !m.parent_tool_use_id) {
        // With `error` set, the text is the CLI's, not the agent's; it comes again in the result.
        if (m.error) login ||= m.error === 'authentication_failed' || m.error === 'oauth_org_not_allowed';
        // After a round, text only says that the cards are there, which the skill asks it not to write;
        // unless the person asked something and this is the first text of the turn: then it is the answer.
        else if (turn && (!turn.asked || (turn.askedBack && !turn.spoke))) {
          for (const b of m.message?.content ?? []) {
            if (b.type !== 'text' || !b.text?.trim()) continue;
            if (!turn.asked) turn.spoke = true;
            handlers.onText(b.text);
          }
        }
      }
      if (m.type !== 'result') return;
      if (m.is_error || !m.session_id) return failed(m.result || m.errors?.join('\n') || 'the agent failed', login);
      session = m.session_id;
      finish({ ok: true, session });
      clearTimeout(idle);
      idle = setTimeout(drop, limits.idleMs);
    };
    void (async () => {
      let why = 'claude ended before it answered';
      try {
        for await (const m of q) {
          if (live !== me) return;
          onMessage(m);
        }
      } catch (e) {
        why = e instanceof Error ? e.message : String(e);
      }
      if (live !== me) return;
      drop();
      failed([why, stderr.trim()].filter(Boolean).join('\n'), login);
    })();
    return me;
  };

  const self: Session = {
    send: (text, { askedBack = false } = {}) =>
      new Promise(resolve => {
        if (closed) return resolve({ ok: false, reason: 'stopped', detail: 'the session is closed' });
        if (turn?.asked) return resolve(turn.ended.then(e => (e.ok ? self.send(text, { askedBack }) : e)));
        if (turn) return resolve({ ok: false, reason: 'agent', detail: 'a turn is running already' });
        const state = sdkState();
        if (state !== 'ready') return resolve({ ok: false, reason: 'missing', detail: state === 'noCli' ? 'claude is not on the PATH' : 'the Claude Agent SDK is not installed' });
        const { promise: ended, resolve: end } = Promise.withResolvers<TurnEnd>();
        const mine = (turn = { resolve: end, ended, askedBack, spoke: false, asked: false });
        resolve(ended);
        clearTimeout(idle);
        heard();
        void (async () => {
          try {
            const loaded = live ? null : await load();
            if (turn !== mine) return;
            if (loaded) live = start(loaded);
            live!.push(text);
          } catch (e) {
            if (turn === mine) failed(e instanceof Error ? e.message : String(e));
          }
        })();
      }),
    stop: () => {
      if (turn) finish({ ok: false, reason: 'stopped', detail: 'stopped' });
    },
    close: () => {
      closed = true;
      if (turn) finish({ ok: false, reason: 'stopped', detail: 'the session was closed' });
      drop();
    },
  };
  return self;
}
