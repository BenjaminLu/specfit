// The discussion log (design §4.4): one JSON event per line in <design>/.discuss/<id>.jsonl.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { append, currentDiscussion, readDiscussion, startDiscussion, type Event, type Question, decisionRecords } from '../src/discuss/log.ts';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'specfit-discuss-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const q = (id: string, dependsOn: string[] = [], over: Partial<Question> = {}): Question => ({
  id,
  title: `T ${id}`,
  question: `Q ${id}?`,
  why: 'because',
  targets: ['flow:main#a'],
  options: [
    { key: 'a', label: 'A', consequence: 'ca', targets: [] },
    { key: 'b', label: 'B', consequence: 'cb', targets: ['flow:main#b'] },
  ],
  dependsOn,
  ...over,
});
const round = (...questions: Question[]): Event => ({ t: 'round', questions, version: 1 });
const file = (id: string) => join(dir, '.discuss', `${id}.jsonl`);
const lines = (id: string) => readFileSync(file(id), 'utf8').split('\n').filter(Boolean);
const status = (id: string, d: string) => {
  const x = readDiscussion(dir, id)!.decisions.find(y => y.question.id === d)!;
  return [x.status, x.answer];
};

describe('start and read', () => {
  test('a new discussion is empty and is the current one', () => {
    const d = startDiscussion(dir, 'flow:main#a');
    expect(d).toMatchObject({ scope: 'flow:main#a', session: null, round: 0, decisions: [], said: [], drafts: null, noChange: [] });
    expect(currentDiscussion(dir)).toEqual(d);
    expect(readDiscussion(dir, d.id)).toEqual(d);
  });

  test('ids sort by time, and a second start in the same instant sorts after', () => {
    const now = new Date('2026-12-16T10:00:00.000Z');
    const a = startDiscussion(dir, null, now);
    const b = startDiscussion(dir, null, now);
    expect(b.id > a.id).toBe(true);
    expect(currentDiscussion(dir)!.id).toBe(b.id);
  });

  test('no discussion yet is null', () => {
    expect(currentDiscussion(dir)).toBeNull();
    expect(readDiscussion(dir, '2026-12-16T10-00-00-000Z')).toBeNull();
  });
});

describe('answers', () => {
  test('a pick and an own answer become decided, a skip skipped, the rest stay open', () => {
    const { id } = startDiscussion(dir, null);
    append(dir, id, round(q('A'), q('B'), q('C'), q('D')));
    const d = append(dir, id, { t: 'answers', version: 2, answers: { A: { pick: 'a' }, B: { own: 'my way' }, C: { skip: true } } });
    expect(d.round).toBe(1);
    expect(d.decisions.map(x => [x.question.id, x.status, x.answer, x.version])).toEqual([
      ['A', 'decided', { pick: 'a' }, 2],
      ['B', 'decided', { own: 'my way' }, 2],
      ['C', 'skipped', { skip: true }, 2],
      ['D', 'open', null, 1],
    ]);
  });

  test('a pick that is not an option, an unknown question, and a second answer are refused', () => {
    const { id } = startDiscussion(dir, null);
    append(dir, id, round(q('A')));
    const before = readFileSync(file(id), 'utf8');
    expect(() => append(dir, id, { t: 'answers', version: 1, answers: { A: { pick: 'zzz' } } })).toThrow();
    expect(() => append(dir, id, { t: 'answers', version: 1, answers: { Z: { pick: 'a' } } })).toThrow();
    expect(() => append(dir, id, { t: 'answers', version: 1, answers: { A: { own: '  ' } } })).toThrow();
    append(dir, id, { t: 'answers', version: 1, answers: { A: { pick: 'a' } } });
    expect(() => append(dir, id, { t: 'answers', version: 1, answers: { A: { pick: 'b' } } })).toThrow();
    expect(readFileSync(file(id), 'utf8')).toBe(before + lines(id).at(-1) + '\n');
  });

  test('a __proto__ key in answers is only an unknown question', () => {
    const { id } = startDiscussion(dir, null);
    append(dir, id, round(q('A')));
    const answers = JSON.parse('{"__proto__": {"pick": "a"}}');
    expect(() => append(dir, id, { t: 'answers', version: 1, answers })).toThrow();
    writeFileSync(file(id), readFileSync(file(id), 'utf8') + '{"t":"answers","version":1,"answers":{"__proto__":{"pick":"a"},"A":{"pick":"b"}}}\n');
    expect(status(id, 'A')).toEqual(['open', null]);
    expect(({} as Record<string, unknown>).pick).toBeUndefined();
  });
});

