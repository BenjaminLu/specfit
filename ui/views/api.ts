// API: an OpenAPI block as a short document view. Ported from the prototype's
// renderAPI, requestHTML, authHTML, jsonBlock and curlOf, on the real schemas:
// every request is written out in full (example URL, path / query / header
// parameters, the signing headers), every body is real JSON from its schema, and
// the auth card shows a real signature for the worked example, computed here with
// WebCrypto.

import type { ApiBlock, ApiHeader, ApiOp, ApiParam, ApiSignature, DesignDoc, JsonSchema } from '../../src/model.ts';
import { curlOf, exampleRequest, hmacHex, paramExample, stringToSign } from '../../src/request.ts';
import { sampleJson, schemaNameOf, typeText } from '../../src/sample.ts';
import { msg, T, Tf } from '../i18n.ts';
import { attrs, reg, UI, type RC } from '../state.ts';
import { esc } from '../util.ts';

/** What the copy buttons copy; refilled on every render of the API view. */
export const copyStore = { json: [] as string[], curl: [] as { op: ApiOp; text?: Promise<string> }[] };

export function resetApiStore(): void {
  copyStore.json = [];
  copyStore.curl = [];
}

const scalar = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));

/** One JSON line with its parts coloured: key, punctuation, string or other value. */
function highlight(code: string): string {
  const m = /^(\s*)(?:("(?:[^"\\]|\\.)*")(: ))?(.*?)(,?)$/.exec(code);
  if (!m) return esc(code);
  const [, ind, key, colon, value, comma] = m as unknown as string[];
  const v = value ?? '';
  const val = /^[[\]{}]$/.test(v) ? `<span class="jp">${esc(v)}</span>` : v.startsWith('"') ? `<span class="js">${esc(v)}</span>` : `<span class="jv">${esc(v)}</span>`;
  return `${ind ?? ''}${key ? `<span class="jk">${esc(key)}</span><span class="jp">${esc(colon)}</span>` : ''}${val}${comma ? '<span class="jp">,</span>' : ''}`;
}

function jsonBlock(title: string, schema: JsonSchema | undefined, doc: DesignDoc, override?: unknown, required = false): string {
  if (!schema) return '';
  const s = sampleJson(schema, doc, override, required ? { requiredLabel: T('required', '必填') } : {});
  const k = copyStore.json.push(JSON.stringify(s.value, null, 2)) - 1;
  return `<div class="json"><div class="json-h"><span>${esc(title)}</span><button class="lnk2" data-copy-json="${k}" title="${esc(T('Copy this JSON', '複製這段 JSON'))}">${esc(T('Copy', '複製'))}</button></div><div class="json-g">${s.lines
    .map(l => `<code>${highlight(l.code)}</code><span class="jn">${esc(l.note)}</span>`)
    .join('')}</div></div>`;
}

function ptype(p: { schema?: JsonSchema; type?: string }, doc: DesignDoc): string {
  const s = p.schema ?? {};
  let t = p.schema ? typeText(p.schema, doc) : (p.type ?? '');
  if (s.default !== undefined) t += ` · ${T('default', '預設')} ${scalar(s.default)}`;
  if (s.minimum !== undefined) t += ` · ${T('minimum', '下限')} ${scalar(s.minimum)}`;
  if (s.maximum !== undefined) t += ` · ${T('maximum', '上限')} ${scalar(s.maximum)}`;
  return t;
}

function paramRows(list: (ApiParam | (ApiHeader & { in?: string; required?: boolean }))[], doc: DesignDoc, inLabel?: string, example?: (p: ApiParam | ApiHeader) => unknown): string {
  return list
    .map(p => {
      const where: string = inLabel ?? ('in' in p && p.in ? p.in : '');
      const required = inLabel === 'header*' || p.required || where === 'path';
      const ex = example ? example(p) : p.example;
      return `<div class="pr"><code class="pn">${esc(p.name)}</code><span class="pin">${esc(where.replace('*', ''))}</span><span class="pt mono">${esc(ptype(p, doc))}</span><span class="preq">${esc(required ? T('required', '必填') : T('optional', '選填'))}</span><span class="pd">${esc(p.description ?? '')}${
        ex !== undefined ? ` <span class="muted">${esc(T('e.g.', '例'))} <code>${esc(scalar(ex))}</code></span>` : ''
      }</span></div>`;
    })
    .join('');
}

