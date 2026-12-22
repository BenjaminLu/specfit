// The Discuss routes and their event, over the real server with a scripted session
// (tests/fake-session.ts): never the real CLI, never the network.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DiscussAgent } from '../src/discuss/controller.ts';
import { currentDiscussion, type Draft, type Question } from '../src/discuss/log.ts';
import type { TurnEnd } from '../src/discuss/session.ts';
import { addLink } from '../src/link.ts';
import { startServer } from '../src/server.ts';
import { fakeSession, type FakeSession, type Step } from './fake-session.ts';
import { at as pathAt, originOf } from './urls.ts';

const fixture = join(import.meta.dir, '../fixtures/coffee/design.md');
const M4 = 'sequence:booking#m4';
const BOOKINGS = 'erd:core#bookings';

let root: string;
let dir: string;
let server: { url: string; stop(): Promise<void> } | undefined;
let fake: FakeSession;
const md = () => readFileSync(join(dir, 'design.md'), 'utf8');

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'specfit-discuss-')));
  dir = join(root, 'design', 'coffee');
  mkdirSync(dir, { recursive: true });
  cpSync(fixture, join(dir, 'design.md'));
});
afterEach(async () => {
  await server?.stop();
  server = undefined;
  rmSync(root, { recursive: true, force: true });
});

const start = (steps: Step[], over: Partial<DiscussAgent> = {}) => {
  fake = fakeSession(steps);
  server = startServer({ home: join(root, 'design'), name: 'coffee', port: 0, discuss: { open: fake.open, state: () => 'ready', install: async () => {}, ...over } });
};
const get = async (path = '/api/discuss') => (await (await fetch(pathAt(server!.url, path))).json()) as any;
const post = async (path: string, body?: unknown, origin: string | null = originOf(server!.url)) => {
  const r = await fetch(pathAt(server!.url, `/api/${path}`), {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json()) as any };
};
const until = async <T>(read: () => T | Promise<T>, ms = 5000): Promise<T> => {
  for (const t0 = Date.now(); ; await Bun.sleep(10)) {
    const v = await read();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`timed out: ${read}`);
  }
};
/** The state once no turn runs. */
const settled = () => until(async () => ((s: any) => (s.busy ? null : s))(await get()));

async function subscribe() {
  const ac = new AbortController();
  const res = await fetch(pathAt(server!.url, '/api/events'), { signal: ac.signal });
  const events: { event: string; data: any }[] = [];
  void (async () => {
    let buf = '';
    const dec = new TextDecoder();
    try {
      for (const reader = res.body!.getReader(); ; ) {
        const { done, value } = await reader.read();
        if (done) return;
        buf += dec.decode(value, { stream: true });
        for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
          const m = /^event: (.*)\ndata: (.*)$/.exec(buf.slice(0, i));
          buf = buf.slice(i + 2);
          if (m) events.push({ event: m[1]!, data: JSON.parse(m[2]!) });
        }
      }
    } catch {
      // aborted
    }
  })();
  return { events, discuss: () => events.filter(e => e.event === 'discuss').map(e => e.data), close: () => ac.abort() };
}

const q = (id: string, over: Partial<Question> = {}): Question => ({
  id, title: `T ${id}`, question: `Q ${id}?`, why: 'because', targets: [M4], dependsOn: [],
  options: ['a', 'b'].map(key => ({ key, label: `label ${key}`, consequence: `then ${key}`, targets: [] })), ...over,
});
const draft = (id: string, decisions: string[], over: Partial<Draft> = {}): Draft => ({ id, decisions, targets: [M4], text: `change for ${decisions}`, ...over });
const ask = (...qs: Question[]): Step => h => void expect(h.onRound(qs)).toBeNull();
const propose = (drafts: Draft[], noChange: { decision: string; reason: string }[] = []): Step => h => void expect(h.onDrafts(drafts, noChange)).toBeNull();
const says = (text: string): Step => h => h.onText(text);
const failed = (reason: string, detail = reason): Step => () => ({ ok: false, reason, detail }) as TurnEnd;

