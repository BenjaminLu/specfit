// bun --install=fallback prototype/build.ts: the three pages people open, from design-loop.html (Traditional Chinese).
//   index.html        English, from en.txt. Fails if any Chinese is left.
//   index.zh-TW.html  as written
//   index.zh-CN.html  converted with OpenCC
import { Converter } from 'opencc-js/t2cn';

const dir = import.meta.dir + '/';
const src = await Bun.file(dir + 'design-loop.html').text();
const CJK = /[　-〿㐀-鿿＀-￯]/;

const pairs = (await Bun.file(dir + 'en.txt').text()).split('\n\n').map(b => b.split('\n').filter(l => !l.startsWith('# ') || CJK.test(l) || l.startsWith('# Build') || l.startsWith('# What')))
  .filter(p => p.some(l => l.trim())).map(p => { if (p.length > 2 && !p[2]) p.length = 2; if (p.length !== 2) throw new Error('not a pair: ' + p.join(' | ')); return p as [string, string]; });
let en = src;
for (const [zh, text] of pairs.sort((a, b) => b[0].length - a[0].length)) {
  if (!en.includes(zh)) throw new Error('en.txt: not in the page: ' + zh);
  en = en.split(zh).join(text);
}
const left = en.split('\n').flatMap((l, i) => (CJK.test(l) ? [`${i + 1}: ${l.trim().slice(0, 200)}`] : []));
if (left.length) { console.error('Chinese left in the English page:\n' + left.join('\n')); process.exit(1); }

const LANGS = [['en', 'index.html', 'English', en], ['zh-TW', 'index.zh-TW.html', '繁體中文', src], ['zh-CN', 'index.zh-CN.html', '简体中文', Converter({ from: 'twp', to: 'cn' })(src)]] as const;
// entities: the English page holds no Chinese, not even in this menu
const ent = (s: string) => s.replace(/[㐀-鿿]/g, c => `&#${c.codePointAt(0)};`);
// index.html opens in the language chosen before, else the browser's
const go = `<script>try{var l=localStorage.getItem('specfit-lang')||navigator.language;if(/^zh/i.test(l))location.replace((/tw|hk|mo|hant/i.test(l)?'index.zh-TW.html':'index.zh-CN.html')+location.hash)}catch(e){}</script>`;
for (const [lang, file, , body] of LANGS) {
  const menu = `<select class="btn" id="lang" aria-label="Language" onchange="try{localStorage.setItem('specfit-lang',this.value)}catch(e){}location.href=this.selectedOptions[0].dataset.page+location.hash">${LANGS.map(([l, f, name]) => `<option value="${l}" data-page="${f}"${l === lang ? ' selected' : ''}>${ent(name)}</option>`).join('')}</select>`;
  const at = '<button class="btn icon" id="btnTheme"';
  if (!body.includes(at)) throw new Error('no place for the language menu');
  const html = `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">${lang === 'en' ? go : ''}<style>/* same reset as the host: */ body{margin:0;font:14px system-ui} img{max-width:100%} [hidden]{display:none!important}</style></head><body>`
    + body.replace(at, menu + at) + '<style>#lang{appearance:none;font:inherit;font-weight:500;color:inherit;cursor:pointer;padding-right:26px;background-image:linear-gradient(45deg,transparent 50%,currentColor 50%),linear-gradient(135deg,currentColor 50%,transparent 50%);background-size:4px 4px;background-position:calc(100% - 15px) 55%,calc(100% - 11px) 55%;background-repeat:no-repeat}</style></body></html>\n';
  await Bun.write(dir + file, html);
  console.log(file, html.length);
}
