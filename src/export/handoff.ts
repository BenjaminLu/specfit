// handoff.md: one self-contained prompt that any coding agent, or a person, can
// implement the design from, with nothing else to read. It holds the sections of
// spec §5.8 in order: what to build and why (and what is out of scope), the design
// itself (clean prose, every block's text, and the API spelled out with real
// examples and the signing scheme), acceptance criteria derived from the model, the
// known limits and unresolved comments, and where the design is; then, as an appendix,
// the decisions made in Discuss with the options that were weighed.
//
// Everything is derived from the model, so the same design gives the same bytes.
// Nothing here names a tool, and nothing reads the chat (`.chat/`).
//
// Delta mode describes only what changed since an earlier version (the last
// handoff): each change once, under the comment that caused it, the criteria those
// changes touch, and the blocks that changed.

import { dropEnd, isNewline } from '../text.ts';
import { createHash, createHmac } from 'node:crypto';
import { dirname } from 'node:path';
import type { Lang } from '../agent.ts';
import type { DecisionRecord } from '../discuss/log.ts';
import { checkDoc, type Issue } from '../check.ts';
import { diffDocs } from '../diff.ts';
import { targetOf } from '../ids.ts';
import { isBlock, type ApiBlock, type ApiHeader, type ApiOp, type ApiParam, type ApiSignature, type Block, type Comment, type DesignDoc, type DocNode, type FlowBlock, type JsonSchema, type Prose, type SeqItem } from '../model.ts';
import { exampleRequest, paramExample, signatureHeaderValue, stringToSignWith } from '../request.ts';
import { sampleJson, typeText } from '../sample.ts';
import { cleanBlock, stripMarkers } from './clean.ts';
import { changeLine, changeWord, commentHeading, labelOf, oneLine, type Change, type Round } from './changes.ts';
import { words, type Words } from './i18n.ts';

export interface Criterion {
  text: string;
  /** The elements the criterion checks; a delta keeps the criteria whose targets changed. */
  targets: string[];
  group: 'api' | 'data' | 'sequence' | 'flow';
}

export interface HandoffCtx {
  /** The design's name, for a design with no title. */
  name: string;
  /** Its design.md, as tildePath writes it. */
  path: string;
  version: number;
  lang?: Lang;
  /** The confirmed decisions, for the appendix of the full handoff. */
  decisions?: DecisionRecord[];
}

export interface DeltaCtx extends HandoffCtx {
  /** The version `base` is: the last handoff. */
  baseVersion: number;
  /** The rounds from the base to now (roundsBetween), to group the changes by comment. */
  rounds?: Round[];
}

const code = (s: string) => `\`${s}\``;
const opKey = (o: ApiOp) => `${o.method.toUpperCase()} ${o.path}`;
const scalar = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));
const okBlocks = (doc: DesignDoc) => doc.nodes.filter(isBlock).filter(b => !b.error);
const apisOf = (doc: DesignDoc) => okBlocks(doc).filter((b): b is ApiBlock => b.kind === 'openapi');
const signedBy = (api: ApiBlock, op: ApiOp) => (api.signature && op.signed !== false ? api.signature : undefined);
/** The target the page gives an API block's signing scheme. */
export const signatureTarget = (api: ApiBlock, sig: ApiSignature) => targetOf('openapi', api.id, `security:${sig.scheme}`);

function walkSeq(items: SeqItem[], fn: (it: SeqItem) => void): void {
  for (const it of items) {
    fn(it);
    if (it.type === 'alt') for (const b of it.branches) walkSeq(b.items, fn);
  }
}