const PART: Record<string, () => string> = {
  method: () => T('HTTP method, upper case', 'HTTP method，大寫'),
  path: () => T('path, without the query', 'path，不含 query'),
  query: () => T('query: sorted by key, each name and value RFC 3986 encoded, joined with &; empty when there is none', 'query：依 key 排序、名稱和值各自 RFC 3986 編碼後用 & 串接；沒有就是空字串'),
  'body-sha256': () => T('hex(SHA-256(the raw body bytes)); the hash of an empty string when there is no body', 'hex(SHA-256(body 原始位元組))；沒有 body 就是空字串的雜湊'),
};

function authHTML(rc: RC, b: ApiBlock, sig: ApiSignature, first: boolean): string {
  const eid = `openapi:${b.id}#security:${sig.scheme}`;
  reg(eid, 'api', T('Auth and signature', '認證與簽章'));
  const col = UI.collapsed.has(`auth:${b.id}`) ? ' collapsed' : '';
  const sid = first ? '' : `-${esc(b.id)}`;
  const parts = sig.stringToSign
    .map(p => `<li><code>${esc(p)}</code> — ${esc(PART[p]?.() ?? Tf("the {p} header's value", '{p} header 的值', { p }))}</li>`)
    .join('');
  const errors = sig.errors.map(e => `<code>${esc(e.code)}</code>（${esc(e.message)}）`).join(T(', ', '、'));
  return `<div ${attrs(rc, eid, `op auth${col}`)}><div class="op-row" data-toggle="auth:${esc(b.id)}"><span class="method">AUTH</span><span class="opath">${esc(sig.scheme)}</span><span class="osum">${esc(Tf('Every request is signed · {a}', '每個請求都要簽章 · {a}', { a: sig.algorithm }))}</span><span class="chev">▾</span></div><div class="op-body">
    <div><div class="sec-t">Header</div><div class="ptab">${paramRows(sig.headers, rc.data.doc, 'header*')}</div></div>
    <div><div class="sec-t">${esc(T('String to sign (parts joined with \\n)', '簽章字串（各段之間用 \\n 連接）'))}</div><ol class="canon">${parts}</ol>
      <div class="muted small">${esc(sig.signatureHeader)} = ${esc(sig.encoding)}(${esc(sig.algorithm)}(client_secret, ${esc(T('string to sign', '簽章字串'))}))${
        sig.windowSeconds !== undefined ? esc(T(`; requests more than ${sig.windowSeconds} s off the server clock are refused`, `；和伺服器時間相差超過 ${sig.windowSeconds} 秒就拒絕`)) : ''
      }${esc(T('. Compare in constant time.', '。比對用固定時間比較。'))}${errors ? ` ${esc(T('On failure: 401 with code', '失敗回 401，code 是'))} ${errors}${esc(T('.', '。'))}` : ''}</div></div>
    ${
      sig.exampleSecret !== undefined
        ? `<div><div class="sec-t">${esc(T('Example', '範例'))}（client_secret = <code>${esc(sig.exampleSecret)}</code>）</div><div class="json"><div class="json-h"><span id="sigTitle${sid}" data-sig-title="${esc(b.id)}">${esc(T('Computing…', '計算中…'))}</span></div><pre class="sigpre" id="sigOut${sid}" data-sig-out="${esc(b.id)}"></pre></div></div>`
        : ''
    }
  </div></div>`;
}