describe('rounds', () => {
  test('1 to 4 questions, 2 to 4 options, no dependency inside a round, no repeated id', () => {
    const { id } = startDiscussion(dir, null);
    const bad: Event[] = [
      round(),
      round(q('A'), q('B'), q('C'), q('D'), q('E')),
      round(q('A', [], { options: [{ key: 'a', label: 'A', consequence: 'c', targets: [] }] })),
      round(q('A', [], { options: ['a', 'b', 'c', 'd', 'e'].map(k => ({ key: k, label: k, consequence: k, targets: [] })) })),
      round(q('A', [], { options: [{ key: 'a', label: 'A', consequence: 'c', targets: [] }, { key: 'a', label: 'B', consequence: 'c', targets: [] }] })),
      round(q('A'), q('B', ['A'])),
      round(q('A'), q('A')),
    ];
    for (const e of bad) expect(() => append(dir, id, e)).toThrow();
    expect(lines(id)).toHaveLength(1);
  });

  test('a question that is still open is replaced in place; a decided one cannot be', () => {
    const { id } = startDiscussion(dir, null);
    append(dir, id, round(q('A'), q('B')));
    append(dir, id, { t: 'answers', version: 1, answers: { A: { pick: 'a' } } });
    const d = append(dir, id, { t: 'round', version: 3, questions: [q('B', [], { question: 'reworded?' }), q('C')] });
    expect(d.round).toBe(2);
    expect(d.decisions.map(x => x.question.id)).toEqual(['A', 'B', 'C']);
    expect(d.decisions[1]).toMatchObject({ status: 'open', version: 3, question: { question: 'reworded?' } });
    expect(() => append(dir, id, round(q('A')))).toThrow();
  });
});

