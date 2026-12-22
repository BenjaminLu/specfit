// One design's discussion, behind its /api/discuss routes (src/design-app.ts): the log
// (src/discuss/log.ts) holds the state, a session (src/discuss/session.ts) runs the agent,
// and this connects the two. A turn is one message to the agent and what comes of it. What
// the person sends is in the log before the turn starts, so a turn that fails, is stopped or
// is cut off by a restart loses none of it, and `retry` goes on from there.
//
// Until `confirm` adds comments, nothing here writes design.md, and the round lock is
// neither taken nor looked at: a discussion goes on while comments are applied.

import { capDetail, capText, MAX_REPLY_CHARS } from '../text-cap.ts';
import { cliName, defaultConfig, replyLang, sentLang, skillText, type AgentConfig, type Lang } from '../agent.ts';
import { checkDoc } from '../check.ts';
import { HttpError } from '../http.ts';
import { targetsOf } from '../ids.ts';
import { LOCAL_FILE, readLinksDetailed } from '../link.ts';
import { linkedFiles } from '../repo-read.ts';
import { openPoints, pointIn, readyComments } from '../points.ts';
import type { DesignStore } from '../store.ts';
import { append, currentDiscussion, due, EventError, startDiscussion, type Discussion, type Event } from './log.ts';
import { budgetLeft, taskFiles } from '../files.ts';
import { toolsText, trustedHosts, type PermissionAnswer, type PermissionAsk, type PermissionDenied, type ToolStep } from '../agent-tools.ts';
import { allowedCall, answersMessage, askedBack, firstMessage, reopened, WANTS_COMMENTS, WANTS_DEEPER, WANTS_POINTS } from './prompt.ts';
import { discussModel, installSdk, openSdkSession, sdkOld, sdkState } from './sdk.ts';
import { checkDrafts, checkPlan, checkRound, type OpenSession, type Session, type TurnEnd } from './session.ts';

/** What runs the agent: the Claude Agent SDK, or a script in the tests. */
export interface DiscussAgent {
  open: OpenSession;
  state(): 'ready' | 'absent' | 'noCli';
  /** An install from an earlier Specfit, without all this one needs: it is offered again. */
  old?(): boolean;
  install(onLine: (l: string) => void): Promise<void>;
}
const SDK: DiscussAgent = { open: openSdkSession, state: sdkState, old: sdkOld, install: installSdk };

/** GET /api/discuss, every 202 and every `discuss` event. */
export interface DiscussState {
  state: 'ready' | 'absent' | 'noCli';
  /** Absent, as an install from an earlier Specfit lacks the browser. */
  old?: true;
  discussion: Discussion | null;
  /** A turn or an install is running. */
  busy: boolean;
  /** What the running turn has written so far, or the last line of the install. */
  live?: string;
  /** The built-in tool calls of the running turn, oldest first. */
  steps?: ToolStep[];
  /** Why the last turn or install failed; gone once another starts. */
  error?: { reason: Exclude<TurnEnd, { ok: true }>['reason'] | 'install' | 'internal'; detail: string; loginHint: string };
}

/** Why a turn runs, beyond the state of the questions: the person asked back, reopened one, or wants the drafts, the open points or a further look. */
type Want = { t: 'go' | 'drafts' | 'points' | 'deeper' } | { t: 'ask'; id: string; text: string } | { t: 'reopen'; id: string } | { t: 'allow'; text: string };

interface Turn {
  want: Want;
  /** The design's version in the message. */
  version: number;
  /** It has shown a round: only the end of the turn is still to come. */
  asked: boolean;
  stopped: boolean;
  notes: string[];
  text: string[];
  steps: ToolStep[];
  /** How long the text is, joined. */
  size: number;
}
/**
 * The open session. `native`: the id of its last good turn; `seen`: the design's version the agent has;
 * `behind`: the last turn failed, so the agent does not have all the answers.
 */
interface Live {
  session: Session;
  model: string | undefined;
  native: string | null;
  seen: number | null;
  behind: boolean;
}

const REPO_LIMIT = { files: 40, bytes: 100 * 1024 };
const MAX_ASK = 20_000;
const MAX_STEPS = 40;
const CLOSED = 'the discussion was closed';