describe('discuss', () => {
  test('a whole discussion', async () => {
    start([
      ask(q('A'), q('B'), q('C')),
      h => void expect(h.onPlan([q('D', { dependsOn: ['A'] })])).toBeNull(),
      says('Nothing else is open.'),
      propose([draft('d1', ['A', 'B']), draft('d2', ['D'], { targets: [BOOKINGS, M4] })]),
    ]);
    const sub = await subscribe();
    const before = md();
    expect(await get()).toEqual({ state: 'ready', discussion: null, busy: false });
    const r = await post('discuss/start', { scope: null });
    expect(r.status).toBe(202);
    let s = await settled();
    expect(s.discussion).toMatchObject({ scope: null, round: 1, session: 'fake-1' });
    expect(s.discussion.decisions.map((d: any) => [d.question.id, d.status, d.version])).toEqual([['A', 'open', 1], ['B', 'open', 1], ['C', 'open', 1]]);
    expect(fake.opened[0]!.model).toBe('opus');
    expect(fake.sent[0]).toContain(before.trim());
    expect(fake.sent[0]).toContain('API view has no GET /classes/{id}/seats');
    expect(fake.sent[0]).toContain('Traditional Chinese');

    expect((await post('discuss/answers', { round: 1, answers: { A: { pick: 'a' }, B: { own: 'my own' }, C: { skip: true } } })).status).toBe(202);
    s = await settled();
    expect(s.discussion.round).toBe(2);
    expect(fake.sent[1]).toContain('my own');
    expect(fake.sent[1]).not.toContain(before.trim()); // unchanged: not sent again
    expect((await post('discuss/answers', { round: 2, answers: { D: { pick: 'b' } } })).status).toBe(202);
    s = await settled();
    expect(s.discussion.said).toEqual([{ role: 'agent', text: 'Nothing else is open.' }]);
    expect(sub.discuss().some(d => d.busy && d.live === 'Nothing else is open.')).toBe(true);

    expect((await post('discuss/drafts')).status).toBe(202);
    s = await settled();
    expect(s.discussion.drafts.map((d: any) => d.id)).toEqual(['d1', 'd2']);
    expect(fake.sent[3]).toContain('Turn the decisions into comments now');
    expect(fake.opened).toHaveLength(1);
    expect(md()).toBe(before);

    const c = await post('discuss/confirm', { drafts: [{ id: 'd1', text: 'edited one' }, { id: 'd2', text: 'edited two' }] });
    expect(c).toEqual({ status: 201, body: { comments: ['c1', 'c2'], version: 2 } });
    const doc = await get('/api/doc');
    expect(doc.doc.comments.map((x: any) => [x.id, x.target, x.text, x.status])).toEqual(
      expect.arrayContaining([['c1', [M4], 'edited one', 'open'], ['c2', [BOOKINGS, M4], 'edited two', 'open']]),
    );
    s = await get();
    expect(s.discussion.drafts).toBeNull();
    expect(s.discussion.decisions.map((d: any) => [d.question.id, d.commentId])).toEqual([['A', 'c1'], ['B', 'c1'], ['C', undefined], ['D', 'c2']]);
    await until(() => sub.discuss().at(-1)?.discussion.drafts === null);
    sub.close();
  });

  test('confirming only decisions that need no change settles them', async () => {
    start([ask(q('A')), says('ok'), propose([], [{ decision: 'A', reason: 'it says so' }])]);
    await post('discuss/start', {});
    await settled();
    await post('discuss/answers', { round: 1, answers: { A: { pick: 'a' } } });
    await settled();
    await post('discuss/drafts');
    await settled();
    const before = md();
    expect((await post('discuss/confirm', { drafts: [] })).body.comments).toEqual([]);
    expect(md()).toBe(before);
    expect((await get()).discussion).toMatchObject({ drafts: null, decisions: [{ status: 'decided', settled: true }] });
    expect((await post('discuss/drafts')).status).toBe(409);
  });

  test('points the design leaves open: never applied, asked under their ids, and settled by what is confirmed', async () => {
    start([ask(q('c1'), q('c2')), propose([draft('d1', ['c1'])], [{ decision: 'c2', reason: 'already so' }])]);
    await post('comments', { target: M4, text: '待確認：滿了回哪個狀態碼？' });
    await post('comments', { target: BOOKINGS, text: 'To confirm: keep canceled bookings?' });
    const refused = await post('apply');
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain('answer it in Discuss first');

    await post('discuss/start', { scope: null });
    await settled();
    expect(fake.sent[0]).toContain('"point":"c1"');
    expect(fake.sent[0]).toContain('"point":"c2"');
    expect(fake.sent[0]).not.toContain('Comments already waiting');
    await post('discuss/answers', { round: 1, answers: { c1: { own: '409' }, c2: { pick: 'a' } } });
    await settled();
    await post('discuss/drafts');
    await settled();
    const r = await post('discuss/confirm', { drafts: [{ id: 'd1', text: 'return 409' }] });
    expect(r.body.comments).toEqual(['c3']);
    expect(md()).toContain('return 409');
    expect(md()).not.toContain('待確認');
    expect(md()).not.toContain('To confirm');
  });

  test('points: a skipped one is asked again; a discussion of one element keeps to it until then', async () => {
    start([ask(q('c1')), says('ok'), ask(q('c1')), says('ok')]);
    await post('comments', { target: M4, text: 'To confirm: which status?' });
    await post('comments', { target: BOOKINGS, text: 'To confirm: keep them?' });
    await post('discuss/start', { scope: M4 });
    await settled();
    expect(fake.sent[0]).toContain('"point":"c1"');
    expect(fake.sent[0]).not.toContain('"point":"c2"');
    await post('discuss/answers', { round: 1, answers: { c1: { skip: true } } });
    await settled();
    expect((await post('discuss/points')).status).toBe(202);
    const s = await settled();
    expect(s.discussion.decisions[0].status).toBe('open');
    expect(fake.sent[2]).toContain('"point":"c2"');
    expect(fake.sent[2]).toContain('settle the points');
  });

  test('the same round twice', async () => {
    start([ask(q('A')), ask(q('B')), () => 'hang']);
    await post('discuss/start', { scope: null });
    await settled();
    const body = { round: 1, answers: { A: { pick: 'a' } } };
    expect((await post('discuss/answers', body)).status).toBe(202);
    const s = await settled();
    const again = await post('discuss/answers', { round: 1, answers: { B: { pick: 'a' } } });
    expect(again.status).toBe(409);
    expect((await get()).discussion).toEqual(s.discussion);
    expect(fake.sent).toHaveLength(2);
    // nor what does not fit the questions, or is no answer at all
    expect((await post('discuss/answers', { round: 2, answers: { B: { pick: 'zz' } } })).status).toBe(409);
    expect((await post('discuss/answers', { round: 2, answers: { B: 7 } })).status).toBe(400);
    expect((await post('discuss/answers', { answers: { B: { pick: 'a' } } })).status).toBe(400);
    expect((await get()).discussion).toEqual(s.discussion);
  });

  test('works during an apply round', async () => {
    writeFileSync(join(root, 'design', 'specfit.json'), JSON.stringify({ agent: { command: ['env', 'FAKE_AGENT=comment-meanwhile', 'FAKE_WAIT=1500', process.execPath, join(import.meta.dir, 'fake-agent.ts')] } }));
    start([ask(q('A')), ask(q('B')), propose([draft('d1', ['A'])])]);
    const sub = await subscribe();
    await post('discuss/start', {});
    await settled();
    await post('comments', { target: M4, text: 'apply me' });
    expect((await post('apply')).status).toBe(202);
    expect((await post('discuss/answers', { round: 1, answers: { A: { pick: 'a' } } })).status).toBe(202);
    await settled();
    await post('discuss/drafts');
    await settled();
    const c = await post('discuss/confirm', { drafts: [{ id: 'd1', text: 'for the next round' }] });
    expect(c.status).toBe(201);
    expect((await get('/api/doc')).apply.ids).toEqual(['c1']); // still running
    const done = await until(() => sub.events.find(e => e.event === 'apply:done' || e.event === 'apply:error'), 10_000);
    sub.close();
    expect(done).toMatchObject({ event: 'apply:done', data: { resolved: ['c1'], outside: [] } });
    const { doc } = await get('/api/doc');
    expect(doc.comments.find((x: any) => x.id === 'c2')).toMatchObject({ status: 'open', text: 'for the next round' });
  }, 20_000);

  test('confirm is all or nothing', async () => {
    start([ask(q('A'), q('B')), says('ok'), propose([draft('d1', ['A']), draft('d2', ['B'], { targets: ['prose:doc#p-flow'] })])]);
    await post('discuss/start', {});
    await settled();
    await post('discuss/answers', { round: 1, answers: { A: { pick: 'a' }, B: { pick: 'a' } } });
    await settled();
    await post('discuss/drafts');
    await settled();
    writeFileSync(join(dir, 'design.md'), md().replace(/<!-- @id p-flow -->\n.*\n/, ''));
    const both = { drafts: [{ id: 'd1', text: 'one' }, { id: 'd2', text: 'two' }] };
    const no = await post('discuss/confirm', both);
    expect(no.status).toBe(409);
    expect(no.body.error).toContain('prose:doc#p-flow');
    expect((await get('/api/doc')).doc.comments).toEqual([]);
    for (const [drafts, status] of [[[{ id: 'd9', text: 'x' }], 409], [[{ id: 'd1', text: ' ' }], 400], [[both.drafts[0], both.drafts[0]], 400], ['d1', 400]] as const) {
      expect((await post('discuss/confirm', { drafts })).status).toBe(status);
    }
    expect((await get('/api/doc')).doc.comments).toEqual([]);
    // Without the one that is gone, it goes through; that decision stays, with no comment.
    expect((await post('discuss/confirm', { drafts: [both.drafts[0]] })).body.comments).toEqual(['c1']);
    const { discussion } = await get();
    expect(discussion.decisions.map((d: any) => [d.status, d.commentId])).toEqual([['decided', 'c1'], ['decided', undefined]]);
    expect((await post('discuss/confirm', both)).status).toBe(409); // twice
  });

  test('a confirm that cannot be saved in the log adds no comment, and the next one adds each once', async () => {
    start([ask(q('A'), q('B')), says('ok'), propose([draft('d1', ['A']), draft('d2', ['B'], { targets: [BOOKINGS] })])]);
    await post('discuss/start', {});
    await settled();
    await post('discuss/answers', { round: 1, answers: { A: { pick: 'a' }, B: { pick: 'a' } } });
    await settled();
    await post('discuss/drafts');
    await settled();
    const before = md();
    const body = { drafts: [{ id: 'd1', text: 'one' }, { id: 'd2', text: 'two' }] };
    chmodSync(join(dir, '.discuss'), 0o500);
    const no = await post('discuss/confirm', body);
    chmodSync(join(dir, '.discuss'), 0o700);
    expect(no.status).toBe(500);
    expect(md()).toBe(before);
    expect((await get()).discussion.drafts).toHaveLength(2);
    expect((await post('discuss/confirm', body)).status).toBe(201);
    expect((await get('/api/doc')).doc.comments.map((c: any) => c.text).sort()).toEqual(['one', 'two']);
  });

  test('retry uses the model picked since, on the same native session', async () => {
    const pick = (model: string) => fetch(pathAt(server!.url, '/api/config'), { method: 'PUT', headers: { origin: originOf(server!.url) }, body: JSON.stringify({ cli: 'claude', model }) });
    start([ask(q('A')), failed('agent', 'usage limit reached'), says('ok'), says('again')]);
    await post('discuss/start', {});
    await settled();
    await post('discuss/answers', { round: 1, answers: { A: { own: 'kept' } } });
    await settled();
    expect((await pick('sonnet')).status).toBe(200);
    await post('discuss/retry');
    const s = await settled();
    expect(s.error).toBeUndefined();
    expect(s.discussion.said.map((x: any) => x.text)).toEqual(['ok']);
    expect(fake.opened.map(o => [o.model, o.resume])).toEqual([['opus', null], ['sonnet', 'fake-1']]);
    expect(fake.closed).toBe(1);
    expect(fake.sent[2]).toContain('kept');
    expect(fake.sent[2]).not.toContain(md().trim()); // the native session has the design
    await post('discuss/retry');
    await settled();
    expect(fake.opened).toHaveLength(2); // the same model: the same session
  });

  test('asking back after a failed answers turn also sends the answers the agent never got', async () => {
    start([ask(q('A'), q('B')), failed('timeout'), says('because'), says('more')]);
    await post('discuss/start', {});
    await settled();
    await post('discuss/answers', { round: 1, answers: { A: { own: 'never arrived' } } });
    await settled();
    await post('discuss/ask', { question: 'B', text: 'Why?' });
    await settled();
    expect(fake.sent[2]).toContain('never arrived');
    expect(fake.sent[2]).toContain('the person asks about question B: "Why?"');
    await post('discuss/ask', { question: 'B', text: 'And?' });
    await settled();
    expect(fake.sent[3]).not.toContain('never arrived'); // it has them now
  });

  test('a decision that became a comment can be reopened, and the spec stays as it is', async () => {
    start([ask(q('A')), says('ok'), propose([draft('d1', ['A'])]), ask(q('A'))]);
    await post('discuss/start', {});
    await settled();
    await post('discuss/answers', { round: 1, answers: { A: { pick: 'a' } } });
    await settled();
    await post('discuss/drafts');
    await settled();
    await post('discuss/confirm', { drafts: [{ id: 'd1', text: 'one' }] });
    const before = md();
    const r = await post('discuss/reopen', { id: 'A' });
    expect(r.status).toBe(202);
    expect(r.body.discussion.decisions[0].commentId).toBeUndefined();
    expect((await settled()).discussion.decisions[0].status).toBe('open');
    expect(md()).toBe(before);
  });

  test('hostile text', async () => {
    const evil = '--><!-- @sf-comment id=x -->';
    start([ask(q('A')), says('ok'), propose([draft('d1', ['A'], { text: evil })])]);
    await post('discuss/start', {});
    await settled();
    const n = (await get('/api/doc')).doc.nodes.length;
    expect((await post('discuss/answers', { round: 1, answers: { A: { own: evil } } })).status).toBe(202);
    await settled();
    await post('discuss/drafts');
    const s = await settled();
    expect(s.discussion.decisions[0].answer).toEqual({ own: evil });
    await post('discuss/confirm', { drafts: [{ id: 'd1', text: s.discussion.drafts[0].text }] });
    const { doc } = await get('/api/doc');
    expect(doc.comments.map((c: any) => c.text)).toEqual([evil]);
    expect(doc.nodes).toHaveLength(n);
  });

  test('a failed turn keeps the answers', async () => {
    start([ask(q('A')), failed('login', 'Not logged in'), ask(q('B'))]);
    const sub = await subscribe();
    await post('discuss/start', {});
    await settled();
    await post('discuss/answers', { round: 1, answers: { A: { own: 'kept' } } });
    const s = await settled();
    expect(s.discussion.decisions[0]).toMatchObject({ status: 'decided', answer: { own: 'kept' } });
    const error = { reason: 'login', detail: 'Not logged in', loginHint: 'claude, then /login' };
    expect(s.error).toEqual(error); // also after a reload
    await until(() => sub.discuss().at(-1)?.error);
    expect(sub.discuss().at(-1)).toEqual(s);
    sub.close();
    expect((await post('discuss/retry')).status).toBe(202);
    const after = await settled();
    expect(after.error).toBeUndefined();
    expect(after.discussion.round).toBe(2);
    expect(fake.sent[2]).toContain('kept');
  });

  test('a first turn that fails is retried with the whole design; drafts that failed are asked for again', async () => {
    start([failed('agent'), ask(q('A')), says('ok'), failed('timeout'), propose([draft('d1', ['A'])])]);
    await post('discuss/start', {});
    expect((await settled()).error.reason).toBe('agent');
    await post('discuss/retry');
    await settled();
    expect(fake.sent[1]).toContain(md().trim());
    await post('discuss/answers', { round: 1, answers: { A: { pick: 'a' } } });
    await settled();
    await post('discuss/drafts');
    expect((await settled()).error.reason).toBe('timeout');
    await post('discuss/retry');
    expect((await settled()).discussion.drafts).toHaveLength(1);
    expect(fake.sent[4]).toContain('Turn the decisions into comments now');
  });

  test('restart', async () => {
    start([ask(q('A'), q('B'))]);
    await post('discuss/start', { scope: M4 });
    await settled();
    const before = (await get()).discussion;
    const again = async (steps: Step[]) => {
      await server!.stop();
      start(steps);
      expect(fake.opened).toEqual([]); // nothing starts by itself
    };
    await again([says('resumed')]);
    expect((await get()).discussion).toEqual(before);
    await post('discuss/answers', { round: 1, answers: { A: { pick: 'a' } } });
    await settled();
    expect(fake.opened.map(o => o.resume)).toEqual(['fake-1']);
    expect(fake.sent[0]).toContain(md().trim()); // what it last saw is not known

    await again([failed('gone', 'No conversation found'), says('started over')]);
    await post('discuss/answers', { round: 1, answers: { B: { own: 'later' } } });
    const s = await settled();
    expect(s.error).toBeUndefined();
    expect(fake.opened.map(o => o.resume)).toEqual(['fake-1', null]);
    expect(fake.sent[1]).not.toBe(fake.sent[0]);
    expect(fake.sent[1]).toContain('This discussion is already under way');
    expect(fake.sent[1]).toContain('later');
    expect(s.discussion.session).toBe('fake-2');
    expect(s.discussion.said.map((x: any) => x.text)).toEqual(['resumed', 'started over']);
  });

  test('ask: the question and its answer are on the card, also when a failed turn is retried or the server restarts', async () => {
    start([ask(q('A')), h => (h.onText('It means this.'), ask(q('A', { question: 'Reworded?' }))(h, '')), failed('agent')]);
    await post('discuss/start', {});
    await settled();
    expect((await post('discuss/ask', { question: 'nope', text: 'x' })).status).toBe(404);
    expect((await post('discuss/ask', { question: 'A', text: ' ' })).status).toBe(400);
    expect((await post('discuss/ask', { question: 'A', text: 'What "gap"?' })).status).toBe(202);
    let s = await settled();
    expect(fake.askedBack).toEqual([false, true]);
    expect(fake.sent[1]).toContain('Before answering, the person asks about question A: "What \\"gap\\"?"');
    expect(s.discussion.said).toEqual([{ role: 'captain', text: 'What "gap"?', question: 'A' }, { role: 'agent', text: 'It means this.', question: 'A' }]);
    expect(s.discussion.decisions[0]).toMatchObject({ status: 'open', question: { question: 'Reworded?' } });
    await post('discuss/ask', { question: 'A', text: 'And then?' });
    await settled();
    await server!.stop();
    start([says('Then this.')]);
    await post('discuss/retry');
    s = await settled();
    expect(fake.sent[0]).toContain('the person asks about question A: "And then?"');
    expect(s.discussion.said.slice(2).map((x: any) => [x.role, x.text, x.question])).toEqual([['captain', 'And then?', 'A'], ['agent', 'Then this.', 'A']]);
    await post('discuss/answers', { round: 2, answers: { A: { pick: 'a' } } });
    await settled();
    expect((await post('discuss/ask', { question: 'A', text: 'late' })).status).toBe(409);
  });

  test('reopen withdraws the decision, what depended on it and the drafts, and tells the agent', async () => {
    start([ask(q('A')), ask(q('B', { dependsOn: ['A'] })), says('ok'), propose([draft('d1', ['A', 'B'])]), ask(q('A'))]);
    await post('discuss/start', {});
    await settled();
    for (const [round, id] of [[1, 'A'], [2, 'B']] as const) {
      await post('discuss/answers', { round, answers: { [id]: { pick: 'a' } } });
      await settled();
    }
    await post('discuss/drafts');
    await settled();
    expect((await post('discuss/reopen', { id: 'nope' })).status).toBe(404);
    const r = await post('discuss/reopen', { id: 'A' });
    expect(r.status).toBe(202);
    expect(r.body.discussion).toMatchObject({ drafts: null, decisions: [{ status: 'open', answer: null }, { status: 'open', answer: null }] });
    await settled();
    expect(fake.sent[4]).toContain('The person reopened question A');
    expect((await post('discuss/reopen', { id: 'A' })).status).toBe(409); // open already
  });

  test('the list is accepted with its drafts in one go; after it only `deeper` lets the agent bring up more', async () => {
    let told = '';
    start([
      h => void expect(h.onPlan([q('P'), q('R')])).toBeNull(),
      h => void expect(h.onDrafts([{ id: 'd', decisions: ['P', 'R'], targets: [M4], text: 'Do it' }], [])).toBeNull(),
      h => void expect(h.onPlan([q('S')])).toContain('once'),
      (h, text) => ((told = text), void expect(h.onPlan([q('S')])).toBeNull()),
    ]);
    await post('discuss/start', { scope: null });
    let s = await settled();
    expect(s.discussion).toMatchObject({ planned: true, own: 0, decisions: [{ planned: true }, { planned: true }] });
    await post('discuss/answers', { round: 1, answers: { P: { pick: 'a' }, R: { pick: 'a' } }, drafts: true });
    s = await settled();
    expect(s.discussion.drafts).toHaveLength(1);
    await post('discuss/retry');
    await settled();
    expect((await post('discuss/deeper')).status).toBe(202);
    s = await settled();
    expect(told).toContain('look further');
    expect(s.discussion.decisions).toHaveLength(3);
  });

  test('Round 6 sec: live text stops growing past the reply cap', async () => {
    const chunk = 'x'.repeat(8 * 1024);
    start([ask(q('A')), h => {
      for (let i = 0; i < 200; i++) h.onText(chunk);
      return 'hang';
    }]);
    await post('discuss/start', {});
    await settled();
    await post('discuss/answers', { round: 1, answers: { A: { pick: 'a' } } });
    const s = await until(async () => ((x: any) => (x.live ? x : null))(await get()));
    expect(s.live.length).toBeLessThan(64 * 1024 + 20);
    expect(s.live.endsWith('…(cut)')).toBe(true);
    await post('discuss/stop');
    await settled();
  });

  test('live text one character short of the cap, then more: the note that it was cut is there', async () => {
    start([ask(q('A')), h => (h.onText('x'.repeat(64 * 1024 - 1)), h.onText('dropped'), h.onText('more'), 'hang')]);
    await post('discuss/start', {});
    await settled();
    await post('discuss/answers', { round: 1, answers: { A: { pick: 'a' } } });
    const s = await until(async () => ((x: any) => (x.live ? x : null))(await get()));
    expect(s.live.endsWith('…(cut)')).toBe(true);
    await post('discuss/stop');
    await settled();
  });

  test('while a turn runs, another is 409; stop keeps everything and offers a retry', async () => {
    start([ask(q('A')), h => (h.onText('half a thought'), 'hang'), says('whole')]);
    await post('discuss/start', {});
    await settled();
    await post('discuss/answers', { round: 1, answers: { A: { pick: 'a' } } });
    expect(await get()).toMatchObject({ busy: true, live: 'half a thought' });
    for (const [path, body] of [['retry'], ['drafts'], ['reopen', { id: 'A' }], ['install']] as const) expect([path, (await post(`discuss/${path}`, body)).status]).toEqual([path, 409]);
    expect((await post('discuss/stop')).status).toBe(202);
    let s = await settled();
    expect(s.error.reason).toBe('stopped');
    expect(s.live).toBeUndefined();
    expect(s.discussion).toMatchObject({ said: [], decisions: [{ status: 'decided' }] });
    await post('discuss/retry');
    s = await settled();
    expect(s.discussion.said.map((x: any) => x.text)).toEqual(['whole']);
  });

  test('an answer sent when the cards are there but the turn is still ending waits for it', async () => {
    let end!: (e: TurnEnd) => void;
    start([]);
    const sent: string[] = [];
    await server!.stop();
    server = startServer({
      home: join(root, 'design'), name: 'coffee', port: 0,
      discuss: {
        state: () => 'ready', install: async () => {},
        open: ({ handlers }) => ({
          send: text => new Promise(r => {
            sent.push(text);
            end = r;
            if (sent.length === 1) ask(q('A'))(handlers, text);
          }),
          stop: () => end({ ok: false, reason: 'stopped', detail: 'stopped' }),
          close: () => {},
        }),
      },
    });
    await post('discuss/start', {});
    expect(await get()).toMatchObject({ busy: true, discussion: { round: 1 } });
    expect((await post('discuss/answers', { round: 1, answers: { A: { pick: 'b' } } })).status).toBe(202);
    await Bun.sleep(30);
    expect(sent).toHaveLength(1);
    end({ ok: true, session: 's1' });
    await until(() => sent.length === 2);
    expect(sent[1]).toContain('label b');
    expect(sent[1]).not.toContain(md().trim()); // it waited, so it knows the agent has the design
    expect(await get()).toMatchObject({ busy: true, discussion: { session: 's1' } });
    end({ ok: true, session: 's1' });
    await settled();
  });

  test('a changed design goes with the next message, and a target that is gone is refused to the agent', async () => {
    start([
      ask(q('A')),
      h => {
        expect(h.onRound([q('B', { targets: ['prose:doc#p-flow'] })])).toContain('prose:doc#p-flow');
        expect(h.onRound([q('B')])).toBeNull();
        expect(h.onRound([q('C')])).toContain('C'); // a second round in one turn
      },
    ]);
    await post('discuss/start', {});
    await settled();
    writeFileSync(join(dir, 'design.md'), md().replace(/<!-- @id p-flow -->\n.*\n/, ''));
    await post('discuss/answers', { round: 1, answers: { A: { pick: 'a' } } });
    const s = await settled();
    expect(fake.sent[1]).toContain('The design changed since you last saw it. It is now version v2');
    expect(fake.sent[1]).toContain(md().trim());
    expect(s.discussion.decisions.map((d: any) => [d.question.id, d.version])).toEqual([['A', 2], ['B', 2]]);
  });

  test('a new discussion while one runs leaves the old log; a scope must be in the design', async () => {
    let late!: () => string | null;
    start([ask(q('A')), h => ((late = () => (h.onText('late'), h.onRound([q('L')]))), 'hang'), h => (expect(late()).not.toBeNull(), ask(q('Z'))(h, ''))]);
    await post('discuss/start', {});
    await settled();
    await post('discuss/answers', { round: 1, answers: { A: { pick: 'a' } } });
    const [old] = readdirSync(join(dir, '.discuss'));
    const text = readFileSync(join(dir, '.discuss', old!), 'utf8');
    expect((await post('discuss/start', { scope: 'flow:nope#x' })).status).toBe(409);
    expect((await post('discuss/start', { scope: 7 })).status).toBe(400);
    expect((await post('discuss/start', { scope: M4 })).status).toBe(202);
    expect(late()).not.toBeNull(); // the old session has no say in the new one
    const s = await settled();
    expect(s.error).toBeUndefined();
    expect(s.discussion).toMatchObject({ scope: M4, decisions: [{ question: { id: 'Z' } }] });
    expect(fake.opened.map(o => o.resume)).toEqual([null, null]);
    expect(readdirSync(join(dir, '.discuss'))).toHaveLength(2);
    expect(readFileSync(join(dir, '.discuss', old!), 'utf8')).toBe(text);
  });

  test('linked repos go with the first message; what could not be read is on the live line', async () => {
    const repo = join(root, 'mono');
    mkdirSync(join(repo, 'db'), { recursive: true });
    writeFileSync(join(repo, 'db', 'schema.sql'), 'create table linked_one (id int);\n');
    const git = (...a: string[]) => expect(spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a]).status).toBe(0);
    git('init', '-q', '-b', 'main');
    git('add', '.');
    git('commit', '-qm', 'x');
    addLink(dir, { repo, branch: 'main' });
    addLink(dir, { repo: join(root, 'nowhere'), branch: 'main' });
    start([() => 'hang']);
    await post('discuss/start', {});
    expect(fake.sent[0]).toContain('linked_one');
    const s = await get();
    expect(s.live).toContain('not there any more');
    expect(s.error).toBeUndefined();
  });

  test('install: its lines are live, a failure says why; without it nothing starts', async () => {
    let state: 'absent' | 'ready' | 'noCli' = 'absent';
    let finish!: (e?: Error) => void;
    start([ask(q('A'))], {
      state: () => state,
      install: onLine => new Promise<void>((res, rej) => {
        onLine('resolving');
        finish = e => (e ? rej(e) : ((state = 'ready'), res()));
      }),
    });
    expect(await get()).toEqual({ state: 'absent', discussion: null, busy: false });
    expect((await post('discuss/start', {})).status).toBe(409);
    expect(existsSync(join(dir, '.discuss'))).toBe(false);
    expect((await post('discuss/install')).status).toBe(202);
    expect(await get()).toEqual({ state: 'absent', discussion: null, busy: true, live: 'resolving' });
    finish(new Error('no network'));
    expect((await settled()).error).toMatchObject({ reason: 'install', detail: 'no network' });
    await post('discuss/install');
    finish();
    expect(await settled()).toEqual({ state: 'ready', discussion: null, busy: false });
    expect((await post('discuss/start', {})).status).toBe(202);
    state = 'noCli';
    expect((await post('discuss/install')).status).toBe(409);
  });

  test('closing the design closes the session, and nothing is written into a folder made again in its place', async () => {
    let late!: () => string | null;
    start([h => ((late = () => h.onRound([q('A')])), 'hang')]);
    await post('discuss/start', {});
    const bytes = md();
    rmSync(dir, { recursive: true });
    mkdirSync(dir);
    writeFileSync(join(dir, 'design.md'), bytes);
    expect(late()).not.toBeNull();
    expect((await get()).discussion).toBeNull(); // the new folder's own
    expect(fake.closed).toBe(1);
    expect(late()).not.toBeNull();
    expect(existsSync(join(dir, '.discuss'))).toBe(false);
  });

  test('the agent writes in the language of the page, unless a specfit.json sets one', async () => {
    start([ask(q('A'), q('B')), says('It means this.'), failed('agent')]);
    expect((await post('discuss/start', { scope: null, lang: 'fr' })).status).toBe(400);
    expect(currentDiscussion(dir)).toBeNull();
    await post('discuss/start', { scope: null, lang: 'en' });
    await settled();
    expect(fake.sent[0]).toContain('Write in English.');
    await post('discuss/ask', { question: 'A', text: 'Why?', lang: 'zh-CN' });
    await settled();
    expect(fake.sent[1]).toContain('Write in Simplified Chinese');
    await post('discuss/answers', { round: 1, answers: { A: { pick: 'a' } } }); // none sent: the last one holds
    await settled();
    expect(fake.sent[2]).toContain('Write in Simplified Chinese');
    await post('discuss/retry', { lang: 'en' });
    await settled();
    expect(fake.sent[3]).toContain('Write in English.');
    await post('discuss/drafts', { lang: 'zh-TW' });
    await settled();
    expect(fake.sent[4]).toContain('Write in Traditional Chinese');
    writeFileSync(join(dir, 'specfit.json'), JSON.stringify({ lang: 'zh-CN' }));
    await post('discuss/drafts', { lang: 'en' });
    await settled();
    expect(fake.sent[5]).toContain('Write in Simplified Chinese');
  });

  test('the routes are the page\'s only, and need a discussion', async () => {
    start([]);
    const before = md();
    for (const r of ['install', 'start', 'answers', 'ask', 'reopen', 'drafts', 'stop', 'retry', 'confirm']) {
      expect([r, (await post(`discuss/${r}`, {}, 'http://evil.example')).status]).toEqual([r, 403]);
    }
    expect((await fetch(pathAt(server!.url, '/api/discuss'), { headers: { host: 'evil.example' } })).status).toBe(403);
    for (const [r, body] of [['answers', { round: 0, answers: {} }], ['ask', { question: 'A', text: 'x' }], ['reopen', { id: 'A' }], ['drafts'], ['retry'], ['confirm', { drafts: [] }]] as const) {
      expect([r, (await post(`discuss/${r}`, body)).status]).toEqual([r, 409]);
    }
    expect(currentDiscussion(dir)).toBeNull();
    expect(md()).toBe(before);
  });

  test('drafts need a decision, and answering again drops the drafts made before', async () => {
    start([ask(q('A'), q('B')), says('ok'), propose([draft('d1', ['A'])]), says('ok')]);
    await post('discuss/start', {});
    await settled();
    expect((await post('discuss/drafts')).status).toBe(409);
    await post('discuss/answers', { round: 1, answers: { A: { pick: 'a' } } });
    await settled();
    await post('discuss/drafts');
    expect((await settled()).discussion.drafts).toHaveLength(1);
    await post('discuss/answers', { round: 1, answers: { B: { pick: 'a' } } });
    expect((await settled()).discussion.drafts).toBeNull();
  });
});