describe('reopen', () => {
  const setup = () => {
    const { id } = startDiscussion(dir, null);
    append(dir, id, round(q('A'), q('D')));
    append(dir, id, round(q('B', ['A'])));
    append(dir, id, round(q('C', ['B'])));
    append(dir, id, { t: 'answers', version: 1, answers: { A: { pick: 'a' }, B: { pick: 'a' }, C: { own: 'x' }, D: { pick: 'b' } } });
    return id;
  };

  test('withdraws what depended on it, and leaves the unrelated one', () => {
    const id = setup();
    append(dir, id, { t: 'reopen', id: 'A' });
    expect(['A', 'B', 'C'].map(k => status(id, k))).toEqual([['open', null], ['open', null], ['open', null]]);
    expect(status(id, 'D')).toEqual(['decided', { pick: 'b' }]);
  });

  test('a decision that became a comment can be reopened: it has no comment any more, its neighbour in the draft keeps it', () => {
    const id = setup();
    append(dir, id, { t: 'drafts', drafts: [{ id: 'd1', decisions: ['C', 'D'], targets: ['flow:main#a'], text: 'do it' }], noChange: [] });
    append(dir, id, { t: 'confirmed', made: [{ draft: 'd1', comment: 'c1' }] });
    const d = append(dir, id, { t: 'reopen', id: 'D' });
    expect(status(id, 'D')).toEqual(['open', null]);
    expect(d.decisions.map(x => [x.question.id, x.commentId])).toEqual([['A', undefined], ['D', undefined], ['B', undefined], ['C', 'c1']]);
    expect(() => append(dir, id, { t: 'reopen', id: 'D' })).toThrow(); // open already
    expect(() => append(dir, id, { t: 'reopen', id: 'nope' })).toThrow();
  });

  test('a dependent that became a comment is withdrawn too', () => {
    const id = setup();
    append(dir, id, { t: 'drafts', drafts: [{ id: 'd1', decisions: ['B'], targets: [], text: 't' }], noChange: [] });
    append(dir, id, { t: 'confirmed', made: [{ draft: 'd1', comment: 'c1' }] });
    const d = append(dir, id, { t: 'reopen', id: 'A' });
    expect(['A', 'B'].map(k => status(id, k))).toEqual([['open', null], ['open', null]]);
    expect(d.decisions.every(x => x.commentId === undefined)).toBe(true);
  });

  test('a cycle or an unknown id in a damaged log still ends', () => {
    const { id } = startDiscussion(dir, null);
    append(dir, id, round(q('A', ['B', 'ghost']), q('C')));
    append(dir, id, round(q('B', ['A'])));
    append(dir, id, { t: 'answers', version: 1, answers: { A: { pick: 'a' }, B: { pick: 'a' } } });
    const d = append(dir, id, { t: 'reopen', id: 'A' });
    expect(d.decisions.map(x => x.status)).toEqual(['open', 'open', 'open']);
  });

  test('reopening drops the drafts, which no longer match', () => {
    const id = setup();
    append(dir, id, { t: 'drafts', drafts: [{ id: 'd1', decisions: ['A'], targets: [], text: 't' }], noChange: [{ decision: 'D', reason: 'r' }] });
    const d = append(dir, id, { t: 'reopen', id: 'A' });
    expect(d.drafts).toBeNull();
    expect(d.noChange).toEqual([]);
  });
});

describe('drafts, discard and confirmed', () => {
  test('confirmed gives every decision of the draft its commentId, and drafts becomes null', () => {
    const { id } = startDiscussion(dir, null);
    append(dir, id, round(q('A'), q('B'), q('C')));
    append(dir, id, { t: 'answers', version: 1, answers: { A: { pick: 'a' }, B: { pick: 'b' }, C: { skip: true } } });
    const withDrafts = append(dir, id, { t: 'drafts', drafts: [{ id: 'd1', decisions: ['A', 'B'], targets: ['flow:main#a'], text: 'x' }], noChange: [] });
    expect(withDrafts.drafts).toHaveLength(1);
    const d = append(dir, id, { t: 'confirmed', made: [{ draft: 'd1', comment: 'c7' }] });
    expect(d.drafts).toBeNull();
    expect(d.decisions.map(x => x.commentId)).toEqual(['c7', 'c7', undefined]);
  });

  test('confirmed settles the decisions that need no change, also with no draft kept; reopen takes it back', () => {
    const { id } = startDiscussion(dir, null);
    append(dir, id, round(q('A'), q('B'), q('C')));
    append(dir, id, { t: 'answers', version: 1, answers: { A: { pick: 'a' }, B: { pick: 'b' }, C: { skip: true } } });
    append(dir, id, { t: 'drafts', drafts: [{ id: 'd1', decisions: ['A'], targets: [], text: 'x' }], noChange: ['B', 'C'].map(decision => ({ decision, reason: 'r' })) });
    const d = append(dir, id, { t: 'confirmed', made: [] });
    expect(d.decisions.map(x => [x.settled, x.commentId])).toEqual([[undefined, undefined], [true, undefined], [undefined, undefined]]);
    expect(append(dir, id, { t: 'reopen', id: 'B' }).decisions[1]!.settled).toBeUndefined();
  });

  test('an older log, where a decision that needed no change was drafted later, still reads', () => {
    const { id } = startDiscussion(dir, null);
    append(dir, id, round(q('A')));
    append(dir, id, { t: 'answers', version: 1, answers: { A: { pick: 'a' } } });
    append(dir, id, { t: 'drafts', drafts: [], noChange: [{ decision: 'A', reason: 'r' }] });
    append(dir, id, { t: 'confirmed', made: [] });
    append(dir, id, { t: 'drafts', drafts: [{ id: 'd1', decisions: ['A'], targets: [], text: 'x' }], noChange: [] });
    const [a] = append(dir, id, { t: 'confirmed', made: [{ draft: 'd1', comment: 'c1' }] }).decisions;
    expect([a!.commentId, a!.settled]).toEqual(['c1', undefined]);
  });

  test('drafts must name decided decisions, and confirmed needs drafts that exist', () => {
    const { id } = startDiscussion(dir, null);
    append(dir, id, round(q('A')));
    expect(() => append(dir, id, { t: 'drafts', drafts: [{ id: 'd1', decisions: ['A'], targets: [], text: 't' }], noChange: [] })).toThrow();
    expect(() => append(dir, id, { t: 'drafts', drafts: [{ id: 'd1', decisions: [], targets: [], text: 't' }], noChange: [] })).toThrow();
    expect(() => append(dir, id, { t: 'confirmed', made: [{ draft: 'd1', comment: 'c1' }] })).toThrow();
    append(dir, id, { t: 'answers', version: 1, answers: { A: { pick: 'a' } } });
    append(dir, id, { t: 'drafts', drafts: [{ id: 'd1', decisions: ['A'], targets: [], text: 't' }], noChange: [] });
    expect(() => append(dir, id, { t: 'confirmed', made: [{ draft: 'zz', comment: 'c1' }] })).toThrow();
    expect(append(dir, id, { t: 'discard' }).drafts).toBeNull();
  });
});

