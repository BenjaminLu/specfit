import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { criteria, handoffFull } from '../src/export/handoff.ts';
import { cleanDesign } from '../src/export/clean.ts';
import { dbmlText } from '../src/export/dbml.ts';
import { EXPORT_KINDS, ExportPathError, exportText, writeExports } from '../src/export/index.ts';
import { openapiText } from '../src/export/openapi.ts';
import { isBlock, type ApiBlock } from '../src/model.ts';
import { formatComment, formatQuestion, parseDoc } from '../src/parse/doc.ts';
import { exampleRequest, hmacHex, stringToSign } from '../src/request.ts';
import { ROUND_LOCK, takeRoundLock } from '../src/round-lock.ts';
import { atomicWrite, DesignStore } from '../src/store.ts';
import { at, originOf } from './urls.ts';

const fixture = readFileSync(join(import.meta.dir, '../fixtures/coffee/design.md'), 'utf8');
/** The fixture without its one inconsistency (m2 calls GET /classes/{id}/seats, which the API lacks). */
const consistent = fixture.replace('  %% @api GET /classes/{id}/seats\n', '');
const bin = join(import.meta.dir, '../bin/specfit.ts');

let root: string;
let dir: string;
/** The command on `root`/design, with a home folder of its own. */
const cliEnv = () => ({ ...process.env, HOME: root, SPECFIT_HOME: join(root, 'design') });
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'specfit-export-'));
  dir = join(root, 'design', 'coffee');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'design.md'), fixture);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const md = () => readFileSync(join(dir, 'design.md'), 'utf8');
const count = (s: string, sub: string) => s.split(sub).length - 1;
/** The lines of `## heading` up to the next `## `. */
const section = (text: string, heading: string) => {
  const at = text.indexOf(`\n## ${heading}`);
  if (at < 0) return '';
  const rest = text.slice(at + 1);
  const end = rest.indexOf('\n## ', 1);
  return end < 0 ? rest : rest.slice(0, end);
};

const comment = (id: string, target: string, text: string, status = 'open') =>
  formatComment({ id, target: target ? [target] : [], text, at: '2026-12-16T10:00', status: status as 'open' });

/** The fixture after a round answering "full means 409": a 409 response and an alt in the sequence. */
const with409 = (s: string, desc = '名額已滿') =>
  s
    .replace(
      '              example: { code: invalid_request, message: email 格式不正確 }\ncomponents:',
      `              example: { code: invalid_request, message: email 格式不正確 }\n        '409':\n          description: ${desc}\n          content:\n            application/json:\n              schema: { $ref: '#/components/schemas/Error' }\ncomponents:`,
    )
    .replace(
      '  %% @id m7\n  api-->>app: 201 Created\n',
      '  %% @id alt1\n  alt 還有名額\n    %% @id m7\n    api-->>app: 201 Created\n  else 名額已滿\n    %% @id m9\n    api-->>app: 409 名額已滿\n  end\n',
    );

describe('clean export', () => {
  test('clean export has no @sf-comment and no @id and still parses', () => {
    const withMarks = fixture.replace('\n<!-- @id h-out -->', `\n${comment('c1', 'sequence:booking#m4', '滿了要回 409')}\n${formatQuestion({ id: 'q1', for: 'c1', target: ['sequence:booking#m4'], text: '回 409 還是 422？' })}\n\n<!-- @id h-out -->`);
    const doc = parseDoc(withMarks);
    expect(doc.comments).toHaveLength(1);
    const clean = cleanDesign(doc);
    expect(clean).not.toContain('@sf-comment');
    expect(clean).not.toContain('@sf-question');
    expect(clean).not.toContain('@id');
    const again = parseDoc(clean);
    expect(again.nodes.filter(isBlock).map(b => [b.kind, b.id, b.error])).toEqual(doc.nodes.filter(isBlock).map(b => [b.kind, b.id, undefined]));
    const proseText = (d: typeof doc) => d.nodes.flatMap(n => (isBlock(n) ? [] : [n.text]));
    expect(proseText(again)).toEqual(proseText(doc));
    expect(again.comments).toEqual([]);
    // A dropped marker takes its line with it: no run of blank lines where it was.
    expect(clean).not.toMatch(/\n\n\n/);

    const kept = cleanDesign(doc, { keepComments: true });
    expect(kept).toContain('@sf-comment id=c1');
    expect(kept).toContain('@sf-question id=q1');
    expect(kept).not.toMatch(/@id /);
    expect(parseDoc(kept).comments.map(c => c.text)).toEqual(['滿了要回 409']);
  });
});