describe('POST /api/permission: what auto mode asks the person, and what it refused', () => {
  const ASK = { tool: 'Bash', kind: 'gh' as const, summary: 'gh pr view 812', detail: 'gh pr view 812 --comments', why: 'It reads a pull request.', session: 'Bash(gh pr view:*)' };
  const items = async () => (await get('/api/doc')).permissions as any[];
  const someItems = async (): Promise<any[]> => (await until(async () => ((x: any[]) => (x.length ? x : null))(await items())))!;
  /** A first turn that asks once and says what the answer was. */
  const asking = (): { answers: string[]; steps: Step[] } => {
    const answers: string[] = [];
    return {
      answers,
      steps: [
        async (h: any) => {
          h.onTool({ tool: 'WebSearch', kind: 'web', summary: 'refunds' });
          answers.push(await h.onAsk(ASK, new AbortController().signal));
          return { ok: true, session: 'fake-1' } as TurnEnd;
        },
      ],
    };
  };

  test('allow answers the ask once; an answered or unknown id is 404; a bad answer 400; another origin 403', async () => {
    const { answers, steps } = asking();
    start(steps);
    await post('discuss/start', {});
    const [item] = await someItems();
    expect(item).toMatchObject({ panel: 'discuss', type: 'ask', ...ASK });
    expect((await get()).steps).toEqual([{ tool: 'WebSearch', kind: 'web', summary: 'refunds' }]);
    expect((await post('permission', { id: item.id, answer: 'allow' }, 'http://evil.example')).status).toBe(403);
    expect((await post('permission', { id: item.id, answer: 'maybe' })).status).toBe(400);
    expect((await post('permission', { id: 'p-nope', answer: 'allow' })).status).toBe(404);
    expect((await post('permission', { id: item.id, answer: 'allow' })).status).toBe(200);
    expect((await post('permission', { id: item.id, answer: 'allow' })).status).toBe(404);
    await settled();
    expect(answers).toEqual(['allow']);
    // The turn is over: the answered card goes.
    expect(await items()).toEqual([]);
  });

  test('deny and session reach the agent; session is refused when it is not offered', async () => {
    const { answers, steps } = asking();
    start([...steps, ...asking().steps.map(s => async (h: any, t: string) => {
      answers.push(await h.onAsk({ ...ASK, session: undefined }, new AbortController().signal));
      return { ok: true, session: 'fake-1' } as TurnEnd;
    })]);
    await post('discuss/start', {});
    const [a] = await someItems();
    await post('permission', { id: a.id, answer: 'session' });
    await settled();
    await post('discuss/deeper');
    const [b] = await someItems();
    expect((await post('permission', { id: b.id, answer: 'session' })).status).toBe(400);
    await post('permission', { id: b.id, answer: 'deny' });
    await settled();
    expect(answers).toEqual(['session', 'deny']);
  });

  test('Stop denies the ask that waits', async () => {
    const { answers, steps } = asking();
    start(steps);
    await post('discuss/start', {});
    await until(async () => (await items()).length);
    await post('discuss/stop');
    await until(() => answers.length);
    expect(answers).toEqual(['deny']);
    expect(await until(async () => ((x: any[]) => (x.length ? null : true))(await items()))).toBe(true);
  });

  test("a refused call stays after its turn; allowing it sends the person's word as a new turn", async () => {
    start([
      (h: any) => {
        h.onDenied({ tool: 'Bash', kind: 'bash', summary: 'rm -rf /tmp/x', detail: 'rm -rf /tmp/x', why: 'It deletes files.' });
        return { ok: true, session: 'fake-1' } as TurnEnd;
      },
    ]);
    await post('discuss/start', {});
    await settled();
    const [item] = await items();
    expect(item).toMatchObject({ type: 'denied', why: 'It deletes files.' });
    expect((await post('permission', { id: item.id, answer: 'session' })).status).toBe(400);
    expect((await post('permission', { id: item.id, answer: 'allow', lang: 'en' })).status).toBe(200);
    await settled();
    expect(fake.sent.at(-1)).toContain('I allow this exact call: `rm -rf /tmp/x` Please run it again.');
    expect(fake.sent.at(-1)).toContain('They allow that exact call now');
    expect(currentDiscussion(dir)!.said.at(-1)).toMatchObject({ role: 'captain', text: 'I allow this exact call: `rm -rf /tmp/x` Please run it again.' });
    expect(await items()).toEqual([]);
  });

  test('a refused call whose detail was cut cannot be allowed: it is not the call', async () => {
    start([
      (h: any) => {
        h.onDenied({ tool: 'Bash', kind: 'bash', summary: 'echo', detail: `echo ${'x'.repeat(4000)}…`, why: 'too long to show in full', cut: true });
        return { ok: true, session: 'fake-1' } as TurnEnd;
      },
    ]);
    await post('discuss/start', {});
    await settled();
    const [item] = await items();
    expect(item).toMatchObject({ type: 'denied', cut: true });
    const sent = fake.sent.length;
    expect((await post('permission', { id: item.id, answer: 'allow', lang: 'en' })).status).toBe(400);
    expect(fake.sent).toHaveLength(sent);
    expect((await post('permission', { id: item.id, answer: 'deny' })).status).toBe(200);
  });
});