describe('say and session', () => {
  test('are kept in order', () => {
    const { id } = startDiscussion(dir, null);
    append(dir, id, { t: 'session', id: 'sess-1' });
    append(dir, id, { t: 'say', role: 'captain', text: 'why?', question: 'A' });
    const d = append(dir, id, { t: 'say', role: 'agent', text: 'because' });
    expect(d.session).toBe('sess-1');
    expect(d.said).toEqual([{ role: 'captain', text: 'why?', question: 'A' }, { role: 'agent', text: 'because' }]);
  });
});

describe('survives a restart', () => {
  test('readDiscussion equals the last state append returned, after every step', () => {
    const { id } = startDiscussion(dir, 'flow:main#a');
    const steps: Event[] = [
      { t: 'session', id: 's' },
      round(q('A'), q('B', [], { dependsOn: [] })),
      { t: 'say', role: 'agent', text: 'hi' },
      { t: 'answers', version: 1, answers: { A: { own: 'mine' }, B: { skip: true } } },
      { t: 'reopen', id: 'B' },
      { t: 'drafts', drafts: [{ id: 'd', decisions: ['A'], targets: ['flow:main#a'], text: 't' }], noChange: [] },
      { t: 'confirmed', made: [{ draft: 'd', comment: 'c1' }] },
    ];
    for (const e of steps) {
      const returned = append(dir, id, e);
      expect(readDiscussion(dir, id)).toEqual(returned);
    }
    expect(currentDiscussion(dir)).toEqual(readDiscussion(dir, id));
  });

  test('design.md and anything outside .discuss is untouched', () => {
    writeFileSync(join(dir, 'design.md'), '# x\n');
    const { id } = startDiscussion(dir, null);
    append(dir, id, round(q('A')));
    expect(readFileSync(join(dir, 'design.md'), 'utf8')).toBe('# x\n');
    expect(readdirSync(dir).sort()).toEqual(['.discuss', 'design.md']);
    expect(readdirSync(join(dir, '.discuss'))).toEqual([`${id}.jsonl`]);
  });
});