export function discussController(o: {
  dir: string;
  store: DesignStore;
  config(): AgentConfig & { configError?: string };
  /** Whether the design is still the one at its path. */
  intact(): boolean;
  /** Tells the page that design.md changed; returns its version. */
  changed(): number;
  /** A round is running that began with one of these comments in the design. */
  inRound(ids: string[]): boolean;
  announce(s: DiscussState): void;
  agent?: DiscussAgent;
  /** Where the agent's asks and refusals go (src/design-app.ts); `turnOver`: the turn ended; `reset`: the session did. */
  perms?: {
    ask(a: PermissionAsk, signal: AbortSignal): Promise<PermissionAnswer>;
    denied(d: PermissionDenied): void;
    turnOver(): void;
    reset(): void;
  };
}) {
  const agent = o.agent ?? SDK;
  let live: Live | null = null;
  /** The turn the page waits for, and the one the agent is in: another one while an answer waits for the end of a turn. */
  let turn: Turn | null = null;
  let running: Turn | null = null;
  let ended: Promise<void> = Promise.resolve();
  let installing: { line: string } | null = null;
  let error: DiscussState['error'];
  let failed: Want | null = null;
  let closed = false;
  /** The language of the page that asked last. */
  let pageLang: Lang | undefined;

  const writable = () => !closed && o.intact();
  const state = (): DiscussState => {
    const text = installing ? installing.line : running ? capText([...running.notes, ...running.text].join('\n\n')) : '';
    const steps = running?.steps ?? [];
    const st = agent.state();
    return { state: st, ...(st === 'absent' && agent.old?.() ? { old: true as const } : {}), discussion: currentDiscussion(o.dir), busy: !!turn || !!installing, ...(text ? { live: text } : {}), ...(steps.length ? { steps } : {}), ...(error ? { error } : {}) };
  };
  const announce = () => {
    if (writable()) o.announce(state());
  };
  const failure = (reason: NonNullable<DiscussState['error']>['reason'], detail: string) => {
    const a = o.config().agent;
    // Always Claude Code, whatever agent applies the comments.
    return { reason, detail: capDetail(detail), loginHint: (cliName(a.command) === 'claude' ? a : defaultConfig('claude').agent).loginHint };
  };
  const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

  // ---------------------------------------------------------------- the agent's side

  /** What the agent hands over in a turn: refused with the reason, or kept and shown. */
  const handOver = (check: (d: Discussion, known: Set<string>, t: Turn, points: Set<string>) => string | null, event: (t: Turn) => Event): string | null => {
    const t = running;
    const d = t && writable() ? currentDiscussion(o.dir) : null;
    if (!t || !d) return CLOSED;
    try {
      const { doc } = o.store.read();
      const why = check(d, new Set(targetsOf(doc).keys()), t, new Set(openPoints(doc).map(p => p.id)));
      if (why !== null) return why;
      append(o.dir, d.id, event(t));
    } catch (e) {
      if (!(e instanceof EventError)) console.error('specfit: could not write the discussion:', e);
      return messageOf(e);
    }
    return null;
  };

  const showQuestions: typeof handOver = (check, event) => {
    const why = handOver(check, event);
    if (why !== null) return why;
    running!.asked = true;
    announce();
    return null;
  };

  const openLive = (native: string | null): Live => {
    /** A session that was replaced has no say any more. */
    const here = (f: () => string | null) => (live === me ? f() : CLOSED);
    const model = discussModel(o.config());
    const session = agent.open({
      system: `${skillText('design-discuss')}\n\n${toolsText(o.dir)}`,
      model,
      resume: native,
      design: o.dir,
      handlers: {
        onTool: step => {
          if (live !== me || !running) return;
          running.steps = [...running.steps, step].slice(-MAX_STEPS);
          announce();
        },
        onAsk: (a, signal) => (live === me && o.perms ? o.perms.ask(a, signal) : Promise.resolve('deny')),
        onDenied: d => {
          if (live === me) o.perms?.denied(d);
        },
        // The browser opens unasked only the design's references' hosts and those the person wrote.
        trusted: () => [...trustedHosts(o.dir, (currentDiscussion(o.dir)?.said ?? []).filter(x => x.role === 'captain').map(x => x.text))],
        onRound: questions => here(() => showQuestions((d, known, t, points) => checkRound(questions, d, known, t.asked, points), t => ({ t: 'round', questions, version: t.version }))),
        onPlan: questions => here(() => showQuestions((d, known, t, points) => checkPlan(questions, d, known, t.asked, points), t => ({ t: 'round', questions, version: t.version, plan: true }))),
        onDrafts: (drafts, noChange) =>
          here(() => {
            const why = handOver((d, known) => checkDrafts(drafts, noChange, d, known), () => ({ t: 'drafts', drafts, noChange }));
            if (why === null) announce();
            return why;
          }),
        onText: text => {
          if (live !== me) return;
          // Past what the page shows, more text is not kept: an agent could write without end.
          // `size` counts the blank line after the last piece: only when the text itself is over, and shown cut.
          if (running && running.size - 2 <= MAX_REPLY_CHARS) {
            running.text.push(text);
            running.size += text.length + 2;
          }
          announce();
        },
      },
    });
    const me: Live = { session, model, native, seen: null, behind: false };
    return me;
  };

  /** The message for a turn. A session with no turn behind it gets everything; else only what it has not seen. */
  const compose = (t: Turn, l: Live): string => {
    const d = currentDiscussion(o.dir)!;
    const { doc, md, version } = o.store.read();
    const lang = replyLang(o.dir, pageLang, o.config());
    t.version = version;
    // Only those still to ask: the others have their question already. A discussion of one element keeps to it, unless asked.
    const points = openPoints(doc).filter(p => !d.decisions.some(x => x.question.id === p.id) && (d.scope === null || t.want.t === 'points' || pointIn(p, d.scope)));
    const out: string[] = [];
    if (l.native === null) {
      const { links, problem } = readLinksDetailed(o.dir);
      const own = taskFiles(o.dir, REPO_LIMIT);
      const repo = links.length ? linkedFiles(o.dir, budgetLeft(REPO_LIMIT, own.files)) : { files: undefined, notes: [] };
      t.notes = [...(problem ? [`The link file ${LOCAL_FILE} cannot be read as it is (${problem}).`] : []), ...repo.notes];
      if (t.notes.length) announce();
      const issues = checkDoc(doc).filter(i => !i.placeholderFor).map(i => `${i.target}: ${i.message.en}`);
      const comments = [...readyComments(doc), ...doc.comments.filter(c => c.status === 'applying')].map(c => `${c.target.join(' ')}: ${c.text}`);
      out.push(firstMessage(d, { md, version, issues, comments, points }, lang, repo.files, own));
    } else if ((t.want.t !== 'ask' && t.want.t !== 'allow') || l.seen !== version || l.behind) {
      out.push(answersMessage(d, l.seen === version ? null : { md, version }, lang, points));
    }
    if (t.want.t === 'ask') out.push(askedBack(t.want.id, t.want.text, lang));
    if (t.want.t === 'reopen') out.push(reopened(t.want.id));
    if (t.want.t === 'allow') out.push(allowedCall(t.want.text, lang));
    if (t.want.t === 'drafts') out.push(WANTS_COMMENTS);
    if (t.want.t === 'deeper') out.push(WANTS_DEEPER);
    if (t.want.t === 'points') out.push(WANTS_POINTS);
    return out.join('\n');
  };

  const send = (t: Turn): Promise<TurnEnd> => {
    live ??= openLive(currentDiscussion(o.dir)!.session);
    if (live.model !== discussModel(o.config())) {
      // Another model was picked: the same native session goes on with it.
      const { session, native, seen, behind } = live;
      session.close();
      live = Object.assign(openLive(native), { seen, behind });
    }
    return live.session.send(compose(t, live), { askedBack: t.want.t === 'ask' || t.want.t === 'allow' });
  };

  const run = async (t: Turn): Promise<void> => {
    let err: DiscussState['error'];
    running = t;
    try {
      let end: TurnEnd = t.stopped ? { ok: false, reason: 'stopped', detail: 'stopped' } : await send(t);
      if (running !== t || !writable()) return;
      if (!end.ok && end.reason === 'gone') {
        // Claude Code has no such session any more: a new one goes on from the log.
        live?.session.close();
        live = openLive(null);
        end = await send(t);
        if (running !== t || !writable()) return;
      }
      if (end.ok) {
        const d = currentDiscussion(o.dir)!;
        live!.native = end.session;
        live!.seen = t.version;
        live!.behind = false;
        if (d.session !== end.session) append(o.dir, d.id, { t: 'session', id: end.session });
        const text = t.text.join('\n\n');
        if (text) append(o.dir, d.id, { t: 'say', role: 'agent', text, ...(t.want.t === 'ask' ? { question: t.want.id } : {}) });
      } else {
        if (live) live.behind = true;
        err = failure(end.reason, end.detail);
      }
    } catch (e) {
      console.error('specfit: the discussion turn failed:', e);
      err = failure('internal', messageOf(e));
    }
    if (running !== t) return;
    running = null;
    o.perms?.turnOver();
    // Another turn waits for this one: how that one ends is what counts.
    if (turn !== t) return;
    turn = null;
    error = err;
    failed = err ? t.want : null;
    announce();
  };

  // ---------------------------------------------------------------- the person's side

  const go = (want: Want): DiscussState => {
    const t: Turn = { want, version: 0, asked: false, stopped: false, notes: [], text: [], steps: [], size: 0 };
    const wait = running ? ended : null;
    turn = t;
    error = undefined;
    ended = wait ? wait.then(() => (turn === t ? run(t) : undefined)) : run(t);
    announce();
    return state();
  };
  const notClosed = () => {
    if (!writable()) throw new HttpError(409, 'Specfit is closing this design');
  };
  const notBusy = () => {
    notClosed();
    if (installing) throw new HttpError(409, 'busy: the Claude Agent SDK is being installed');
    // Once the questions are there, the rest of the turn is only its end, and what the person sends waits for that.
    if (turn && !(turn === running && turn.asked)) throw new HttpError(409, 'busy: the agent is working on the discussion; send this when it is done');
  };
  const current = (): Discussion => currentDiscussion(o.dir) ?? bad(409, 'there is no discussion; start one');
  const bad = (status: number, why: string): never => {
    throw new HttpError(status, why);
  };
  const write = (d: Discussion, e: Event): Discussion => {
    try {
      return append(o.dir, d.id, e);
    } catch (x) {
      if (x instanceof EventError) throw new HttpError(x.malformed ? 400 : 409, x.message);
      throw x;
    }
  };
  const question = (d: Discussion, id: unknown) => d.decisions.find(x => x.question.id === id) ?? bad(404, `no question ${String(id).slice(0, 200)}`);

  return {
    state,

    /** The page's language, sent with what starts a turn: the agent writes in it unless a specfit.json sets `lang`. */
    speak(lang: unknown): void {
      pageLang = sentLang(lang) ?? pageLang;
    },

    install(): DiscussState {
      notBusy();
      if (turn) bad(409, 'busy: the agent is working on the discussion');
      const s = agent.state();
      if (s === 'noCli') bad(409, 'claude is not on the PATH');
      if (s === 'ready') return state();
      const me = (installing = { line: '' });
      error = undefined;
      void agent
        .install(l => {
          me.line = l;
          announce();
        })
        .catch(e => void (error = failure('install', messageOf(e))))
        .finally(() => {
          installing = null;
          announce();
        });
      announce();
      return state();
    },

    /** Starts a new discussion, also while another one is open: its log stays on disk, and a turn it is in is dropped. */
    start(b: Record<string, unknown>): DiscussState {
      notClosed();
      if (installing) notBusy();
      const scope = b.scope ?? null;
      if (scope !== null && typeof scope !== 'string') throw new HttpError(400, 'scope must be one target, or null for the whole design');
      if (scope !== null && !targetsOf(o.store.read().doc).has(scope)) throw new HttpError(409, `${scope} is not in the design`);
      const s = agent.state();
      if (s !== 'ready') throw new HttpError(409, s === 'noCli' ? 'claude is not on the PATH' : 'the Claude Agent SDK is not installed yet');
      const { configError } = o.config();
      if (configError) throw new HttpError(400, `specfit.json: ${configError}`);
      startDiscussion(o.dir, scope);
      drop();
      return go({ t: 'go' });
    },

    answers(b: Record<string, unknown>): DiscussState {
      notBusy();
      const d = current();
      if (typeof b.round !== 'number') throw new HttpError(400, 'round must be the number of the round the answers are for');
      if (b.round !== d.round) throw new HttpError(409, `these answers are for round ${b.round}; the discussion is at round ${d.round}`);
      const next = write(d, { t: 'answers', answers: b.answers as never, version: o.store.read().version });
      // The drafts do not know about these answers.
      if (next.drafts) write(next, { t: 'discard' });
      // The person may be done with these: their comments come at once then.
      return go({ t: b.drafts === true && next.decisions.some(due) ? 'drafts' : 'go' });
    },

    ask(b: Record<string, unknown>): DiscussState {
      notBusy();
      const d = current();
      const { text } = b;
      if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'text must be a non-empty string');
      if (text.length > MAX_ASK) throw new HttpError(400, `text is longer than ${MAX_ASK} characters`);
      const x = question(d, b.question);
      const { id } = x.question;
      if (x.status !== 'open') throw new HttpError(409, `question ${id} is already ${x.status}; reopen it first`);
      write(d, { t: 'say', role: 'captain', text, question: id });
      return go({ t: 'ask', id, text });
    },

    /**
     * The person allows a call auto mode refused (`text` says which, in their words): a turn that asks the agent to
     * run it again. While a turn runs, it waits for that one.
     */
    allow(text: string): DiscussState {
      notClosed();
      if (installing) throw new HttpError(409, 'busy: the Claude Agent SDK is being installed');
      const d = current();
      write(d, { t: 'say', role: 'captain', text });
      return go({ t: 'allow', text });
    },

    reopen(b: Record<string, unknown>): DiscussState {
      notBusy();
      const d = current();
      const { id } = question(d, b.id).question;
      write(d, { t: 'reopen', id });
      return go({ t: 'reopen', id });
    },

    drafts(): DiscussState {
      notBusy();
      if (!current().decisions.some(due)) throw new HttpError(409, 'there is no decision to turn into a comment');
      return go({ t: 'drafts' });
    },

    /** Goes through what the design leaves open (src/points.ts) in the discussion under way; what was skipped, or decided and open again, is asked anew. */
    points(): DiscussState {
      notBusy();
      let d = current();
      const points = openPoints(o.store.read().doc);
      if (!points.length) throw new HttpError(409, 'the design leaves no point open');
      for (const p of points) {
        const x = d.decisions.find(y => y.question.id === p.id);
        if (x && x.status !== 'open' && !due(x)) d = write(d, { t: 'reopen', id: p.id });
      }
      return go({ t: 'points' });
    },

    /** The agent looks for more, past where a discussion ends by itself: it may ask and list again. */
    deeper(): DiscussState {
      notBusy();
      write(current(), { t: 'deeper' });
      return go({ t: 'deeper' });
    },

    /** Runs the turn that failed again; after one that ended well, or a restart, it goes on from the log. */
    retry(): DiscussState {
      notBusy();
      const d = current();
      const last = d.said.at(-1);
      // A question asked back that a restart left without an answer.
      const unanswered = last?.role === 'captain' && last.question !== undefined && d.decisions.some(x => x.question.id === last.question && x.status === 'open');
      return go(failed ?? (unanswered ? { t: 'ask', id: last.question!, text: last.text } : { t: 'go' }));
    },

    stop(): DiscussState {
      if (turn) turn.stopped = true;
      if (running) live?.session.stop();
      // What the turn still asks the person is denied now, whatever its agent does.
      if (running) o.perms?.turnOver();
      return state();
    },

    /** Adds the drafts the person kept, as they edited them, as ordinary comments: all of them, or none when one cannot be. */
    confirm(b: Record<string, unknown>): { comments: string[]; version: number } {
      notClosed();
      const d = current();
      if (!d.drafts) throw new HttpError(409, 'there are no drafts to confirm');
      if (!Array.isArray(b.drafts)) throw new HttpError(400, 'drafts must be a list of {id, text}');
      const known = targetsOf(o.store.read().doc);
      const seen = new Set<string>();
      const ready = b.drafts.map((x: { id?: unknown; text?: unknown } | null) => {
        const { id, text } = x ?? {};
        if (typeof id !== 'string' || typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'a draft needs an id and a text');
        if (seen.has(id)) throw new HttpError(400, `draft ${id} is there twice`);
        seen.add(id);
        const { targets } = d.drafts!.find(y => y.id === id) ?? bad(409, `there is no draft ${id} any more`);
        const lost = targets.find(t => !known.has(t));
        if (lost !== undefined) throw new HttpError(409, `${lost} is no longer in the design (draft ${id}); no comment was added`);
        return { id, text, targets };
      });
      const points = new Set(openPoints(o.store.read().doc).map(p => p.id));
      const settled = [
        ...ready.flatMap(x => d.drafts!.find(y => y.id === x.id)!.decisions),
        ...d.noChange.map(n => n.decision).filter(id => d.decisions.some(x => x.question.id === id && x.status === 'decided')),
      ].filter((id, i, all) => points.has(id) && all.indexOf(id) === i);
      if (settled.length && o.inRound(settled)) throw new HttpError(409, 'a round is running; add these when it ends');
      const wrote = ready.length + settled.length > 0;
      const comments = wrote ? o.store.addComments(ready.map(x => ({ target: x.targets, text: x.text })), settled).map(c => c.id) : [];
      try {
        write(d, { t: 'confirmed', made: ready.map((x, i) => ({ draft: x.id, comment: comments[i]! })) });
      } catch (e) {
        // The drafts are still there to confirm again, so the comments must not be.
        if (wrote) o.store.undo();
        throw e;
      }
      const version = wrote ? o.changed() : o.store.read().version;
      announce();
      return { comments, version };
    },

    /** The design closes, or is gone: the session ends, and nothing more is written. */
    close(): void {
      closed = true;
      drop();
    },
  };

  /** Ends the session and the turn it is in; what still comes of it is ignored. */
  function drop(): void {
    const l = live;
    live = turn = running = failed = null;
    l?.session.close();
    o.perms?.reset();
  }
}