function requestHTML(rc: RC, b: ApiBlock, o: ApiOp): string {
  const doc = rc.data.doc;
  const r = exampleRequest(o, doc);
  const k = copyStore.curl.push({ op: o }) - 1;
  const groups = (
    [
      ['path', T('Path parameters', 'Path 參數')],
      ['query', T('Query parameters', 'Query 參數')],
      ['header', T('Headers', 'Header')],
    ] as const
  )
    .map(([where, title]) => [title, o.params.filter(p => p.in === where)] as const)
    .filter(([, list]) => list.length);
  let s = `<div><div class="sec-t">Request</div><div class="req-line"><span class="method">${esc(o.method)}</span><code>${esc(r.url)}</code><button class="lnk2" data-copy-curl="${k}" title="${esc(T('Copy as curl, with the signing headers', '複製含簽章 header 的 curl'))}">${esc(T('Copy curl', '複製 curl'))}</button></div>`;
  for (const [title, list] of groups) s += `<div class="ptab"><div class="ptab-h">${esc(title)}</div>${paramRows(list, doc, undefined, p => paramExample(p as ApiParam, doc))}</div>`;
  if (b.signature && o.signed !== false) {
    s += `<div class="muted small" style="margin-top:6px">${esc(T('Also send the signing headers:', '另需簽章 header：'))} ${b.signature.headers.map(h => `<code>${esc(h.name)}</code>`).join(' ')} ${esc(
      T('(see “Auth and signature” above)', '（見上方「認證與簽章」）'),
    )}${o.bodySchema ? `${esc(T('; the body goes as', '；body 送'))} <code>Content-Type: application/json</code>` : ''}</div>`;
  }
  return `${s}</div>`;
}

export function renderApiBlock(rc: RC, b: ApiBlock, index = 0): string {
  const doc = rc.data.doc;
  let s = `<div class="api-doc"><div class="api-head"><div><div class="api-title">${esc(b.title ?? 'API')}</div><div class="muted small">OpenAPI 3.1 · <span class="mono">openapi:${esc(b.id)}</span>${b.version ? ` · ${esc(b.version)}` : ''} · ${esc(
    T(`${b.ops.length} operations`, `${b.ops.length} 個 operation`),
  )}</div></div></div>`;
  for (const i of rc.issueList.filter(x => x.placeholderFor === `openapi:${b.id}`)) {
    reg(i.target, 'api', `（${T('missing', '缺')}）${i.key}`);
    const [meth, path] = i.key.split(' ');
    s += `<div ${attrs(rc, i.target, 'op op-missing')}><div class="op-row"><span class="method">${esc(meth)}</span><span class="opath">${esc(path)}</span><span class="mtxt">${esc(
      T('Called in another view but not defined here', '其他視圖呼叫了它，但 API 裡沒有定義'),
    )}</span></div></div>`;
  }
  if (b.signature) s += authHTML(rc, b, b.signature, index === 0);
  for (const o of b.ops) {
    const eid = `openapi:${b.id}#${o.id}`;
    if (o.id) reg(eid, 'api', `${o.method} ${o.path}`);
    const col = UI.collapsed.has(`${b.id}#${o.id}`) ? ' collapsed' : '';
    s += `<div ${o.id ? attrs(rc, eid, `op${col}`) : `class="op${col}"`}><div class="op-row" data-toggle="${esc(`${b.id}#${o.id}`)}"><span class="method">${esc(o.method)}</span><span class="opath">${esc(o.path)}</span><span class="osum">${esc(o.summary)}</span><span class="chev">▾</span></div><div class="op-body">`;
    for (const i of rc.issues.get(eid) ?? []) s += `<div class="mtxt">${esc(msg(i.message))}</div>`;
    s += requestHTML(rc, b, o);
    if (o.bodySchema) {
      const signed = b.signature && o.signed !== false;
      s += `<div><div class="sec-t">Request body · application/json</div>${jsonBlock(T('Example', '範例'), o.bodySchema, doc, undefined, true)}${
        signed ? `<div class="muted small sig-body-note">${esc(T('The signature covers the compact JSON (the one in the curl), not this indented copy.', '簽章用的是壓縮後的 JSON（curl 裡那份），不是這份排版過的。'))}</div>` : ''
      }</div>`;
    }
    s += `<div><div class="sec-t">Responses</div>`;
    for (const r of o.responses) {
      const reid = `${eid}@${r.code}`;
      if (o.id) reg(reid, 'api', `${o.method} ${o.path} → ${r.code}`);
      const name = schemaNameOf(r.schema);
      const rh = r.headers?.length
        ? `<div class="rh">${r.headers.map(h => `<span><code>${esc(h.name)}: ${esc(h.example !== undefined ? scalar(h.example) : h.schema ? scalar(sampleJson(h.schema, doc).value) : '')}</code> ${esc(h.description ?? '')}</span>`).join('')}</div>`
        : '';
      const bad = (rc.issues.get(reid) ?? []).map(i => `<div class="mtxt">${esc(msg(i.message))}</div>`).join('');
      s += `<div ${o.id ? attrs(rc, reid, 'resp') : 'class="resp"'}><div class="resp-h"><code>${r.code}</code><span class="rd">${esc(r.desc)}</span>${
        r.schema ? `<span class="rs mono">${esc(name ? (r.schema.type === 'array' ? `${name}[]` : name) : typeText(r.schema, doc))}</span>` : ''
      }</div>${bad}${rh}${jsonBlock('application/json', r.schema, doc, r.example)}</div>`;
    }
    s += `</div>${
      o.tables.length ? `<div><div class="sec-t">${esc(T('Tables it reads and writes', '讀寫的表'))}</div><div class="tchips">${o.tables.map(t => `<span class="tchip">${esc(t)}</span>`).join('')}</div></div>` : ''
    }</div></div>`;
  }
  return `${s}</div>`;
}