describe('a damaged log', () => {
  test('a torn or foreign line is skipped, and the rest still folds', () => {
    const { id } = startDiscussion(dir, null);
    append(dir, id, round(q('A')));
    const p = file(id);
    writeFileSync(p, readFileSync(p, 'utf8') + '{"t":"say","role":"alien","text":"x"}\n"just a string"\n[1]\n{"t":"nope"}\n{"t":"say","role":"agent","text":"ok"}\n{"t":"answers","version":1,"ans');
    const d = readDiscussion(dir, id)!;
    expect(d.said).toEqual([{ role: 'agent', text: 'ok' }]);
    expect(d.decisions).toHaveLength(1);
  });

  test('appending after a torn last line does not glue the event to it', () => {
    const { id } = startDiscussion(dir, null);
    writeFileSync(file(id), readFileSync(file(id), 'utf8') + '{"t":"say","role":"agent","tex');
    const d = append(dir, id, { t: 'say', role: 'captain', text: 'after' });
    expect(d.said).toEqual([{ role: 'captain', text: 'after' }]);
    expect(readDiscussion(dir, id)).toEqual(d);
  });

  test('a round whose question is badly shaped is dropped whole, even when the shape is only partly wrong', () => {
    const { id } = startDiscussion(dir, null);
    const p = file(id);
    const good = JSON.stringify({ t: 'round', version: 1, questions: [q('A')] });
    const badOption = JSON.stringify({ t: 'round', version: 1, questions: [q('B', [], { options: [{ key: 'a', label: 'A', consequence: 'c', targets: [] }, { key: 'b', label: 1 } as never] })] });
    const noTargets = JSON.stringify({ t: 'round', version: 1, questions: [q('D', [], { options: [{ key: 'a', label: 'A', consequence: 'c' }, { key: 'b', label: 'B', consequence: 'c', targets: [] }] as never })] });
    const badDeps = JSON.stringify({ t: 'round', version: 1, questions: [{ ...q('C'), dependsOn: [3] }] });
    const badAnswer = JSON.stringify({ t: 'answers', version: 1, answers: { A: { pick: 5 } } });
    const badDraft = JSON.stringify({ t: 'drafts', drafts: [{ id: 'd', decisions: ['A'], targets: 'x', text: 't' }], noChange: [] });
    writeFileSync(p, readFileSync(p, 'utf8') + [good, badOption, noTargets, badDeps, badAnswer, badDraft].join('\n') + '\n');
    const d = readDiscussion(dir, id)!;
    expect(d.decisions.map(x => x.question.id)).toEqual(['A']);
    expect(d.decisions[0]!.status).toBe('open');
    expect(d.drafts).toBeNull();
    expect(d.round).toBe(1);
  });

  test('a log without a start line is no discussion', () => {
    mkdirSync(join(dir, '.discuss'));
    const id = '2026-12-16T10-00-00-000Z';
    writeFileSync(file(id), JSON.stringify(round(q('A'))) + '\n');
    expect(readDiscussion(dir, id)).toBeNull();
    expect(currentDiscussion(dir)).toBeNull();
  });

  test('a second start line is ignored', () => {
    const { id } = startDiscussion(dir, 'x');
    writeFileSync(file(id), readFileSync(file(id), 'utf8') + '{"t":"start","scope":"y"}\n');
    expect(readDiscussion(dir, id)!.scope).toBe('x');
  });

  test('the newest valid discussion is current; startDiscussion still sorts after a damaged one', () => {
    const a = startDiscussion(dir, 'a', new Date('2026-12-16T10:00:00.000Z'));
    writeFileSync(file('2026-12-16T11-00-00-000Z'), 'garbage\n');
    expect(currentDiscussion(dir)).toEqual(a);
    const b = startDiscussion(dir, 'b', new Date('2026-12-16T10:30:00.000Z'));
    expect(b.id > '2026-12-16T11-00-00-000Z').toBe(true);
  });
});