describe('openapi and dbml', () => {
  test('one block is exported as written', () => {
    const doc = parseDoc(fixture);
    const api = doc.nodes.filter(isBlock).find(b => b.kind === 'openapi')!;
    expect(openapiText(doc)).toBe(api.raw);
    expect(dbmlText(doc)).toBe(doc.nodes.filter(isBlock).find(b => b.kind === 'erd')!.raw);
  });

  test('several blocks are merged into one file; one that does not parse is named, not merged', () => {
    const extra =
      '\n```openapi id=admin\nopenapi: 3.1.0\ninfo: { title: Admin, version: 0.1.0 }\npaths:\n  /admin/classes:\n    post:\n      operationId: postAdminClasses\n      responses:\n        \'201\': { description: created }\ncomponents:\n  schemas:\n    Admin: { type: object }\n```\n' +
      '\n```openapi id=broken\nopenapi: [\n```\n' +
      '\n```erd id=extra\nTable teachers {\n  id int [pk]\n}\n```\n';
    const doc = parseDoc(fixture + extra);
    const yaml = openapiText(doc);
    expect(yaml).toContain('# Merged from the OpenAPI blocks api, admin, broken.');
    expect(yaml).toMatch(/# Left out: block broken does not parse/);
    const merged = parseYaml(yaml) as { paths: Record<string, unknown>; components: { schemas: Record<string, unknown>; securitySchemes: Record<string, unknown> }; info: { title: string } };
    expect(Object.keys(merged.paths)).toEqual(['/classes', '/bookings', '/admin/classes']);
    expect(Object.keys(merged.components.schemas)).toEqual(['Class', 'Booking', 'Error', 'Admin']);
    expect(Object.keys(merged.components.securitySchemes)).toEqual(['ClientSignature']);
    expect(merged.info.title).toBe('Booking API');

    const dbml = dbmlText(doc);
    expect(dbml).toContain('// erd id=core\nTable classes');
    expect(dbml).toContain('// erd id=extra\nTable teachers');
  });
});

describe('criteria', () => {
  test('every op × response, signing per signed op, every table and relation, every non-return step, the flow path', () => {
    const c = criteria(parseDoc(fixture));
    const by = (g: string) => c.filter(x => x.group === g);
    // 3 responses + 2 signed operations.
    expect(by('api')).toHaveLength(5);
    expect(by('api').filter(x => x.text.includes('簽章無效時回 401'))).toHaveLength(2);
    expect(by('api').find(x => x.text.startsWith('`POST /bookings` 的請求依 x-signature'))!.text).toContain('`signature_mismatch`、`timestamp_expired`、`nonce_reused`');
    expect(by('api').find(x => x.targets.includes('openapi:api#postBookings@201'))!.text).toContain('header `Idempotency-Key`');
    expect(by('api').find(x => x.targets.includes('openapi:api#postBookings@201'))!.text).toContain('`Location`');
    expect(by('api').find(x => x.targets.includes('openapi:api#getClasses@200'))!.text).toContain('query `from`、`level`、`limit`');
    expect(by('data').map(x => x.targets[0])).toEqual(['erd:core#classes', 'erd:core#bookings', 'erd:core#rel:bookings.class_id>classes.id']);
    expect(by('sequence').map(x => x.targets[0])).toEqual(['m1', 'm2', 'm4', 'm5', 'm8'].map(m => `sequence:booking#${m}`));
    expect(by('flow').map(x => x.text)).toEqual(['使用者流程 `user-booking` 走得通：瀏覽課程 → 選時段 → 填資料 → 送出預約 → 收到確認']);
  });

  test('alt branches and flow branches get their own criteria; enums get theirs', () => {
    const s = with409(fixture)
      .replace('  submit --> done\n', '  submit --> done\n  submit -->|名額已滿| full{{顯示額滿}}\n  full --> pick\n')
      .replace('Table bookings {\n  id int [pk]\n', 'Enum booking_status {\n  confirmed\n  cancelled\n}\n\nTable bookings {\n  id int [pk]\n  status booking_status [default: \'confirmed\']\n');
    const c = criteria(parseDoc(s));
    expect(c.filter(x => x.group === 'sequence' && x.text.startsWith('Sequence 分支')).map(x => x.text)).toEqual([
      'Sequence 分支有實作：alt「還有名額」：201 Created',
      'Sequence 分支有實作：alt「名額已滿」：409 名額已滿',
    ]);
    expect(c.filter(x => x.group === 'flow').map(x => x.text)).toEqual([
      '使用者流程 `user-booking` 走得通：瀏覽課程 → 選時段 → 填資料 → 送出預約 → 收到確認',
      '分支走得通：送出預約 →（名額已滿）→ 顯示額滿 → 回到 選時段',
    ]);
    expect(c.find(x => x.text.includes('enum'))!.text).toBe('`bookings.status` 在 migration 裡是 enum：confirmed / cancelled，預設 confirmed');
  });
});

describe('handoff full', () => {
  test('handoff full on the fixture', async () => {
    const doc = parseDoc(fixture);
    const h = handoffFull(doc, { name: 'coffee', path: '~/Specfit/coffee/design.md', version: 4 });
    // The sections of spec §5.8, in order.
    const heads = [...h.matchAll(/^## (.*)$/gm)].map(m => m[1]);
    expect(heads).toEqual(['要做什麼、為什麼', '範圍外', '設計本體', '驗收條件', '已知限制與未解決的評論', '設計稿位置與版本']);
    expect(section(h, '要做什麼、為什麼')).toContain('讓想學手沖咖啡的人');
    expect(section(h, '範圍外')).toContain('付款、候補名單與取消預約不在這一版。');
    // The 4 fenced blocks, as written minus the review marks.
    expect(count(h, '```mermaid\nflowchart LR')).toBe(1);
    expect(count(h, '```mermaid\nsequenceDiagram')).toBe(1);
    expect(count(h, '```dbml\nTable classes')).toBe(1);
    expect(count(h, '```yaml\nopenapi: 3.1.0')).toBe(1);
    expect(h).not.toContain('@id');
    expect(h).toContain('- [ ] `POST /bookings`');
    // The fixture's own inconsistency (m2) leaves the design unsettled.
    expect(h).toContain('> ⚠ 設計未完全確定：還有 1 處視圖之間不一致，見「已知限制與未解決的評論」。');
    // Where the design is aside, it names no tool.
    expect(h.replaceAll('~/Specfit/coffee/', '')).not.toMatch(/specfit|claude|codex/i);
    // What the captain added during design: params, response headers, signing, real examples.
    expect(h).toContain('- query `limit`（integer，選填，預設 20）：最多幾筆。例：`20`');
    expect(h).toContain('- header `Idempotency-Key`');
    expect(h).toContain('- header `Location`（string）：新預約的網址。例：`/bookings/101`');
    expect(h).toContain('"title": "手沖入門"');
    expect(h).toContain('"message": "email 格式不正確"');
    expect(h).toContain('{"class_id":12,"name":"王小明","email":"ming@example.com"}');
    expect(h).toContain('### 請求簽章 ClientSignature');
    expect(h).toContain('`X-Signature` = hex(HMAC-SHA256(client_secret, 簽章字串))。和伺服器時間相差超過 300 秒就拒絕');
    expect(h).toContain('- `nonce_reused`：nonce 重複');
    // The example signature is the one the page computes (WebCrypto), for each operation.
    const api = doc.nodes.filter(isBlock).find((b): b is ApiBlock => b.kind === 'openapi')!;
    for (const op of api.ops) {
      const req = exampleRequest(op, doc);
      expect(h).toContain(`X-Signature: ${await hmacHex('demo-secret', await stringToSign(op, doc, req))}`);
    }
    expect(section(h, '已知限制與未解決的評論')).toContain('API 檢視裡沒有 GET /classes/{id}/seats');
    expect(section(h, '設計稿位置與版本')).toContain('設計稿：`~/Specfit/coffee/design.md`（目錄 `~/Specfit/coffee/`）');
    expect(section(h, '設計稿位置與版本')).toContain('版本：v4');
  });

  test('⚠ 設計未完全確定 appears exactly when comments or consistency issues are open, with each one and its question', () => {
    expect(consistent).not.toBe(fixture);
    expect(handoffFull(parseDoc(consistent), { name: 'coffee', path: '~/Specfit/coffee/design.md', version: 5 })).not.toContain('⚠');
    const open = consistent + '\n' + comment('c1', 'sequence:booking#m4', '滿了要回 409') + '\n' + formatQuestion({ id: 'q1', for: 'c1', target: ['sequence:booking#m4'], text: '回 409 還是 422？' }) + '\n' + comment('c2', '', '整體再簡單一點') + '\n';
    const h = handoffFull(parseDoc(open), { name: 'coffee', path: '~/Specfit/coffee/design.md', version: 5 });
    expect(h).toContain('⚠ 設計未完全確定');
    const limits = section(h, '已知限制與未解決的評論');
    expect(limits).toContain('- c1，對象 App → Booking API: POST /bookings（`sequence:booking#m4`）：滿了要回 409');
    expect(limits).toContain('  - 反問：回 409 還是 422？');
    expect(limits).toContain('- c2，對象 還沒掛到元素上：整體再簡單一點');
    expect(h).toContain('> ⚠ 設計未完全確定：還有 2 則未解決的評論，見「已知限制與未解決的評論」。');
    const applied = open.replace(/status=open/g, 'status=applied');
    expect(handoffFull(parseDoc(applied), { name: 'coffee', path: '~/Specfit/coffee/design.md', version: 5 })).not.toContain('⚠ 設計未完全確定');
  });

  test('⚠ 設計未完全確定 also appears with no comment at all when the views disagree, and states both counts', () => {
    const h = handoffFull(parseDoc(fixture), { name: 'coffee', path: '~/Specfit/coffee/design.md', version: 1 });
    expect(h).toContain('> ⚠ 設計未完全確定：還有 1 處視圖之間不一致');
    expect(section(h, '已知限制與未解決的評論')).toStartWith('## 已知限制與未解決的評論\n\n⚠ 設計未完全確定\n\n### 視圖之間不一致的地方');
    const both = handoffFull(parseDoc(fixture + '\n' + comment('c1', '', 'x') + '\n'), { name: 'coffee', path: '~/Specfit/coffee/design.md', version: 1 });
    expect(both).toContain('> ⚠ 設計未完全確定：還有 1 則未解決的評論、1 處視圖之間不一致，見「已知限制與未解決的評論」。');
    const en = handoffFull(parseDoc(fixture), { name: 'coffee', path: '~/Specfit/coffee/design.md', version: 1, lang: 'en' });
    expect(en).toContain('> ⚠ Design not fully settled: 1 inconsistency(ies) between the views; see');
  });

  test('the words follow the configured language; the design text is never converted', () => {
    const en = handoffFull(parseDoc(fixture + '\n' + comment('c1', '', 'x') + '\n'), { name: 'coffee', path: '~/Specfit/coffee/design.md', version: 1, lang: 'en' });
    expect([...en.matchAll(/^## (.*)$/gm)].map(m => m[1])).toEqual(['What to build and why', 'Out of scope', 'The design', 'Acceptance criteria', 'Known limits and unresolved comments', 'Where the design is, and its version']);
    expect(en).toContain('⚠ Design not fully settled');
    const cn = handoffFull(parseDoc(fixture), { name: 'coffee', path: '~/Specfit/coffee/design.md', version: 1, lang: 'zh-CN' });
    expect(cn).toContain('## 验收条件');
    expect(cn).toContain('讓想學手沖咖啡的人');
    // Design text that sits inside the words is put in after the conversion.
    expect(cn).toContain('成功回 200（近期課程列表）');
    expect(cn).not.toContain('近期课程列表');
    expect(cn).toContain('預約已建立');
    expect(cn).not.toContain('预约已建立');
    const branchy = consistent.replace('  submit --> done\n', '  submit --> done\n  submit -->|名額已滿| full{{顯示額滿}}\n  full --> pick\n').replace('  app->>user: 顯示預約確認\n', '  app->>user: 顯示預約確認\n  Note over app: 預約後寄確認信\n');
    const cn2 = handoffFull(parseDoc(branchy), { name: 'coffee', path: '~/Specfit/coffee/design.md', version: 1, lang: 'zh-CN' });
    expect(cn2).toContain('→（名額已滿）→');
    expect(cn2).toContain('（預約後寄確認信）');
    expect(cn2).toContain('（beginner | advanced，选填）');
  });
});

describe('through the store', () => {
  /** A DesignStore on the temp copy, with c1 on m4 and a handoff written at that version. */
  function handedOff() {
    const store = new DesignStore(dir);
    store.addComment(['sequence:booking#m4'], '滿了要回 409');
    writeExports(store, ['handoff']);
    return store;
  }
  const applyRound = (store: DesignStore, ids: string[], edit: (s: string) => string) => {
    let s = edit(md());
    for (const id of ids) s = s.replace(new RegExp(`(@sf-comment id=${id} [^>]*status=)open`), '$1applied');
    return store.writeMd(s, `apply ${ids.join(',')}`);
  };

  test('#5 the handoff mark survives an undo and a new edit: lastHandoff stays, and the delta counts from it', () => {
    const store = new DesignStore(dir);
    store.addComment(['erd:core#classes'], 'a');
    writeExports(store, ['handoff']);
    const v2 = store.lastHandoff()!;
    store.addComment(['erd:core#classes'], 'b');
    writeExports(store, ['handoff']);
    const v3 = store.lastHandoff()!;
    expect(v3).toBe(v2 + 1);
    store.undo();
    store.addComment(['erd:core#bookings'], 'c');
    expect(store.history().map(h => h.v)).not.toContain(v3);
    expect(store.lastHandoff()).toBe(v3);
    const d = exportText(store, 'handoff', { delta: true });
    expect(d.delta).toBe(true);
    expect(d.text).toStartWith(`# 派工（增量）：咖啡手沖課程預約 v${v3} → v${v3 + 1}`);
    // A new store reads the same mark from history.json.
    expect(new DesignStore(dir).lastHandoff()).toBe(v3);
  });

  test('writing handoff.md records the handoff version; the next delta is based on it', () => {
    const store = new DesignStore(dir);
    expect(store.lastHandoff()).toBe(null);
    expect(exportText(store, 'handoff', { delta: true }).delta).toBe(false);
    const v = store.read().version;
    const paths = writeExports(store, ['handoff']);
    expect(paths).toEqual([join(dir, 'export', 'handoff.md')]);
    expect(store.lastHandoff()).toBe(v);
    store.writeMd(md().replace('付款、候補名單與取消預約不在這一版。', '付款與候補名單不在這一版。'), 'manual edit');
    const d = exportText(store, 'handoff', { delta: true });
    expect(d.delta).toBe(true);
    expect(d.text).toStartWith(`# 派工（增量）：咖啡手沖課程預約 v${v} → v${v + 1}`);
    writeExports(store, ['handoff']);
    expect(store.lastHandoff()).toBe(v + 1);
    expect(exportText(store, 'handoff', { delta: true }).text).toContain(`自 v${v + 1} 以來沒有改動`);
    // Nothing changed, but the views still disagree: the known limits come along.
    expect(section(exportText(store, 'handoff', { delta: true }).text, '已知限制與未解決的評論')).toContain('API 檢視裡沒有 GET /classes/{id}/seats');
    expect(exportText(store, 'handoff', { delta: true, lang: 'en' }).text).toContain(`No changes since v${v + 1}`);
  });

  test('handoff delta after one applied round', () => {
    const store = handedOff();
    const base = store.lastHandoff()!;
    const v = applyRound(store, ['c1'], with409);
    const x = exportText(store, 'handoff', { delta: true });
    expect(x.file).toBe('handoff-delta.md');
    const d = x.text;
    expect(d).toStartWith(`# 派工（增量）：咖啡手沖課程預約 v${base} → v${v}`);
    const what = section(d, '改了什麼（依評論分組）');
    expect([...what.matchAll(/^### (.*)$/gm)].map(m => m[1])).toEqual(['評論 c1：滿了要回 409']);
    expect(what).toContain('- 新增：POST /bookings → 409（`openapi:api#postBookings@409`）（連帶）');
    expect(what).toContain('- 新增：alt 還有名額 / 名額已滿（`sequence:booking#alt1`）');
    for (const t of ['openapi:api#postBookings@409', 'sequence:booking#alt1', 'sequence:booking#m9']) expect(count(what, `\`${t}\``)).toBe(1);
    expect(count(what, '\n- ')).toBe(3);
    // Only the criteria whose targets changed.
    const crit = section(d, '受影響的驗收條件');
    expect(crit).toContain('- [ ] `POST /bookings` 在「名額已滿」時回 409');
    expect(crit).toContain('Sequence 分支有實作：alt「名額已滿」');
    expect(crit).not.toContain('資料表');
    expect(crit).not.toContain('`GET /classes`');
    expect(crit).not.toContain('使用者流程');
    // Only the blocks that changed.
    const blocks = section(d, '改動後的區塊原文（只列有變的）');
    expect(blocks).toContain('```yaml\nopenapi: 3.1.0');
    expect(blocks).toContain('```mermaid\nsequenceDiagram');
    expect(blocks).not.toContain('```dbml');
    expect(blocks).not.toContain('flowchart');
    expect(d).toContain('> ⚠ 設計未完全確定：還有 1 處視圖之間不一致');
    expect(d.replaceAll(dir, '')).not.toMatch(/specfit|claude|codex/i);
  });

  test('a change touched by two rounds is listed once, under the last comment that changed it', () => {
    const store = handedOff();
    applyRound(store, ['c1'], with409);
    store.addComment(['openapi:api#postBookings@409'], '409 的描述改成「這個時段已額滿」');
    applyRound(store, ['c2'], s => s.replace('description: 名額已滿', 'description: 這個時段已額滿'));
    store.writeMd(md().replace('付款、候補名單與取消預約不在這一版。', '付款與候補名單不在這一版。'), 'manual edit');
    const d = exportText(store, 'handoff', { delta: true }).text;
    const what = section(d, '改了什麼（依評論分組）');
    expect([...what.matchAll(/^### (.*)$/gm)].map(m => m[1])).toEqual(['評論 c1：滿了要回 409', '評論 c2：409 的描述改成「這個時段已額滿」', '沒有對應評論的改動']);
    expect(count(what, '`openapi:api#postBookings@409`')).toBe(1);
    expect(what.split('### ')[2]).toContain('`openapi:api#postBookings@409`');
    expect(what.split('### ')[3]).toContain('`prose:doc#p-out`');
    expect(section(d, '受影響的驗收條件')).toContain('`POST /bookings` 在「這個時段已額滿」時回 409');
    expect(section(d, '改動後的區塊原文（只列有變的）')).toContain('> 付款與候補名單不在這一版。');
  });

  test('a removed element becomes a "remove" criterion; a change outside any element is still listed', () => {
    const store = handedOff();
    store.writeMd(md().replace('\nRef: bookings.class_id > classes.id\n', '\n').replace('window-seconds: 300', 'window-seconds: 120'), 'manual edit');
    const d = exportText(store, 'handoff', { delta: true }).text;
    expect(section(d, '受影響的驗收條件')).toContain('- [ ] 移除 bookings.class_id → classes.id（`erd:core#rel:bookings.class_id>classes.id`）');
    expect(section(d, '改了什麼（依評論分組）')).toContain('- 修改：請求簽章 `ClientSignature`（API `api`）');
    expect(section(d, '受影響的驗收條件')).toContain('`POST /bookings` 的請求依 x-signature');
  });

  test('changes.md summarises the last round, grouped by comment', () => {
    const store = new DesignStore(dir);
    expect(exportText(store, 'changes').text).toContain('還沒有任何一輪改過設計。目前是 v1。');
    store.addComment(['sequence:booking#m4'], '滿了要回 409');
    const v = applyRound(store, ['c1'], with409);
    const c = exportText(store, 'changes').text;
    expect(c).toStartWith(`# 改動摘要：v${v - 1} → v${v}\n\n套用評論 c1 的一輪。`);
    expect(c).toContain('## 評論 c1：滿了要回 409\n對象：App → Booking API: POST /bookings（`sequence:booking#m4`）');
    expect(c).toContain('- 新增：alt 還有名額 / 名額已滿（`sequence:booking#alt1`）');
    expect(c).toContain('（連帶）');
  });

  test('export and handoff never read design/<name>/.chat/', () => {
    const SENTINEL = 'SENTINEL-7f3a-chat-only';
    const store = handedOff();
    mkdirSync(join(dir, '.chat'), { recursive: true });
    writeFileSync(join(dir, '.chat', 'k1.jsonl'), JSON.stringify({ role: 'captain', text: `${SENTINEL} 把 409 加上` }) + '\n');
    writeFileSync(join(dir, '.chat', 'current'), 'k1');
    // A chat round's note carries the start of the message: it must not leak either.
    store.writeMd(with409(md()), `chat: ${SENTINEL} 把 409 加上`);
    const texts = EXPORT_KINDS.flatMap(k => [exportText(store, k), exportText(store, k, { delta: true, comments: true })].map(x => x.text));
    const paths = writeExports(store, EXPORT_KINDS, { delta: true, comments: true });
    expect(paths.length).toBe(7);
    for (const t of [...texts, ...paths.map(p => readFileSync(p, 'utf8'))]) expect(t).not.toContain(SENTINEL);
    expect(exportText(store, 'changes').text).toContain('和 agent 對話的一輪。');
  });

  test('the same design gives byte-identical exports', () => {
    const store = handedOff();
    applyRound(store, ['c1'], with409);
    store.addComment(['erd:core#bookings'], '要記錄狀態');
    const read = () => Object.fromEntries(readdirSync(join(dir, 'export')).map(f => [f, readFileSync(join(dir, 'export', f), 'utf8')]));
    const opts = { comments: true };
    writeExports(store, EXPORT_KINDS, opts);
    const first = read();
    writeExports(store, EXPORT_KINDS, opts);
    expect(read()).toEqual(first);
    expect(Object.keys(first).sort()).toEqual(['changes.md', 'design-with-comments.md', 'design.md', 'handoff.md', 'openapi.yaml', 'schema.dbml']);
    // A second copy of the design, built the same way, gives the same bytes.
    const other = mkdtempSync(join(tmpdir(), 'specfit-export-'));
    try {
      const odir = join(other, 'design', 'coffee');
      mkdirSync(odir, { recursive: true });
      cpSync(join(dir, 'design.md'), join(odir, 'design.md'));
      writeExports(new DesignStore(odir), ['design', 'openapi', 'dbml', 'handoff'], opts);
      for (const f of ['design.md', 'design-with-comments.md', 'openapi.yaml', 'schema.dbml']) expect(readFileSync(join(odir, 'export', f), 'utf8')).toBe(first[f]!);
      // Only the version number differs between the two histories, and where each design is.
      expect(readFileSync(join(odir, 'export', 'handoff.md'), 'utf8').replaceAll(odir, dir).replace(/v\d+/g, 'vN')).toBe(first['handoff.md']!.replace(/v\d+/g, 'vN'));
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
    // Delta exports too.
    expect(exportText(store, 'handoff', { delta: true }).text).toBe(exportText(store, 'handoff', { delta: true }).text);
  });

  test('the handoff names the design by its real path: absolute, or from ~ under the home folder', () => {
    const home = join(root, 'me', 'Specfit');
    mkdirSync(join(home, 'coffee'), { recursive: true });
    writeFileSync(join(home, 'coffee', 'design.md'), fixture);
    const store = new DesignStore(join(home, 'coffee'));
    const texts = () => {
      store.markHandoff(store.read().version);
      return [exportText(store, 'handoff').text, exportText(store, 'handoff', { delta: true }).text];
    };
    for (const t of texts()) {
      expect(t).toContain(`\`${join(home, 'coffee', 'design.md')}\``);
      expect(t).not.toContain('design/coffee/');
    }
    const real = process.env.HOME;
    process.env.HOME = join(root, 'me');
    try {
      for (const t of texts()) {
        expect(t).toContain('`~/Specfit/coffee/design.md`');
        expect(t).not.toContain('design/coffee/');
        expect(t).not.toContain(root);
      }
    } finally {
      process.env.HOME = real;
    }
  });

  test('specfit export writes the files and prints their paths', () => {
    const r = spawnSync(process.execPath, [bin, 'export', 'coffee', '--kind', 'handoff', '--kind', 'openapi'], { cwd: root, env: cliEnv(), encoding: 'utf8' });
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.stdout.trim().split('\n')).toEqual([join(dir, 'export', 'handoff.md'), join(dir, 'export', 'openapi.yaml')]);
    expect(readFileSync(join(dir, 'export', 'handoff.md'), 'utf8')).toStartWith('# 派工：咖啡手沖課程預約');
    const bad = spawnSync(process.execPath, [bin, 'export', 'coffee', '--kind', 'svg'], { cwd: root, env: cliEnv(), encoding: 'utf8' });
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('--kind');
    expect(existsSync(join(dir, 'export', 'svg'))).toBe(false);
  });
});

describe('server routes', () => {
  test('GET /api/export/:kind gives the text; POST /api/export/write writes from the page only', async () => {
    const { startServer } = await import('../src/server.ts');
    const server = startServer({ home: join(root, 'design'), name: 'coffee', port: 0 });
    try {
      const get = async (p: string) => {
        const r = await fetch(at(server.url, p));
        return { status: r.status, body: (await r.json()) as any };
      };
      const h = await get('/api/export/handoff');
      expect(h.status).toBe(200);
      expect(h.body).toMatchObject({ kind: 'handoff', file: 'handoff.md', version: 1, lastHandoff: null, delta: false });
      expect(h.body.text).toStartWith('# 派工：咖啡手沖課程預約（設計 v1）');
      expect((await get('/api/export/design?comments=1')).body.file).toBe('design-with-comments.md');
      expect((await get('/api/export/svg')).status).toBe(404);

      const write = (origin: string | null, body: unknown) =>
        fetch(at(server.url, '/api/export/write'), { method: 'POST', headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) }, body: JSON.stringify(body) });
      expect((await write(null, {})).status).toBe(403);
      expect((await write('http://evil.example', {})).status).toBe(403);
      expect(existsSync(join(dir, 'export'))).toBe(false);
      expect((await write(originOf(server.url), { kinds: ['svg'] })).status).toBe(400);
      const ok = await write(originOf(server.url), {});
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({
        paths: ['handoff.md', 'design.md', 'openapi.yaml', 'schema.dbml', 'changes.md'].map(f => join(dir, 'export', f)),
        lastHandoff: 1,
      });
      expect(readFileSync(join(dir, 'export', 'handoff.md'), 'utf8')).toBe(h.body.text);
      expect((await get('/api/export/handoff?delta=1')).body).toMatchObject({ file: 'handoff-delta.md', delta: true, lastHandoff: 1 });
    } finally {
      await server.stop();
    }
  });
});

describe('during an apply round', () => {
  test('exports written by this process are not taken for the agent writing outside its working copy', async () => {
    const { applyRound } = await import('../src/agent.ts');
    const store = new DesignStore(dir);
    store.addComment(['sequence:booking#m4'], '送出前要先確認還有名額，滿了回 409');
    process.env.FAKE_AGENT = 'happy';
    try {
      const round = applyRound(store, { agent: { command: [process.execPath, join(import.meta.dir, 'fake-agent.ts')], loginHint: 'fake login' }, lang: 'zh-TW' }, { timeoutMs: 10_000 });
      const paths = writeExports(store);
      const r = await round;
      if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
      for (const p of paths) expect(existsSync(p)).toBe(true);
      expect(store.lastHandoff()).toBe(r.version - 1);
    } finally {
      delete process.env.FAKE_AGENT;
    }
  });
});

describe('review fixes', () => {
  test('a marker the parser left inside a paragraph is stripped from the clean export and the handoff', () => {
    const inline = fixture.replace(
      '每堂課記錄標題、開課時間與名額；',
      `每堂課記錄標題、開課時間與名額；${comment('c9', 'erd:core#classes', '名額要能改')}`,
    );
    const doc = parseDoc(inline);
    expect(doc.comments).toEqual([]);
    expect(doc.nodes.some(n => !isBlock(n) && n.text.includes('@sf-comment'))).toBe(true);
    const clean = cleanDesign(doc);
    expect(clean).not.toContain('@sf-');
    expect(clean).toContain('每堂課記錄標題、開課時間與名額；每筆預約');
    expect(handoffFull(doc, { name: 'coffee', path: '~/Specfit/coffee/design.md', version: 1 })).not.toContain('@sf-');
    expect(cleanDesign(doc, { keepComments: true })).toContain('@sf-comment id=c9');
  });

  test('a symlinked export/ is refused, and nothing is written where it points', async () => {
    const outside = join(root, 'outside');
    mkdirSync(outside);
    symlinkSync('../../outside', join(dir, 'export'));
    const store = new DesignStore(dir);
    expect(() => writeExports(store)).toThrow(ExportPathError);
    expect(readdirSync(outside)).toEqual([]);
    expect(store.lastHandoff()).toBe(null);
    const { startServer } = await import('../src/server.ts');
    const server = startServer({ home: join(root, 'design'), name: 'coffee', port: 0 });
    try {
      const r = await fetch(at(server.url, '/api/export/write'), { method: 'POST', headers: { 'content-type': 'application/json', origin: originOf(server.url) }, body: '{}' });
      expect(r.status).toBe(409);
      expect(((await r.json()) as { error: string }).error).toContain(`${join(dir, 'export')} is not a folder inside the design`);
    } finally {
      await server.stop();
    }
    expect(readdirSync(outside)).toEqual([]);
  });

  test('atomicWrite does not follow a tmp path planted as a symlink', () => {
    const victim = join(root, 'victim.txt');
    writeFileSync(victim, 'untouched\n');
    const target = join(dir, 'export-note.md');
    symlinkSync(victim, `${target}.${process.pid}.tmp`);
    atomicWrite(target, 'written\n');
    expect(readFileSync(victim, 'utf8')).toBe('untouched\n');
    expect(readFileSync(target, 'utf8')).toBe('written\n');
    expect(lstatSync(target).isSymbolicLink()).toBe(false);
  });

  test('a malformed %-escape in a path is 404, not 500', async () => {
    const { startServer } = await import('../src/server.ts');
    const server = startServer({ home: join(root, 'design'), name: 'coffee', port: 0 });
    try {
      const call = (method: string, p: string, body?: unknown) =>
        fetch(at(server.url, p), { method, headers: { 'content-type': 'application/json', origin: originOf(server.url) }, body: body === undefined ? undefined : JSON.stringify(body) });
      expect((await call('GET', '/api/export/%zz')).status).toBe(404);
      expect((await call('PATCH', '/api/comments/%zz', { text: 'x' })).status).toBe(404);
      expect((await call('DELETE', '/api/comments/%zz')).status).toBe(404);
      expect((await call('POST', '/api/prose/%zz', { text: 'x' })).status).toBe(404);
    } finally {
      await server.stop();
    }
  });
});

describe('the round lock across processes', () => {
  const cliExport = async () => {
    const p = Bun.spawn([process.execPath, bin, 'export', 'coffee'], { cwd: root, env: cliEnv(), stdout: 'pipe', stderr: 'pipe' });
    const [code, out, err] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
    return { code, out, err };
  };
  const deadPid = async () => {
    const p = Bun.spawn([process.execPath, '-e', '0']);
    await p.exited;
    return p.pid;
  };

  test('a command-line export while a round runs is refused, and the round succeeds', async () => {
    const { applyRound } = await import('../src/agent.ts');
    const store = new DesignStore(dir);
    store.addComment(['sequence:booking#m4'], '送出前要先確認還有名額，滿了回 409');
    process.env.FAKE_AGENT = 'comment-meanwhile';
    process.env.FAKE_WAIT = '2500';
    try {
      const round = applyRound(store, { agent: { command: [process.execPath, join(import.meta.dir, 'fake-agent.ts')], loginHint: 'fake login' }, lang: 'zh-TW' }, { timeoutMs: 15_000 });
      const t0 = Date.now();
      while (!existsSync(join(dir, ROUND_LOCK)) && Date.now() - t0 < 2000) await Bun.sleep(10);
      expect(existsSync(join(dir, ROUND_LOCK))).toBe(true);
      const x = await cliExport();
      expect(x.code).not.toBe(0);
      expect(x.err).toContain('a round is running; export when it ends');
      expect(existsSync(join(dir, 'export'))).toBe(false);
      const r = await round;
      if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
      expect(existsSync(join(dir, ROUND_LOCK))).toBe(false);
    } finally {
      delete process.env.FAKE_AGENT;
      delete process.env.FAKE_WAIT;
    }
  }, 20_000);

  test('a lock held by a live process keeps a round from starting: busy, design.md unchanged', async () => {
    const { applyRound } = await import('../src/agent.ts');
    const store = new DesignStore(dir);
    store.addComment(['sequence:booking#m4'], '改一下');
    const before = md();
    const holder = Bun.spawn(['sleep', '30']);
    try {
      writeFileSync(join(dir, ROUND_LOCK), JSON.stringify({ pid: holder.pid, at: new Date().toISOString() }));
      process.env.FAKE_AGENT = 'happy';
      const r = await applyRound(store, { agent: { command: [process.execPath, join(import.meta.dir, 'fake-agent.ts')], loginHint: 'fake login' }, lang: 'zh-TW' }, { timeoutMs: 10_000 });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.reason).toBe('busy');
      expect(md()).toBe(before);
      expect(existsSync(join(dir, ROUND_LOCK))).toBe(true);
    } finally {
      delete process.env.FAKE_AGENT;
      holder.kill();
    }
  });

  test('a lock left by a dead process is stale: the export takes it over and proceeds', async () => {
    writeFileSync(join(dir, ROUND_LOCK), JSON.stringify({ pid: await deadPid(), at: '2026-12-16T10:00:00Z' }));
    const x = await cliExport();
    expect(x.err).toBe('');
    expect(x.code).toBe(0);
    expect(existsSync(join(dir, 'export', 'handoff.md'))).toBe(true);
    expect(existsSync(join(dir, ROUND_LOCK))).toBe(false);
  });
});

describe('the round lock itself', () => {
  const lockPath = () => join(dir, ROUND_LOCK);
  const lockModule = join(import.meta.dir, '../src/round-lock.ts');
  const agentModule = join(import.meta.dir, '../src/agent.ts');

  test('a taken lock holds {pid, at} at once and leaves no temp file behind', () => {
    const l = takeRoundLock(dir);
    expect(l.ok).toBe(true);
    expect(JSON.parse(readFileSync(lockPath(), 'utf8'))).toMatchObject({ pid: process.pid });
    expect(readdirSync(dir).filter(f => f.startsWith(ROUND_LOCK))).toEqual([ROUND_LOCK]);
    if (l.ok) l.release();
    expect(existsSync(lockPath())).toBe(false);
  });

  test('many processes racing over one stale lock: exactly one wins, and the lock is never seen empty', async () => {
    for (const stale of ['', JSON.stringify({ pid: 999_999, at: '2026-12-16T10:00:00Z' })]) {
      writeFileSync(lockPath(), stale);
      // An empty lock is stale only once it is old.
      utimesSync(lockPath(), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
      const code = `const m = await import(${JSON.stringify(lockModule)}); await Bun.sleep(Number(process.argv[1]) - Date.now()); const l = m.takeRoundLock(${JSON.stringify(dir)}); console.log(l.ok ? 'won' : 'busy'); for await (const _ of Bun.stdin.stream()) {} if (l.ok) l.release();`;
      // Each racer holds what it got until every racer has tried (stdin closes), so a slow starter cannot win after a release.
      const at = Date.now() + 700;
      const kids = Array.from({ length: 8 }, () => Bun.spawn([process.execPath, '-e', code, String(at)], { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' }));
      // Once the planted lock has been replaced, no lock a racer takes is ever empty.
      let empty = 0;
      let replaced = false;
      const watch = (async () => {
        while (Date.now() < at + 600) {
          try {
            const t = readFileSync(lockPath(), 'utf8');
            if (t !== stale) replaced = true;
            if (replaced && t === '') empty++;
          } catch {
            // between holders
          }
          await Bun.sleep(1);
        }
      })();
      const outs = await Promise.all(
        kids.map(async k => {
          const r = k.stdout.getReader();
          const line = new TextDecoder().decode((await r.read()).value);
          r.releaseLock();
          return line;
        }),
      );
      for (const k of kids) k.stdin.end();
      await Promise.all(kids.map(k => k.exited));
      await watch;
      expect(outs.map(o => o.trim()).filter(o => o === 'won')).toHaveLength(1);
      expect(outs.map(o => o.trim()).filter(o => o === 'busy')).toHaveLength(7);
      expect(empty).toBe(0);
      expect(existsSync(lockPath())).toBe(false);
      expect(readdirSync(dir).filter(f => f.startsWith(ROUND_LOCK))).toEqual([]);
    }
  }, 20_000);

  test('#10 three takers over one stale lock, interleaved: one wins, and a late taker never replaces or removes the winner', () => {
    const stale = JSON.stringify({ pid: 999_999, at: '2026-12-16T10:00:00Z' });
    // A judges the lock stale, then B takes it over and C finds B; only then does A go on.
    writeFileSync(lockPath(), stale);
    let b: ReturnType<typeof takeRoundLock> | undefined;
    let c: ReturnType<typeof takeRoundLock> | undefined;
    const a = takeRoundLock(dir, {
      hooks: {
        afterRead: () => {
          b = takeRoundLock(dir);
          c = takeRoundLock(dir);
        },
      },
    });
    expect([a.ok, b?.ok, c?.ok]).toEqual([false, true, false]);
    const bText = readFileSync(lockPath(), 'utf8');
    expect(JSON.parse(bText)).toMatchObject({ pid: process.pid });
    // A late release by someone who does not hold it leaves B's lock alone.
    if (b?.ok) b.release();
    expect(existsSync(lockPath())).toBe(false);

    // A holds the breaker: B and C, judging the same stale lock, wait for it and come back busy; A wins.
    writeFileSync(lockPath(), stale);
    const others: boolean[] = [];
    const a2 = takeRoundLock(dir, {
      hooks: {
        underBreaker: () => {
          for (let i = 0; i < 2; i++) others.push(takeRoundLock(dir, { breakerWaitMs: 50 }).ok);
          expect(readFileSync(lockPath(), 'utf8')).toBe(stale);
        },
      },
    });
    expect(a2.ok).toBe(true);
    expect(others).toEqual([false, false]);
    expect(JSON.parse(readFileSync(lockPath(), 'utf8'))).toMatchObject({ pid: process.pid });

    // B, with the breaker held, finds the stale lock gone (released meanwhile): it does not replace anything, and takes it fresh.
    if (a2.ok) a2.release();
    writeFileSync(lockPath(), stale);
    const b2 = takeRoundLock(dir, { hooks: { underBreaker: () => rmSync(lockPath()) } });
    expect(b2.ok).toBe(true);
    if (b2.ok) b2.release();
    expect(readdirSync(dir).filter(f => f.startsWith(ROUND_LOCK))).toEqual([]);
  });

  test('#10 a breaker left by a dead process is cleared', async () => {
    writeFileSync(lockPath(), JSON.stringify({ pid: 999_999, at: '2026-12-16T10:00:00Z' }));
    const gone = Bun.spawn(['true']);
    await gone.exited;
    writeFileSync(`${lockPath()}.break`, JSON.stringify({ pid: gone.pid, at: '2026-12-16T10:00:00Z' }));
    const l = takeRoundLock(dir);
    expect(l.ok).toBe(true);
    if (l.ok) l.release();
    expect(readdirSync(dir).filter(f => f.startsWith(ROUND_LOCK))).toEqual([]);
  });

  test('a live pid that started after the lock was taken is a reused pid: the lock is stale', () => {
    writeFileSync(lockPath(), JSON.stringify({ pid: process.pid, at: '2000-01-01T00:00:00Z' }));
    const l = takeRoundLock(dir);
    expect(l.ok).toBe(true);
    if (l.ok) l.release();
  });

  test('a live holder is busy, and the refusal names the file and how to clear it', () => {
    writeFileSync(lockPath(), JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    const l = takeRoundLock(dir);
    expect(l.ok).toBe(false);
    if (!l.ok) expect(l.message).toBe(`(${dir}/.round.lock, pid ${process.pid}). If no Specfit is running, delete that file.`);
    const r = spawnSync(process.execPath, [bin, 'export', 'coffee'], { cwd: root, env: cliEnv(), encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain(`a round is running; export when it ends (~/design/coffee/.round.lock, pid ${process.pid}). If no Specfit is running, delete that file.`);
  });

  test('a process ended by a signal releases the lock it holds, and only that one', async () => {
    for (const [sig, replaced] of [['SIGTERM', false], ['SIGINT', false], ['SIGHUP', false], ['SIGTERM', true]] as const) {
      const code = `const { installCleanup } = await import(${JSON.stringify(agentModule)}); const m = await import(${JSON.stringify(lockModule)}); installCleanup(); const l = m.takeRoundLock(${JSON.stringify(dir)}); if (!l.ok) process.exit(3); ${
        replaced ? `require('node:fs').writeFileSync(${JSON.stringify(lockPath())}, JSON.stringify({ pid: 1, at: 'x' }));` : ''
      } console.log('held'); setInterval(() => {}, 1000);`;
      const kid = Bun.spawn([process.execPath, '-e', code], { stdout: 'pipe', stderr: 'inherit' });
      const reader = kid.stdout.getReader();
      const first = new TextDecoder().decode((await reader.read()).value);
      expect(first.trim()).toBe('held');
      kid.kill(sig);
      await kid.exited;
      if (replaced) {
        // Someone else's lock now: left alone.
        expect(JSON.parse(readFileSync(lockPath(), 'utf8')).pid).toBe(1);
        rmSync(lockPath());
      } else {
        expect(existsSync(lockPath())).toBe(false);
      }
    }
  }, 20_000);
});