/** A fence that no backtick run inside `text` can close. */
function fenced(lang: string, text: string): string {
  const run = Math.max(0, ...[...text.matchAll(/`+/g)].map(m => m[0].length));
  const f = '`'.repeat(Math.max(3, run + 1));
  return `${f}${lang}\n${dropEnd(text, isNewline)}\n${f}`;
}

// ---------------------------------------------------------------- criteria

function paramSummary(op: ApiOp, w: Words): string {
  return (['path', 'query', 'header'] as const)
    .map(where => [where, op.params.filter(p => p.in === where)] as const)
    .filter(([, ps]) => ps.length)
    .map(([where, ps]) => `${where} ${ps.map(p => code(p.name)).join(w.T(', ', '、'))}`)
    .join(w.T('; ', '；'));
}

function flowPaths(b: FlowBlock): { nodes: string[]; edges: string[]; back?: string }[] {
  const out = (id: string) => b.edges.filter(e => e.from === id);
  const start = b.nodes.find(n => n.shape === 'start') ?? b.nodes.find(n => !b.edges.some(e => e.to === n.id)) ?? b.nodes[0];
  if (!start) return [];
  const covered = new Set<string>();
  const onPath = new Set<string>();
  // Follows the first way on (a solid edge before a dashed one) until the path ends or meets itself.
  const walk = (from: string, first?: (typeof b.edges)[number]) => {
    const nodes = [from];
    const edges: string[] = [];
    const seen = new Set([from]);
    let back: string | undefined;
    let next = first;
    for (let cur = from; ; ) {
      const options = out(cur);
      const e = next ?? options.find(x => !x.dashed && !seen.has(x.to)) ?? options.find(x => !seen.has(x.to));
      next = undefined;
      if (!e) break;
      edges.push(e.id);
      covered.add(e.id);
      if (seen.has(e.to) || (first && onPath.has(e.to))) {
        back = e.to;
        break;
      }
      nodes.push(e.to);
      seen.add(e.to);
      cur = e.to;
    }
    nodes.forEach(n => onPath.add(n));
    return { nodes, edges, ...(back ? { back } : {}) };
  };
  const paths = [walk(start.id)];
  for (let more = true; more; ) {
    more = false;
    for (const e of b.edges) {
      if (covered.has(e.id)) continue;
      paths.push(walk(e.from, e));
      more = true;
      break;
    }
  }
  return paths;
}

export function criteria(doc: DesignDoc, lang: Lang = 'zh-TW'): Criterion[] {
  const w = words(lang);
  const { T, Tf } = w;
  const C: Criterion[] = [];
  const list = (xs: string[]) => xs.join(T(', ', '、'));

  for (const api of apisOf(doc)) {
    for (const op of api.ops) {
      const t = targetOf('openapi', api.id, op.id);
      const params = paramSummary(op, w);
      for (const r of op.responses) {
        const rt = `${t}@${r.code}`;
        const headers = r.headers?.length ? Tf('; the response sets the header {h}', '；回應帶 {h} header', { h: list(r.headers.map(h => code(h.name))) }) : '';
        if (r.code < 300) {
          let text = Tf('{op} ({id}) exists and returns {code}{desc}; the request and the response match the schema', '{op}（{id}）存在，成功回 {code}{desc}，request / response 合乎 schema', {
            op: code(opKey(op)),
            id: op.id,
            code: r.code,
            desc: r.desc ? Tf(' ({d})', '（{d}）', { d: r.desc }) : '',
          });
          if (params) text += Tf('; it takes {p}', '；接受 {p}', { p: params });
          C.push({ text: text + headers, targets: [t, rt], group: 'api' });
        } else {
          const text = r.desc
            ? Tf('{op} returns {code} when: {desc}', '{op} 在「{desc}」時回 {code}', { op: code(opKey(op)), code: r.code, desc: r.desc })
            : Tf('{op} can return {code}', '{op} 會回 {code}', { op: code(opKey(op)), code: r.code });
          C.push({ text: text + (r.schema ? T(', with a body that matches the schema', '，body 合乎 schema') : '') + headers, targets: [rt], group: 'api' });
        }
      }
      const sig = signedBy(api, op);
      if (sig) {
        const codes = sig.errors.map(e => code(e.code));
        C.push({
          text: codes.length
            ? Tf('{op} requests are signed per x-signature ({s}), and an invalid signature returns 401 with one of the codes {codes}', '{op} 的請求依 x-signature（{s}）簽章；簽章無效時回 401，錯誤碼是 {codes} 之一', {
                op: code(opKey(op)),
                s: sig.scheme,
                codes: list(codes),
              })
            : Tf('{op} requests are signed per x-signature ({s}), and an invalid signature returns 401', '{op} 的請求依 x-signature（{s}）簽章；簽章無效時回 401', { op: code(opKey(op)), s: sig.scheme }),
          targets: [t, signatureTarget(api, sig)],
          group: 'api',
        });
      }
    }
  }

  for (const b of okBlocks(doc)) {
    if (b.kind !== 'erd') continue;
    for (const tb of b.tables) {
      const fields = tb.fields.map(f => `${code(f.name)} ${f.type}${f.pk ? ' pk' : ''}`);
      C.push({
        text: Tf('Table {t} has a migration: {f}', '資料表 {t} 有 migration：{f}', { t: code(tb.id), f: list(fields) }),
        targets: [targetOf('erd', b.id, tb.id), ...tb.fields.map(f => targetOf('erd', b.id, `${tb.id}.${f.name}`))],
        group: 'data',
      });
      for (const f of tb.fields.filter(x => x.enumValues)) {
        C.push({
          text:
            Tf('{f} is an enum in the migration: {v}', '{f} 在 migration 裡是 enum：{v}', { f: code(`${tb.id}.${f.name}`), v: f.enumValues!.join(' / ') }) +
            (f.default !== undefined ? Tf(', default {d}', '，預設 {d}', { d: f.default }) : ''),
          targets: [targetOf('erd', b.id, `${tb.id}.${f.name}`)],
          group: 'data',
        });
      }
    }
    for (const r of b.rels) {
      C.push({
        text: Tf('Relation {a} → {b} is a foreign key in a migration', '關聯 {a} → {b} 在 migration 裡是外鍵', { a: code(r.from), b: code(r.to) }),
        targets: [targetOf('erd', b.id, r.id)],
        group: 'data',
      });
    }
  }

  for (const b of okBlocks(doc)) {
    if (b.kind !== 'redis') continue;
    for (const k of b.keys) {
      const uses = (es: { by: string; cmd: string; field: string }[]) => list(es.map(e => `${code(e.by)} ${code(e.cmd)}${e.field ? ` → ${code(e.field)}` : ''}`));
      let text = Tf('Redis key {k} is a {t} with TTL {ttl}', 'Redis key {k} 是 {t}，TTL {ttl}', { k: code(k.key), t: k.type, ttl: k.ttl ? code(k.ttl) : T('none', '無') });
      if (k.writes.length) text += Tf('; written by {w}', '；由 {w} 寫入', { w: uses(k.writes) });
      if (k.reads.length) text += Tf('; read by {r}', '；由 {r} 讀取', { r: uses(k.reads) });
      if (k.invalidate) text += Tf('; invalidated: {i}', '；失效：{i}', { i: code(k.invalidate) });
      C.push({ text, targets: [targetOf('redis', b.id, k.key), ...k.fields.map(f => targetOf('redis', b.id, `${k.key}.${f.name}`))], group: 'data' });
    }
  }

  for (const b of okBlocks(doc)) {
    if (b.kind !== 'sequence') continue;
    const name = new Map(b.actors.map(a => [a.id, a.label]));
    const msgs = (items: SeqItem[]) => {
      const out: Extract<SeqItem, { type: 'msg' }>[] = [];
      walkSeq(items, it => it.type === 'msg' && out.push(it));
      return out;
    };
    walkSeq(b.items, it => {
      if (it.type === 'alt') {
        for (const br of it.branches) {
          const steps = msgs(br.items);
          C.push({
            text: Tf('Sequence branch implemented: alt "{c}": {s}', 'Sequence 分支有實作：alt「{c}」：{s}', { c: br.cond, s: steps.map(m => m.label).join(T('; ', '；')) || T('(no steps)', '（沒有步驟）') }),
            targets: [targetOf('sequence', b.id, it.id), ...steps.map(m => targetOf('sequence', b.id, m.id))],
            group: 'sequence',
          });
        }
      } else if (!it.ret) {
        C.push({
          text:
            Tf('Sequence step implemented: {a} → {b}: {l}', 'Sequence 步驟有對應實作：{a} → {b}：{l}', { a: name.get(it.from) ?? it.from, b: name.get(it.to) ?? it.to, l: it.label }) +
            (it.note ? Tf(' ({n})', '（{n}）', { n: it.note }) : ''),
          targets: [targetOf('sequence', b.id, it.id)],
          group: 'sequence',
        });
      }
    });
  }

  for (const b of okBlocks(doc)) {
    if (b.kind !== 'flow') continue;
    const label = new Map(b.nodes.map(n => [n.id, n.label]));
    const edge = new Map(b.edges.map(e => [e.id, e]));
    flowPaths(b).forEach((p, i) => {
      let s = label.get(p.nodes[0]!) ?? p.nodes[0]!;
      p.edges.forEach((eid, k) => {
        const e = edge.get(eid)!;
        const to = label.get(e.to) ?? e.to;
        const arrow = e.label ? Tf(' →({l})→ ', ' →（{l}）→ ', { l: e.label }) : ' → ';
        s += k === p.edges.length - 1 && p.back ? `${arrow}${Tf('back to {n}', '回到 {n}', { n: to })}` : `${arrow}${to}`;
      });
      C.push({
        text: i === 0 ? Tf('User flow {id} walks through: {p}', '使用者流程 {id} 走得通：{p}', { id: code(b.id), p: s }) : Tf('Flow branch walks through: {p}', '分支走得通：{p}', { p: s }),
        targets: [...p.nodes.map(n => targetOf('flow', b.id, n)), ...p.edges.map(e => targetOf('flow', b.id, e))],
        group: 'flow',
      });
    });
  }
  return C;
}

function criteriaLines(list: Criterion[], w: Words): string[] {
  const heads: Record<Criterion['group'], string> = {
    api: 'API',
    data: w.T('Data and migrations', '資料表與 migration'),
    sequence: 'Sequence',
    flow: w.T('User flows', '使用者流程'),
  };
  const L: string[] = [];
  for (const g of ['api', 'data', 'sequence', 'flow'] as const) {
    const xs = list.filter(c => c.group === g);
    if (xs.length) L.push(`### ${heads[g]}`, '', ...xs.map(c => `- [ ] ${c.text}`), '');
  }
  return L;
}

// ---------------------------------------------------------------- prose

const OUT_OF_SCOPE = /範圍外|范围外|不在範圍|不在范围|out of scope|non-goals?/i;

/** The opening prose (what and why), the out-of-scope section, and the nodes they used up. */
function proseSections(doc: DesignDoc): { why: DocNode[]; out: DocNode[]; used: Set<DocNode> } {
  const nodes = doc.nodes;
  const used = new Set<DocNode>();
  const take = (from: number, keep: (n: DocNode) => boolean) => {
    const got: DocNode[] = [];
    for (let i = from; i < nodes.length && keep(nodes[i]!); i++) {
      got.push(nodes[i]!);
      used.add(nodes[i]!);
    }
    return got;
  };
  const isP = (n: DocNode) => !isBlock(n) && n.type === 'p';
  const outAt = nodes.findIndex(n => !isBlock(n) && n.type === 'h' && OUT_OF_SCOPE.test(n.text));
  let out: DocNode[] = [];
  if (outAt >= 0) {
    const depth = (nodes[outAt] as Prose).depth ?? 2;
    used.add(nodes[outAt]!);
    out = take(outAt + 1, n => isP(n) || (!isBlock(n) && n.type === 'h' && (n.depth ?? 2) > depth));
  }
  let why: DocNode[] = [];
  const first = nodes[0];
  if (first && isP(first)) why = take(0, n => isP(n) && !used.has(n));
  else if (first && !isBlock(first) && first.type === 'h' && !used.has(first)) {
    used.add(first);
    why = take(1, n => isP(n) && !used.has(n));
  }
  return { why, out, used };
}

function proseText(nodes: DocNode[], shift: number): string {
  return nodes
    .map(n => (isBlock(n) ? '' : n.type === 'h' ? `${'#'.repeat(Math.min(6, Math.max(1, (n.depth ?? 2) + shift)))} ${stripMarkers(n.text)}` : stripMarkers(n.text)))
    .filter(Boolean)
    .join('\n\n');
}

function blockCaption(b: Block, w: Words): string {
  switch (b.kind) {
    case 'flow':
      return w.Tf('User flow {id} (Mermaid flowchart):', '使用者流程 {id}（Mermaid flowchart）：', { id: code(b.id) });
    case 'sequence':
      return w.Tf('Sequence {id} (Mermaid sequenceDiagram):', 'Sequence {id}（Mermaid sequenceDiagram）：', { id: code(b.id) });
    case 'erd':
      return w.Tf('Data model {id} (DBML):', '資料模型 {id}（DBML）：', { id: code(b.id) });
    case 'openapi':
      return w.Tf('API {id} (OpenAPI 3.1, YAML):', 'API {id}（OpenAPI 3.1，YAML）：', { id: code(b.id) });
    case 'redis':
      return w.Tf('Redis {id} (keys, their fields, who writes and reads them; YAML):', 'Redis {id}（key、欄位、誰寫誰讀；YAML）：', { id: code(b.id) });
  }
}

const FENCE_LANG: Record<Block['kind'], string> = { flow: 'mermaid', sequence: 'mermaid', erd: 'dbml', openapi: 'yaml', redis: 'yaml' };

function blockText(b: Block, w: Words): string {
  const L = [blockCaption(b, w)];
  if (b.error) L.push('', w.Tf('⚠ This block does not parse (line {l}: {m}); read it as written.', '⚠ 這個區塊無法解析（第 {l} 行：{m}），請照原文理解。', { l: b.error.line, m: oneLine(b.error.message) }));
  L.push('', fenced(FENCE_LANG[b.kind], cleanBlock(b)));
  return L.join('\n');
}

// ---------------------------------------------------------------- API details

const hex = (s: string) => createHash('sha256').update(s).digest('hex');

function signatureOf(sig: ApiSignature, text: string): string {
  if (sig.exampleSecret === undefined) return '<signature>';
  const mac = createHmac(/256/.test(sig.algorithm) ? 'sha256' : /512/.test(sig.algorithm) ? 'sha512' : 'sha256', sig.exampleSecret).update(text);
  return mac.digest(/base64/i.test(sig.encoding) ? 'base64' : 'hex');
}

function paramLine(p: ApiParam | ApiHeader, where: string, doc: DesignDoc, w: Words, required?: boolean, noExample = false): string {
  const type = typeText(p.schema, doc) || ('type' in p ? p.type : '');
  const def = (p.schema as JsonSchema | undefined)?.default;
  const bits = [type, required === undefined ? '' : required ? w.T('required', '必填') : w.T('optional', '選填'), def !== undefined ? w.Tf('default {d}', '預設 {d}', { d: scalar(def) }) : ''].filter(Boolean);
  const ex = noExample ? undefined : 'in' in p ? paramExample(p, doc) : p.example !== undefined ? p.example : p.schema ? sampleJson(p.schema, doc).value : undefined;
  return (
    `- ${where ? `${where} ` : ''}${code(p.name)}${bits.length ? w.Tf(' ({b})', '（{b}）', { b: bits.join(w.T(', ', '，')) }) : ''}` +
    (p.description ? `${w.T(': ', '：')}${oneLine(p.description)}` : '') +
    (ex !== undefined ? w.Tf('. Example: {e}', '。例：{e}', { e: code(scalar(ex)) }) : '')
  );
}

function exampleHttp(op: ApiOp, api: ApiBlock, doc: DesignDoc): string {
  const req = exampleRequest(op, doc);
  const sig = signedBy(api, op);
  const L = [`${op.method.toUpperCase()} ${req.url}`];
  for (const h of sig?.headers ?? []) {
    const isSig = h.name.toLowerCase() === sig!.signatureHeader.toLowerCase();
    L.push(`${h.name}: ${isSig ? signatureOf(sig!, stringToSignWith(op, doc, req, hex(req.body))) : (signatureHeaderValue(sig!, h.name, doc) ?? '')}`);
  }
  if (sig && !sig.headers.some(h => h.name.toLowerCase() === sig.signatureHeader.toLowerCase())) {
    L.push(`${sig.signatureHeader}: ${signatureOf(sig, stringToSignWith(op, doc, req, hex(req.body)))}`);
  }
  for (const p of op.params.filter(x => x.in === 'header')) L.push(`${p.name}: ${scalar(paramExample(p, doc))}`);
  if (req.body) L.push('Content-Type: application/json', '', req.body);
  return fenced('http', L.join('\n'));
}

function apiDetails(api: ApiBlock, doc: DesignDoc, w: Words): string[] {
  const { T, Tf } = w;
  const colon = T(': ', '：');
  const L = [`### ${Tf('API {id} in detail (from the OpenAPI block)', 'API {id} 細節（整理自 OpenAPI 區塊）', { id: code(api.id) })}`, ''];
  const intro = [api.title ? `${api.title}${api.version ? ` ${api.version}` : ''}` : '', api.server ? Tf('server {s}', '伺服器 {s}', { s: code(api.server) }) : ''].filter(Boolean);
  if (intro.length) L.push(intro.join(' · '), '');
  L.push(T('Each example below is real: it is built from the schema examples, and each signature is computed with the example secret.', '下面的範例都是實際值：由 schema 的範例組成，簽章用範例 secret 實際算出。'), '');
  for (const op of api.ops) {
    L.push(`#### ${code(opKey(op))} · ${op.id}`, '');
    if (op.summary) L.push(op.summary, '');
    const facts = [
      op.tables.length ? `${T('Tables', '資料表')}${colon}${op.tables.map(code).join(T(', ', '、'))}` : '',
      api.signature ? (signedBy(api, op) ? Tf('Signed (see "Request signing {s}")', '要簽章（見「請求簽章 {s}」）', { s: api.signature.scheme }) : T('Not signed', '不用簽章')) : '',
    ].filter(Boolean);
    if (facts.length) L.push(facts.join(' · '), '');
    if (op.params.length) {
      L.push(`${T('Parameters', '參數')}${colon}`, '');
      for (const where of ['path', 'query', 'header', 'cookie']) {
        for (const p of op.params.filter(x => x.in === where)) L.push(paramLine(p, where, doc, w, p.required === true || where === 'path'));
      }
      L.push('');
    }
    L.push(`${T('Example request', 'Request 範例')}${colon}`, '', exampleHttp(op, api, doc), '');
    for (const r of op.responses) {
      L.push(`${Tf('Response {c}', '回應 {c}', { c: code(String(r.code)) })}${r.desc ? `${colon}${oneLine(r.desc)}` : ''}`, '');
      if (r.headers?.length) {
        for (const h of r.headers) L.push(paramLine(h, 'header', doc, w));
        L.push('');
      }
      if (r.schema || r.example !== undefined) L.push(fenced('json', JSON.stringify(sampleJson(r.schema, doc, r.example).value, null, 2)), '');
    }
  }
  return L;
}

function signingDetails(api: ApiBlock, sig: ApiSignature, doc: DesignDoc, w: Words): string[] {
  const { T, Tf } = w;
  const colon = T(': ', '：');
  const PART: Record<string, string> = {
    method: T('the HTTP method, upper case', 'HTTP method，大寫'),
    path: T('the path with its parameters filled in, without the query', '填好參數的 path，不含 query'),
    query: T('sorted by key, each name and value RFC 3986 encoded, joined with &; empty when there is none', '依 key 排序、名稱和值各自 RFC 3986 編碼後用 & 串接；沒有就是空字串'),
    'body-sha256': T('hex(SHA-256(the raw body bytes)); the hash of an empty string when there is no body', 'hex(SHA-256(body 原始位元組))；沒有 body 就是空字串的雜湊'),
  };
  const L = [`### ${Tf('Request signing {s}', '請求簽章 {s}', { s: sig.scheme })}`, ''];
  const unsigned = api.ops.filter(o => !signedBy(api, o));
  L.push(
    unsigned.length
      ? Tf('Every request is signed except {ops}.', '除了 {ops}，每個請求都要簽章。', { ops: unsigned.map(o => code(opKey(o))).join(T(', ', '、')) })
      : T('Every request is signed.', '每個請求都要簽章。'),
    '',
    `${T('Headers to send', '要送的 header')}${colon}`,
    '',
    ...sig.headers.map(h => paramLine(h, '', doc, w, undefined, h.name.toLowerCase() === sig.signatureHeader.toLowerCase())),
    '',
    `${T('The string to sign is these parts in order, joined with a newline (\\n)', '簽章字串是下面各段依序用換行（\\n）連接')}${colon}`,
    '',
    ...sig.stringToSign.map((p, i) => `${i + 1}. ${code(p)}${colon}${PART[p.trim()] ?? Tf("the {p} header's value", '{p} header 的值', { p: p.trim() })}`),
    '',
    `${code(sig.signatureHeader)} = ${sig.encoding}(${sig.algorithm}(client_secret, ${T('string to sign', '簽章字串')}))` +
      (sig.windowSeconds !== undefined ? Tf('. Requests more than {n} s off the server clock are refused', '。和伺服器時間相差超過 {n} 秒就拒絕', { n: sig.windowSeconds }) : '') +
      T('. Compare signatures in constant time.', '。比對簽章用固定時間比較。'),
    '',
  );
  if (sig.errors.length) {
    L.push(`${T('A request that fails the check gets 401 with one of these codes', '驗證失敗回 401，錯誤碼是下列之一')}${colon}`, '', ...sig.errors.map(e => `- ${code(e.code)}${colon}${oneLine(e.message)}`), '');
  }
  const op = api.ops.find(o => signedBy(api, o) && o.bodySchema) ?? api.ops.find(o => signedBy(api, o));
  if (op && sig.exampleSecret !== undefined) {
    const req = exampleRequest(op, doc);
    const text = stringToSignWith(op, doc, req, hex(req.body));
    L.push(
      Tf('Worked example (client_secret = {k}, for this example only): the string to sign for {op}', '範例（client_secret = {k}，只用於這個範例）：{op} 的簽章字串', { k: code(sig.exampleSecret), op: code(opKey(op)) }) + colon,
      '',
      fenced('text', text),
      '',
      `${T('Its signature', '它的簽章')}${colon}${code(signatureOf(sig, text))}`,
      '',
    );
  }
  return L;
}

// ---------------------------------------------------------------- limits

/** What keeps the design from being settled: open comments and open consistency issues. */
interface Unsettled {
  open: Comment[];
  issues: Issue[];
}

function unsettled(doc: DesignDoc): Unsettled {
  return { open: doc.comments.filter(c => c.status !== 'applied'), issues: checkDoc(doc).filter(i => !i.placeholderFor) };
}

const isUnsettled = (u: Unsettled) => u.open.length > 0 || u.issues.length > 0;

function settledLine(w: Words) {
  return w.T('⚠ Design not fully settled', '⚠ 設計未完全確定');
}

/** The warning under the title: both counts, and where to read on. */
function warnLine(u: Unsettled, w: Words): string {
  const parts = [
    u.open.length ? w.Tf('{n} unresolved comment(s)', '{n} 則未解決的評論', { n: u.open.length }) : '',
    u.issues.length ? w.Tf('{n} inconsistency(ies) between the views', '{n} 處視圖之間不一致', { n: u.issues.length }) : '',
  ].filter(Boolean);
  return `> ${settledLine(w)}${w.Tf(': {p}; see "Known limits and unresolved comments".', '：還有 {p}，見「已知限制與未解決的評論」。', { p: parts.join(w.T(' and ', '、')) })}`;
}

function limitLines(doc: DesignDoc, u: Unsettled, w: Words): string[] {
  const { T, Tf } = w;
  const colon = T(': ', '：');
  const { open, issues } = u;
  const L: string[] = [];
  if (isUnsettled(u)) L.push(settledLine(w), '');
  if (open.length) {
    L.push(`### ${T('Unresolved comments', '未解決的評論')}`, '');
    for (const c of open) {
      const on = c.target.length ? c.target.map(t => labelOf(t, w, doc)).join(T('; ', '；')) : T('not attached to an element', '還沒掛到元素上');
      L.push(`- ${c.id}${c.status === 'applying' ? T(' (being applied)', '（套用中）') : ''}${T(' on ', '，對象 ')}${on}${colon}${oneLine(c.text)}`);
      for (const q of doc.questions.filter(x => x.for === c.id)) L.push(`  - ${T('Question back', '反問')}${colon}${oneLine(q.text)}`);
    }
    L.push('');
  }
  if (issues.length) {
    L.push(`### ${T('Inconsistencies between the views', '視圖之間不一致的地方')}`, '');
    for (const i of issues) L.push(`- ${labelOf(i.target, w, doc)}${colon}${T(i.message.en, i.message.zhTW)}`);
    L.push('');
  }
  const broken = doc.nodes.filter(isBlock).filter(b => b.error);
  if (broken.length) {
    L.push(`### ${T('Blocks that do not parse', '無法解析的區塊')}`, '');
    for (const b of broken) L.push(`- ${Tf('{k} block {id}, line {l}: {m}', '{k} 區塊 {id}，第 {l} 行：{m}', { k: b.kind, id: code(b.id), l: b.error!.line, m: oneLine(b.error!.message) })}`);
    L.push('');
  }
  if (!L.length) L.push(`- ${T('No known limits and no unresolved comments.', '沒有已知限制，也沒有未解決的評論。')}`, '');
  return L;
}

function locationLines(ctx: HandoffCtx, w: Words): string[] {
  const { T, Tf } = w;
  return [
    `## ${T('Where the design is, and its version', '設計稿位置與版本')}`,
    '',
    `- ${Tf('Design: {p} (folder {d})', '設計稿：{p}（目錄 {d}）', { p: code(ctx.path), d: code(`${dirname(ctx.path)}/`) })}`,
    `- ${Tf('Version: v{v}', '版本：v{v}', { v: ctx.version })}`,
    `- ${T(
      'On the same machine you can read the original directly. Its HTML comments (`<!-- … -->`) are review marks (element ids and comments), not part of what to build.',
      '在同一台機器上可以直接讀原文。原文裡的 HTML 註解（`<!-- … -->`）是審閱用的標記（元素 id 與評論），不是要實作的內容。',
    )}`,
    '',
  ];
}

const tidy = (L: string[]) => `${dropEnd(L.join('\n').replace(/\n{3,}/g, '\n\n'), isNewline)}\n`;

// ---------------------------------------------------------------- full

export function handoffFull(doc: DesignDoc, ctx: HandoffCtx): string {
  const w = words(ctx.lang);
  const { T, Tf } = w;
  const u = unsettled(doc);
  const { why, out, used } = proseSections(doc);
  const title = doc.title || ctx.name;
  const L = [
    `# ${Tf('Handoff: {t} (design v{v})', '派工：{t}（設計 v{v}）', { t: title, v: ctx.version })}`,
    '',
    `> ${T(
      'Build what this design describes. Every diagram is included as its source text (Mermaid, DBML, OpenAPI), so there is no picture to look at; the acceptance criteria come after the design.',
      '照這份設計實作。每張圖都以原文附上（Mermaid、DBML、OpenAPI），不必看圖；驗收條件在設計之後。',
    )}`,
    `> ${Tf('Design: {p} · v{v}', '設計稿：{p} · v{v}', { p: code(ctx.path), v: ctx.version })}`,
  ];
  if (isUnsettled(u)) L.push(warnLine(u, w));
  L.push('', `## ${T('What to build and why', '要做什麼、為什麼')}`, '', proseText(why, 0) || T('(The design has no opening text.)', '（設計稿開頭沒有說明。）'), '');
  if (out.length) L.push(`## ${T('Out of scope', '範圍外')}`, '', proseText(out, 2), '');

  const body = doc.nodes.filter(n => !used.has(n));
  const depths = body.flatMap(n => (!isBlock(n) && n.type === 'h' ? [n.depth ?? 2] : []));
  const shift = 3 - Math.min(3, ...depths);
  L.push(`## ${T('The design', '設計本體')}`, '');
  if (body.some(n => isBlock(n) && (n.kind === 'flow' || n.kind === 'sequence') && /%%\s*@api\b/.test(n.raw))) {
    L.push(T('In the Mermaid blocks, a `%% @api` comment names the API call a step makes.', 'Mermaid 區塊裡的 `%% @api` 註解標出該步驟呼叫的 API。'), '');
  }
  for (const n of body) L.push(isBlock(n) ? blockText(n, w) : proseText([n], shift), '');
  for (const api of apisOf(doc)) {
    if (!api.ops.length) continue;
    L.push(...apiDetails(api, doc, w));
    if (api.signature) L.push(...signingDetails(api, api.signature, doc, w));
  }

  L.push(`## ${T('Acceptance criteria', '驗收條件')}`, '');
  const crit = criteria(doc, w.lang);
  L.push(...(crit.length ? criteriaLines(crit, w) : [`- ${T('The design has no blocks to derive criteria from.', '設計裡沒有可以推出驗收條件的區塊。')}`, '']));
  L.push(`## ${T('Known limits and unresolved comments', '已知限制與未解決的評論')}`, '', ...limitLines(doc, u, w));
  L.push(...locationLines(ctx, w));
  L.push(...decisionLines(ctx.decisions ?? [], w));
  return tidy(L);
}

/** The appendix: why the design is as it is. What to build is in the design above. */
function decisionLines(ds: DecisionRecord[], { T }: Words): string[] {
  if (!ds.length) return [];
  const colon = T(': ', '：');
  const cell = (s: string) => oneLine(s).replace(/\|/g, '\\|');
  return [
    `## ${T('Appendix: decisions and trade-offs', '附錄：決定與取捨')}`,
    '',
    T('Background only: what was weighed when the design was discussed. Where it differs from the design above, the design holds.', '只是背景：討論設計時考慮過什麼。和上面的設計不同時，以設計為準。'),
    '',
    ...ds.flatMap(d => [
      `### ${oneLine(d.title)}`,
      '',
      `- ${T('Question', '問題')}${colon}${oneLine(d.question)}`,
      `- ${T('Why it matters', '為什麼要決定')}${colon}${oneLine(d.why)}`,
      `- ${T('Decided', '決定')}${colon}${oneLine(d.answer)}`,
      '',
      `| ${T('Option', '選項')} | ${T('Gives', '好處')} | ${T('Costs', '代價')} |`,
      '| --- | --- | --- |',
      ...d.options.map((o, i) => `| ${i === d.chosen ? '✓ ' : ''}${cell(o.label)} | ${cell(o.consequence)} | ${cell(o.cost ?? '')} |`),
      '',
      ...d.talk.map(x => `> ${x.role === 'captain' ? T('Asked', '問') : T('Answered', '答')}${colon}${oneLine(x.text)}`).flatMap(x => [x, '>']).slice(0, -1),
      '',
    ]),
  ];
}

// ---------------------------------------------------------------- delta

const blockKey = (b: Block) => `${b.kind}:${b.id}`;
const blockOf = (t: string) => (t.includes('#') ? t.slice(0, t.indexOf('#')) : t);
/** `erd:core#bookings.status` → `erd:core#bookings`; `openapi:api#op@409` → `openapi:api#op`. */
const parentOf = (t: string) => {
  const p = parentPart(t);
  return p !== undefined && !t.slice(t.indexOf('#') + 1).startsWith('rel:') ? p : undefined;
};

/** What /^(.*#[^.@]+)[.@][^#]*$/ takes as its group, in one pass: up to the `.` or `@` after the last `#`. */
export function parentPart(t: string): string | undefined {
  const sep = (c: string | undefined) => c === '.' || c === '@';
  const h = t.lastIndexOf('#');
  if (h < 0 || h + 1 >= t.length) return undefined;
  if (!sep(t[h + 1])) {
    for (let i = h + 2; i < t.length; i++) if (sep(t[i])) return t.slice(0, i);
    return undefined;
  }
  // `#` then `.` or `@` at once: an earlier `#` may start the part, this `#` inside it.
  for (let k = h - 1; k >= 0 && !sep(t[k]); k--) if (t[k] === '#') return t.slice(0, h + 1);
  return undefined;
}

export function handoffDelta(doc: DesignDoc, base: DesignDoc, ctx: DeltaCtx): string {
  const w = words(ctx.lang);
  const { T, Tf } = w;
  const colon = T(': ', '：');
  const title = doc.title || ctx.name;
  const net = diffDocs(base, doc);
  const rounds = ctx.rounds ?? [];

  // Blocks whose text changed, and signing schemes that changed (not elements of their own in the diff).
  const blocksNow = new Map(doc.nodes.filter(isBlock).map(b => [blockKey(b), b]));
  const blocksThen = new Map(base.nodes.filter(isBlock).map(b => [blockKey(b), b]));
  const changedBlocks = [...new Set([...blocksNow.keys(), ...blocksThen.keys()])].filter(k => {
    const a = blocksThen.get(k);
    const b = blocksNow.get(k);
    return !a || !b || cleanBlock(a) !== cleanBlock(b);
  });
  const extra = new Map<string, { kind: Change; label: string }>();
  const pseudo = new Set<string>();
  for (const k of changedBlocks) {
    const now = blocksNow.get(k);
    const then = blocksThen.get(k);
    const sigNow = now?.kind === 'openapi' ? now.signature : undefined;
    const sigThen = then?.kind === 'openapi' ? then.signature : undefined;
    if (JSON.stringify(sigNow) !== JSON.stringify(sigThen)) {
      const api = (now ?? then) as ApiBlock;
      const sig = (sigNow ?? sigThen)!;
      const t = signatureTarget(api, sig);
      pseudo.add(t);
      extra.set(t, { kind: !sigThen ? 'new' : !sigNow ? 'del' : 'mod', label: Tf('Request signing {s} (API {id})', '請求簽章 {s}（API {id}）', { s: code(sig.scheme), id: code(api.id) }) });
    } else if (![...net.keys()].some(t => blockOf(t) === k)) {
      const kind = !then ? 'new' : !now ? 'del' : 'mod';
      extra.set(k, { kind, label: Tf('The text of block {k} (outside any single element)', '區塊 {k} 的原文（不在單一元素上）', { k: code(k) }) });
    }
  }

  if (!net.size && !extra.size) {
    const u = unsettled(doc);
    return tidy([
      `# ${Tf('Handoff (changes only): {t} v{a} → v{b}', '派工（增量）：{t} v{a} → v{b}', { t: title, a: ctx.baseVersion, b: ctx.version })}`,
      '',
      Tf('No changes since v{a}. The design is at v{b}.', '自 v{a} 以來沒有改動。設計目前是 v{b}。', { a: ctx.baseVersion, b: ctx.version }),
      '',
      ...(isUnsettled(u) ? [warnLine(u, w), '', `## ${T('Known limits and unresolved comments', '已知限制與未解決的評論')}`, '', ...limitLines(doc, u, w)] : []),
      ...locationLines(ctx, w),
    ]);
  }

  // Each change once, under the comment of the last round that touched it.
  type Group = { src: string | null; order: number; lines: string[] };
  type Owner = { src: string | null; order: number; collateral: boolean };
  const NONE: Owner = { src: null, order: Number.MAX_SAFE_INTEGER, collateral: false };
  const ownerOf = (touched: (r: Round) => boolean, pick: (r: Round) => { gi: number; collateral: boolean } | undefined): Owner => {
    for (let i = rounds.length - 1; i >= 0; i--) {
      const r = rounds[i]!;
      if (!touched(r)) continue;
      const p = pick(r);
      const src = p ? r.groups[p.gi]!.src : null;
      return src ? { src, order: i * 1000 + p!.gi, collateral: p!.collateral } : NONE;
    }
    return NONE;
  };
  const groups = new Map<string | null, Group>();
  const add = (o: Owner, line: string) => {
    const g = groups.get(o.src) ?? { src: o.src, order: o.order, lines: [] };
    groups.set(o.src, g);
    g.order = Math.min(g.order, o.order);
    g.lines.push(line);
  };
  for (const [target, kind] of net) {
    const o = ownerOf(
      r => r.diff.has(target),
      r => {
        for (const [gi, g] of r.groups.entries()) {
          const it = g.items.find(x => x.target === target);
          if (it) return { gi, collateral: it.collateral };
        }
        return undefined;
      },
    );
    add(o, changeLine({ target, kind, collateral: o.collateral }, w, doc, base));
  }
  const blockSource = (d: DesignDoc, key: string) => {
    const b = d.nodes.filter(isBlock).find(x => blockKey(x) === key);
    return b ? cleanBlock(b) : null;
  };
  for (const [t, x] of extra) {
    const key = blockOf(t);
    const o = ownerOf(
      r => blockSource(r.before, key) !== blockSource(r.after, key),
      r => {
        const gi = r.groups.findIndex(g => {
          const c = g.src ? (r.after.comments.find(c => c.id === g.src) ?? r.before.comments.find(c => c.id === g.src)) : undefined;
          return c?.target.some(ct => blockOf(ct) === key);
        });
        return gi >= 0 ? { gi, collateral: false } : undefined;
      },
    );
    add(o, `- ${changeWord(x.kind, w)}${colon}${x.label}`);
  }
  const findComment = (id: string) =>
    doc.comments.find(c => c.id === id) ?? rounds.flatMap(r => [...r.after.comments, ...r.before.comments]).find(c => c.id === id) ?? base.comments.find(c => c.id === id);

  const u = unsettled(doc);
  const L = [
    `# ${Tf('Handoff (changes only): {t} v{a} → v{b}', '派工（增量）：{t} v{a} → v{b}', { t: title, a: ctx.baseVersion, b: ctx.version })}`,
    '',
    `> ${Tf(
      'Work already started from the v{a} handoff: catch up with the changes below; everything not listed is unchanged.',
      '已經照 v{a} 的派工開工的實作，請跟上下面這些改動；沒列到的部分不變。',
      { a: ctx.baseVersion },
    )}`,
    `> ${Tf('Design: {p} · v{v}', '設計稿：{p} · v{v}', { p: code(ctx.path), v: ctx.version })}`,
  ];
  if (isUnsettled(u)) L.push(warnLine(u, w));
  L.push('', `## ${T('What changed, by comment', '改了什麼（依評論分組）')}`, '');
  for (const g of [...groups.values()].sort((a, b) => a.order - b.order)) {
    L.push(`### ${g.src ? commentHeading(findComment(g.src), g.src, w) : T('Changes no comment asked for', '沒有對應評論的改動')}`, '', ...g.lines, '');
  }

  const changed = new Set([...net.keys(), ...pseudo]);
  const crit = criteria(doc, w.lang).filter(c => c.targets.some(t => changed.has(t)));
  const removed = [...net].filter(([t, k]) => k === 'del' && !(parentOf(t) && net.get(parentOf(t)!) === 'del')).map(([t]) => t);
  L.push(`## ${T('Affected acceptance criteria', '受影響的驗收條件')}`, '');
  if (crit.length) L.push(...criteriaLines(crit, w));
  if (removed.length) L.push(`### ${T('Removed from the design', '設計裡已刪除')}`, '', ...removed.map(t => `- [ ] ${Tf('Remove {x}', '移除 {x}', { x: labelOf(t, w, base) })}`), '');
  if (!crit.length && !removed.length) L.push(`- ${T('No criterion is affected.', '沒有受影響的驗收條件。')}`, '');

  const nowChanged = changedBlocks.filter(k => blocksNow.has(k)).map(k => blocksNow.get(k)!);
  const elementBlocks = new Set([...net.keys()].map(blockOf));
  const shown = doc.nodes.filter(isBlock).filter(b => nowChanged.includes(b) || elementBlocks.has(blockKey(b)));
  const gone = changedBlocks.filter(k => !blocksNow.has(k));
  const prose = [...net].filter(([t, k]) => t.startsWith('prose:') && k !== 'del').flatMap(([t]) => doc.nodes.filter(n => !isBlock(n) && `prose:doc#${n.id}` === t)) as Prose[];
  L.push(`## ${T('Changed blocks, as they are now', '改動後的區塊原文（只列有變的）')}`, '');
  for (const b of shown) L.push(blockText(b, w), '');
  for (const k of gone) L.push(`- ${Tf('Block {k} was removed.', '區塊 {k} 已刪除。', { k: code(k) })}`, '');
  if (prose.length) L.push(`### ${T('Changed text', '改動的正文')}`, '', ...prose.flatMap(p => [stripMarkers(p.text).split('\n').map(l => `> ${l}`).join('\n'), '']));
  if (!shown.length && !gone.length && !prose.length) L.push(`- ${T('No block changed.', '沒有區塊改動。')}`, '');

  L.push(`## ${T('Known limits and unresolved comments', '已知限制與未解決的評論')}`, '', ...limitLines(doc, u, w));
  L.push(...locationLines(ctx, w));
  return tidy(L);
}