describe('ids reach file paths', () => {
  test('anything but the shape startDiscussion makes is refused before the disk is touched', () => {
    const { id } = startDiscussion(dir, null);
    for (const bad of ['../x', `${id}/../${id}`, '', '.', 'a/b', `${id}\0`, 'plain', `${id}.jsonl`]) {
      expect(() => readDiscussion(dir, bad)).toThrow();
      expect(() => append(dir, bad, { t: 'discard' })).toThrow();
    }
    expect(readdirSync(join(dir, '.discuss'))).toEqual([`${id}.jsonl`]);
  });

  test('a symlinked log or folder is not followed', () => {
    const { id } = startDiscussion(dir, null);
    const outside = join(dir, 'outside.jsonl');
    writeFileSync(outside, '{"t":"start","scope":"evil"}\n');
    rmSync(file(id));
    symlinkSync(outside, file(id));
    expect(readDiscussion(dir, id)).toBeNull();
    expect(currentDiscussion(dir)).toBeNull();
    expect(() => append(dir, id, { t: 'discard' })).toThrow();
    expect(readFileSync(outside, 'utf8')).toBe('{"t":"start","scope":"evil"}\n');

    const other = mkdtempSync(join(tmpdir(), 'specfit-discuss-other-'));
    try {
      rmSync(join(dir, '.discuss'), { recursive: true });
      symlinkSync(other, join(dir, '.discuss'));
      expect(() => startDiscussion(dir, null)).toThrow();
      expect(currentDiscussion(dir)).toBeNull();
      expect(readdirSync(other)).toEqual([]);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  test('append to a missing discussion throws and creates nothing', () => {
    expect(() => append(dir, '2026-12-16T10-00-00-000Z', { t: 'discard' })).toThrow();
    expect(existsSync(join(dir, '.discuss'))).toBe(false);
  });
});

describe('append refuses what is not allowed', () => {
  test('without writing', () => {
    const { id } = startDiscussion(dir, null);
    const before = readFileSync(file(id), 'utf8');
    const bad = [{ t: 'start', scope: null }, { t: 'say', role: 'robot', text: 'x' }, { t: 'reopen', id: 'A' }, { t: 'session', id: 5 }, null, 'x'];
    for (const e of bad) expect(() => append(dir, id, e as never)).toThrow();
    expect(readFileSync(file(id), 'utf8')).toBe(before);
  });
});

test('advised: only after a talk that changed the first option; a cost is kept', () => {
  const d0 = startDiscussion(dir, null);
  const opts = (...ks: string[]) => ks.map(k => ({ key: k, label: k, consequence: 'gives', cost: 'costs', targets: [] }));
  const ask = (...ks: string[]) => append(dir, d0.id, { t: 'round', version: 1, questions: [q('A', [], { options: opts(...ks) })] }).decisions[0]!;
  ask('a', 'b');
  expect(ask('b', 'a').advised).toBeUndefined();
  append(dir, d0.id, { t: 'say', role: 'captain', text: 'thousands at once', question: 'A' });
  expect(ask('b', 'a').advised).toBeUndefined();
  const x = ask('a', 'b');
  expect(x.advised).toBe(true);
  expect(x.question.options[0]!.cost).toBe('costs');
  expect(ask('a', 'b').advised).toBe(true);
});

test('decisionRecords: what was decided in every discussion, with the talk; skipped and open ones are not there', () => {
  const one = startDiscussion(dir, null);
  append(dir, one.id, { t: 'round', version: 1, questions: [q('A'), q('B'), q('C')] });
  append(dir, one.id, { t: 'say', role: 'captain', text: 'why?', question: 'A' });
  append(dir, one.id, { t: 'answers', version: 1, answers: { A: { pick: 'b' }, B: { skip: true } } });
  append(dir, one.id, { t: 'drafts', drafts: [{ id: 'd1', decisions: ['A'], targets: ['flow:main#b'], text: 'x' }], noChange: [] });
  append(dir, one.id, { t: 'confirmed', made: [{ draft: 'd1', comment: 'c1' }] });
  const two = startDiscussion(dir, null);
  append(dir, two.id, { t: 'round', version: 1, questions: [q('A')] });
  append(dir, two.id, { t: 'answers', version: 1, answers: { A: { own: 'mine' } } });
  expect(decisionRecords(dir).map(r => [r.chosen, r.answer, r.confirmed, r.talk.length])).toEqual([[1, 'B', true, 1], [null, 'mine', false, 0]]);
});
