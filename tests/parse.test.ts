import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatComment, formatQuestion, parseDoc, serializeDoc } from '../src/parse/doc.ts';
import { assignIds, targetsOf } from '../src/ids.ts';
import type { ApiBlock, Block, DesignDoc, ErdBlock, FlowBlock, SeqBlock, SeqItem } from '../src/model.ts';

const md = readFileSync(join(import.meta.dir, '../fixtures/coffee/design.md'), 'utf8');

function block<K extends Block['kind']>(doc: DesignDoc, kind: K): Extract<Block, { kind: K }> {
  const b = doc.nodes.find((n): n is Block => 'kind' in n && n.kind === kind);
  if (!b) throw new Error(`no ${kind} block`);
  return b as Extract<Block, { kind: K }>;
}

function msgs(items: SeqItem[]): Extract<SeqItem, { type: 'msg' }>[] {
  return items.flatMap(it => (it.type === 'msg' ? [it] : it.branches.flatMap(b => msgs(b.items))));
}

function afterFence(src: string, fenceOpen: string, insert: string): string {
  const start = src.indexOf(fenceOpen);
  const close = src.indexOf('\n```\n', start) + '\n```\n'.length;
  return src.slice(0, close) + insert + src.slice(close);
}

describe('parseDoc / serializeDoc', () => {
  test('round-trips the fixture byte-for-byte', () => {
    expect(serializeDoc(parseDoc(md))).toBe(md);
  });

  test('round-trips documents with unparsed regions', () => {
    for (const src of [
      '',
      'no trailing newline',
      md.replace(/\n/g, '\r\n'),
      '# T\r\n\r\n<!-- @id p1 -->\r\npara\r\n',
      '<!-- a stray\nhtml comment -->\n\n- a list\n- item\n\n| a | b |\n|---|---|\n',
      '```erd id=core\nTable t {\n  id int\n}\n',
      '<!-- @sf-comment id=c1 target="prose:doc#p1" status=open -->never closed\n',
      '<!-- @id lonely -->\n\n```js\nconst x = 1;\n```\n',
    ]) {
      expect(serializeDoc(parseDoc(src))).toBe(src);
    }
    expect(block(parseDoc('```erd id=core\nTable t {\n  id int\n}\n'), 'erd').error?.message).toContain('Unclosed');
  });

  test('parses each block', () => {
    const doc = parseDoc(md);
    expect(doc.title).toBe('咖啡手沖課程預約');

    const flow: FlowBlock = block(doc, 'flow');
    expect(flow.id).toBe('user-booking');
    expect(flow.error).toBeUndefined();
    expect(flow.nodes.length).toBe(5);
    expect(flow.nodes.find(n => n.id === 'browse')).toMatchObject({ shape: 'start', label: '瀏覽課程', api: 'GET /classes' });
    expect(flow.nodes.find(n => n.id === 'done')?.shape).toBe('end');
    expect(flow.edges.map(e => e.id)).toEqual(['e:browse-pick', 'e:pick-fill', 'e:fill-submit', 'e:submit-done']);

    const seq: SeqBlock = block(doc, 'sequence');
    expect(seq.error).toBeUndefined();
    expect(seq.actors.map(a => a.id)).toEqual(['user', 'app', 'api', 'db']);
    const m = msgs(seq.items);
    expect(m.length).toBe(8);
    expect(m.map(x => x.id)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8']);
    expect(m.find(x => x.id === 'm2')?.api).toBe('GET /classes/{id}/seats');
    expect(m.find(x => x.id === 'm3')?.ret).toBe(true);

    const erd: ErdBlock = block(doc, 'erd');
    expect(erd.error).toBeUndefined();
    expect(erd.tables.map(t => t.id)).toEqual(['classes', 'bookings']);
    expect(erd.tables[1]?.fields.find(f => f.name === 'class_id')?.fk).toBe('classes.id');
    expect(erd.rels).toEqual([{ id: 'rel:bookings.class_id>classes.id', from: 'bookings.class_id', to: 'classes.id' }]);

    const api: ApiBlock = block(doc, 'openapi');
    expect(api.error).toBeUndefined();
    expect(api.ops.map(o => o.id)).toEqual(['getClasses', 'postBookings']);
    const post = api.ops[1];
    expect(post).toMatchObject({ method: 'POST', path: '/bookings', tables: ['bookings', 'classes'] });
    expect(post?.body?.map(f => f.name)).toEqual(['class_id', 'name', 'email']);
    expect(post?.responses.map(r => r.code)).toEqual([201, 400]);
  });

  test('a broken block reports its line and keeps the others', () => {
    const broken = md.replace('  class_id int\n', 'Table {\n');
    const doc = parseDoc(broken);
    const erd = block(doc, 'erd');
    const line = erd.raw.split('\n').indexOf('Table {') + 1;
    expect(line).toBeGreaterThan(0);
    expect(erd.error?.line).toBe(line);
    expect(erd.error?.message).toBeTruthy();
    expect(block(doc, 'sequence').error).toBeUndefined();
    expect(block(doc, 'flow').error).toBeUndefined();
    expect(block(doc, 'openapi').error).toBeUndefined();
    expect(serializeDoc(doc)).toBe(broken);
  });

  test('a broken Mermaid or YAML block reports its line', () => {
    const doc = parseDoc(
      md
        .replace('  api-->>app: 200 seats_left\n', '  api-->>app: 200 seats_left\n  this is not mermaid\n')
        .replace('  fill --> submit\n', '  fill ==> submit\n')
        .replace("      summary: 建立預約\n", "      summary: [建立預約\n"),
    );
    const seq = block(doc, 'sequence');
    expect(seq.error?.line).toBe(seq.raw.split('\n').indexOf('  this is not mermaid') + 1);
    const flow = block(doc, 'flow');
    expect(flow.error?.line).toBe(flow.raw.split('\n').indexOf('  fill ==> submit') + 1);
    const api = block(doc, 'openapi');
    expect(api.error?.line).toBeGreaterThan(0);
    expect(block(doc, 'erd').error).toBeUndefined();
  });

  test('comment markers parse and serialize', () => {
    const marker =
      '<!-- @sf-comment id=c7 target="sequence:booking#m4" at=2026-12-15T10:02 status=open -->送出前要先確認還有名額，滿了回 409<!-- /@sf-comment -->';
    const question =
      '<!-- @sf-question id=q1 for=c7 target="sequence:booking#m4" -->名額不足時要回 409 還是 422？<!-- /@sf-question -->';
    const withComment = afterFence(md, '```sequence id=booking', `\n${marker}\n${question}\n`);
    const doc = parseDoc(withComment);
    expect(doc.comments.length).toBe(1);
    expect(doc.comments[0]).toMatchObject({
      id: 'c7',
      target: ['sequence:booking#m4'],
      at: '2026-12-15T10:02',
      status: 'open',
      text: '送出前要先確認還有名額，滿了回 409',
    });
    expect(doc.questions).toEqual([
      expect.objectContaining({ id: 'q1', for: 'c7', target: ['sequence:booking#m4'], text: '名額不足時要回 409 還是 422？' }),
    ]);
    expect(serializeDoc(doc)).toBe(withComment);
  });

  test('multi-target comments', () => {
    const marker =
      '<!-- @sf-comment id=c2 target="erd:core#bookings erd:core#classes" at=2026-12-15T10:05 status=applying -->要記錄預約狀態<!-- /@sf-comment -->';
    const doc = parseDoc(afterFence(md, '```erd id=core', `\n${marker}\n`));
    expect(doc.comments[0]?.target).toEqual(['erd:core#bookings', 'erd:core#classes']);
    expect(doc.comments[0]?.status).toBe('applying');
  });

  test('Mermaid subset: alt/else/end, Note, branch nodes and dashed labelled edges', () => {
    const src = [
      '# t',
      '',
      '```sequence id=s',
      'sequenceDiagram',
      '  participant app',
      '  %% @id ask',
      '  app->>api: check seats',
      '  Note over api: reads classes.seats',
      '  %% @id has-seats',
      '  alt seats left',
      '    %% @id ok',
      '    api-->>app: 200',
      '  else full',
      '    %% @id full',
      '    api-->>app: 409',
      '  end',
      '```',
      '',
      '```flow id=f',
      'flowchart TD',
      '  a([start]) --> b{{seats left?}}',
      '  b -->|yes| c[book]',
      '  b -.->|no| d([sorry])',
      '```',
      '',
    ].join('\n');
    const doc = parseDoc(src);
    const seq = block(doc, 'sequence');
    expect(seq.error).toBeUndefined();
    expect(seq.actors).toEqual([{ id: 'app', label: 'app' }, { id: 'api', label: 'api' }]);
    expect(seq.items[0]).toMatchObject({ type: 'msg', id: 'ask', note: 'reads classes.seats', ret: false });
    const alt = seq.items[1];
    expect(alt?.type).toBe('alt');
    if (alt?.type !== 'alt') throw new Error('expected alt');
    expect(alt.id).toBe('has-seats');
    expect(alt.branches.map(b => [b.cond, b.items.map(i => i.id)])).toEqual([
      ['seats left', ['ok']],
      ['full', ['full']],
    ]);

    const flow = block(doc, 'flow');
    expect(flow.error).toBeUndefined();
    expect(flow.nodes.map(n => [n.id, n.shape, n.label])).toEqual([
      ['a', 'start', 'start'],
      ['b', 'branch', 'seats left?'],
      ['c', 'step', 'book'],
      ['d', 'end', 'sorry'],
    ]);
    expect(flow.edges).toEqual([
      { id: 'e:a-b', from: 'a', to: 'b' },
      { id: 'e:b-c', from: 'b', to: 'c', label: 'yes' },
      { id: 'e:b-d', from: 'b', to: 'd', label: 'no', dashed: true },
    ]);
    expect(serializeDoc(doc)).toBe(src);
  });

  test('from: markers become fromCode', () => {
    const src = [
      '```flow id=f',
      'flowchart LR',
      '  %% @from a src/routes.ts',
      '  a[x] --> b[y]',
      '```',
      '```sequence id=s',
      'sequenceDiagram',
      '  %% @id m1',
      '  %% @from src/client.ts',
      '  a->>b: hi',
      '```',
      '```erd id=e',
      "Table t [note: 'from: db/schema.sql'] {",
      "  id int [pk, note: 'from: db/schema.sql']",
      '  extra int',
      '}',
      '```',
      '```openapi id=o',
      'openapi: 3.1.0',
      'paths:',
      '  /t:',
      '    get:',
      '      operationId: getT',
      '      x-from: src/routes.ts',
      '      responses: {}',
      '```',
      '',
    ].join('\n');
    const doc = parseDoc(src);
    expect([...(block(doc, 'flow').fromCode ?? [])]).toEqual(['a']);
    expect([...(block(doc, 'sequence').fromCode ?? [])]).toEqual(['m1']);
    expect([...(block(doc, 'erd').fromCode ?? [])].sort()).toEqual(['t', 't.id']);
    expect([...(block(doc, 'openapi').fromCode ?? [])]).toEqual(['getT']);
  });

  test('an unknown fence kind passes through untouched', () => {
    const scenario = '```scenario id=happy\nsteps:\n  - user picks a class\n```\n';
    const src = afterFence(md, '```openapi id=api', `\n${scenario}`);
    const doc = parseDoc(src);
    expect(doc.nodes.filter(n => 'kind' in n).map(n => (n as Block).kind)).toEqual(['flow', 'sequence', 'erd', 'openapi']);
    expect(serializeDoc(doc)).toBe(src);
  });
});

describe('ids', () => {
  test('assignIds adds missing ids without touching existing ones', () => {
    const stripped = md.replace('  %% @id m5\n', '').replace('<!-- @id p-sys -->\n', '');
    const before = parseDoc(stripped);
    const original = [...targetsOf(parseDoc(md)).keys()].filter(
      k => k !== 'sequence:booking#m5' && k !== 'prose:doc#p-sys',
    );

    const { doc, added } = assignIds(before);
    expect(added.length).toBe(2);
    const newSeq = added.find(t => t.startsWith('sequence:booking#'));
    const newProse = added.find(t => t.startsWith('prose:doc#'));
    expect(newSeq).toBeDefined();
    expect(newProse).toBeDefined();
    expect(original).not.toContain(newSeq);
    expect(original).not.toContain(newProse);

    const after = [...targetsOf(doc).keys()];
    for (const k of original) expect(after).toContain(k);
    expect(after.length).toBe(original.length + 2);

    const out = serializeDoc(doc);
    const seqId = newSeq!.split('#')[1];
    expect(out).toContain(`  %% @id ${seqId}\n  api->>db: insert bookings\n`);
    expect(out).toContain(`<!-- @id ${newProse!.split('#')[1]} -->\nApp 送出前先查詢`);
    expect(msgs(block(doc, 'sequence').items).find(m => m.label === 'insert bookings')?.id).toBe(seqId);

    const again = assignIds(doc);
    expect(again.added).toEqual([]);
    expect(serializeDoc(again.doc)).toBe(out);
  });

  test('assignIds fills a missing operationId', () => {
    const stripped = md.replace('      operationId: postBookings\n', '');
    const { doc, added } = assignIds(parseDoc(stripped));
    expect(added).toEqual(['openapi:api#postBookings']);
    expect(serializeDoc(doc)).toBe(md);
  });

  test('targetsOf lists every element', () => {
    const targets = targetsOf(parseDoc(md));
    for (const t of [
      'sequence:booking#m4',
      'sequence:booking#user',
      'erd:core#bookings',
      'erd:core#bookings.class_id',
      'erd:core#rel:bookings.class_id>classes.id',
      'openapi:api#postBookings',
      'openapi:api#postBookings@201',
      'flow:user-booking#submit',
      'flow:user-booking#e:submit-done',
      'prose:doc#p-goal',
    ]) {
      expect(targets.has(t)).toBe(true);
    }
    expect(targets.get('sequence:booking#m4')).toEqual({
      kind: 'sequence',
      blockId: 'booking',
      elementId: 'm4',
      label: 'App → Booking API: POST /bookings',
    });
  });

  test('CJK labels survive', () => {
    const seq = block(parseDoc(md), 'sequence');
    expect(msgs(seq.items).find(m => m.id === 'm1')?.label).toBe('選好時段，送出表單');
  });
});

describe('review round 1', () => {
  const comment = (id: string, target: string, text: string) =>
    `<!-- @sf-comment id=${id} target="${target}" at=2026-12-15T10:00 status=open -->${text}<!-- /@sf-comment -->`;

  test('I1: an unclosed marker does not swallow the blocks after it', () => {
    const src =
      md.replace('<!-- @id h-sys -->', '<!-- @sf-comment id=c1 target="flow:user-booking#pick" status=open -->never closed\n\n<!-- @id h-sys -->') +
      `\n${comment('c2', 'erd:core#bookings', '要記錄預約狀態')}\n`;
    const doc = parseDoc(src);
    for (const kind of ['flow', 'sequence', 'erd', 'openapi'] as const) expect(block(doc, kind).error).toBeUndefined();
    expect(doc.comments.map(c => c.id)).toEqual(['c2']);
    expect(serializeDoc(doc)).toBe(src);
  });

  test('I1: an unclosed marker right before a fence leaves the fence alone', () => {
    const src = afterFence(md, '```flow id=user-booking', `\n${comment('c1', 'x', 'open').replace('<!-- /@sf-comment -->', '')}\n`)
      .replace('\n\n```sequence id=booking', '\n```sequence id=booking');
    const doc = parseDoc(src);
    expect(block(doc, 'sequence').error).toBeUndefined();
    expect(doc.comments).toEqual([]);
    expect(serializeDoc(doc)).toBe(src);
  });

  test('I2: a block that throws becomes that block\'s error and the others still parse', () => {
    const anchors = Array.from({ length: 12 }, (_, i) => `a${i}: &a${i} [${(i ? `*a${i - 1}, ` : 'x, ').repeat(12)}x]`).join('\n');
    const bomb = '```openapi id=bomb\n' + anchors + '\n```\n';
    const src = afterFence(md, '```erd id=core', `\n${bomb}`);
    let doc!: DesignDoc;
    expect(() => (doc = parseDoc(src))).not.toThrow();
    const bombBlock = doc.nodes.find((n): n is ApiBlock => 'kind' in n && n.kind === 'openapi' && n.id === 'bomb');
    expect(bombBlock?.error?.line).toBeGreaterThan(0);
    expect(bombBlock?.error?.message).toBeTruthy();
    expect(bombBlock?.ops).toEqual([]);
    expect(block(doc, 'erd').error).toBeUndefined();
    expect(block(doc, 'erd').tables.length).toBe(2);
    expect(serializeDoc(doc)).toBe(src);
  });

  test('F3: changed comment and question fields are serialized', () => {
    const question = '<!-- @sf-question id=q1 for=c7 target="sequence:booking#m4" -->409 還是 422？<!-- /@sf-question -->';
    const src = afterFence(md, '```sequence id=booking', `\n${comment('c7', 'sequence:booking#m4', '先確認名額')}\n${question}\n`);

    const statusDoc = parseDoc(src);
    statusDoc.comments[0]!.status = 'applied';
    const applied = serializeDoc(statusDoc);
    expect(applied).toContain(
      '<!-- @sf-comment id=c7 target="sequence:booking#m4" at=2026-12-15T10:00 status=applied -->先確認名額<!-- /@sf-comment -->',
    );
    expect(parseDoc(applied).comments[0]?.status).toBe('applied');

    const textDoc = parseDoc(src);
    textDoc.comments[0]!.text = '滿了回 409';
    textDoc.comments[0]!.target = ['sequence:booking#m4', 'openapi:api#postBookings'];
    textDoc.questions[0]!.text = '要回 409';
    const edited = serializeDoc(textDoc);
    expect(edited).toContain(
      '<!-- @sf-comment id=c7 target="sequence:booking#m4 openapi:api#postBookings" at=2026-12-15T10:00 status=open -->滿了回 409<!-- /@sf-comment -->',
    );
    expect(edited).toContain('<!-- @sf-question id=q1 for=c7 target="sequence:booking#m4" -->要回 409<!-- /@sf-question -->');

    expect(serializeDoc(parseDoc(src))).toBe(src);
  });

  test('F3: text with --> and newlines survives format → parse → serialize', () => {
    const text = 'a --> b & c\n\nsecond <!-- /@sf-comment --> line';
    const marker = formatComment({ id: 'c9', target: ['erd:core#bookings'], text, at: '2026-12-16T09:00', status: 'open' });
    expect(marker.indexOf('-->')).toBe(marker.indexOf(' -->') + 1);
    expect(marker.indexOf('-->', marker.indexOf(' -->') + 4)).toBe(marker.length - '-->'.length);
    const src = afterFence(md, '```erd id=core', `\n${marker}\n`);
    const doc = parseDoc(src);
    expect(doc.comments[0]?.text).toBe(text);
    expect(block(doc, 'openapi').error).toBeUndefined();
    expect(serializeDoc(doc)).toBe(src);
    expect(formatQuestion({ id: 'q2', for: 'c9', target: ['a', 'b'], text: 'x --> y' })).toBe(
      '<!-- @sf-question id=q2 for=c9 target="a b" -->x --&gt; y<!-- /@sf-question -->',
    );
  });

  test('F4: a duplicate sequence id is an error on its second occurrence', () => {
    const src = md.replace('  %% @id m5\n', '  %% @id m1\n');
    const seq = block(parseDoc(src), 'sequence');
    const lines = seq.raw.split('\n');
    expect(seq.error).toEqual({ line: lines.lastIndexOf('  %% @id m1') + 1, message: 'duplicate id m1' });
  });

  test('F4: parallel flow edges get distinct ids', () => {
    const flow = block(parseDoc('```flow id=f\nflowchart LR\n  a --> b\n  a -.->|retry| b\n  a --> b\n```\n'), 'flow');
    expect(flow.error).toBeUndefined();
    expect(flow.edges.map(e => e.id)).toEqual(['e:a-b', 'e:a-b~2', 'e:a-b~3']);
  });

  test('F5: annotations attach only to the next message or participant', () => {
    const src = [
      '```sequence id=s',
      'sequenceDiagram',
      '  alt ok',
      '    %% @id m1',
      '    a->>b: x',
      '    %% @id oops',
      '    %% @api GET /oops',
      '  else no',
      '    a->>b: y',
      '    %% @id m2',
      '    a->>b: z',
      '    %% @id oops2',
      '    Note over a: n',
      '    a->>b: w',
      '    %% @id oops3',
      '  end',
      '  a->>b: v',
      '```',
      '',
    ].join('\n');
    const doc = parseDoc(src);
    const seq = block(doc, 'sequence');
    expect(seq.error).toBeUndefined();
    expect(msgs(seq.items).map(m => [m.label, m.id, m.api])).toEqual([
      ['x', 'm1', undefined],
      ['y', '', undefined],
      ['z', 'm2', undefined],
      ['w', '', undefined],
      ['v', '', undefined],
    ]);
    const { doc: filled } = assignIds(doc);
    const ids = msgs(block(filled, 'sequence').items).map(m => m.id);
    expect(new Set(ids).size).toBe(5);
    expect(ids.some(id => id.startsWith('oops'))).toBe(false);
  });
});