/** The worked signature in each auth card, and every op's curl, computed after render. */
export function fillSignatures(rc: RC, root: ParentNode): void {
  const doc = rc.data.doc;
  for (const out of root.querySelectorAll<HTMLElement>('[data-sig-out]')) {
    const b = doc.nodes.find((n): n is ApiBlock => 'kind' in n && n.kind === 'openapi' && n.id === out.dataset.sigOut);
    const sig = b?.signature;
    const o = b?.ops.find(x => x.signed !== false && x.bodySchema) ?? b?.ops.find(x => x.signed !== false);
    const title = root.querySelector<HTMLElement>(`[data-sig-title="${CSS.escape(out.dataset.sigOut!)}"]`);
    if (!b || !sig || !o || sig.exampleSecret === undefined) continue;
    const req = exampleRequest(o, doc);
    void (async () => {
      try {
        const str = await stringToSign(o, doc, req);
        const hex = await hmacHex(sig.exampleSecret!, str);
        if (title) title.textContent = `${o.method} ${req.url}`;
        out.textContent = `${T('String to sign', '簽章字串')}:\n${str.replace(/\n/g, '⏎\n')}\n\n${sig.signatureHeader}: ${hex}`;
      } catch {
        out.textContent = T('This browser cannot compute HMAC here.', '這個瀏覽器不能在這裡計算 HMAC。');
      }
    })();
  }
  for (const c of copyStore.curl) c.text = curlText(c.op, doc);
}

async function curlText(op: ApiOp, doc: DesignDoc): Promise<string> {
  const req = exampleRequest(op, doc);
  const b = doc.nodes.find((n): n is ApiBlock => 'kind' in n && n.kind === 'openapi' && n.ops.includes(op));
  const sig = op.signed === false ? undefined : b?.signature;
  if (!sig || sig.exampleSecret === undefined) return curlOf(op, doc, req);
  return curlOf(op, doc, req, await hmacHex(sig.exampleSecret, await stringToSign(op, doc, req)));
}
