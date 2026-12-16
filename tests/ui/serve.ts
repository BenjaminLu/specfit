// Starts Specfit on a temp copy of the fixture for the page suite and prints
// {"url","dir"} as one JSON line. Ends when stdin closes or on SIGTERM.
// argv: [lang] [empty|home] [discuss]: `-` for no lang; `empty` starts a design with only its title (the import page);
// `bare` starts on a home that does not exist; `home` starts on the whole folder, with no design named: the home page, over two designs (coffee, tea) and a
// folder it cannot read. The printed `dir` is then coffee's.
// `discuss` names the Discuss tab's scripted agent (discuss-agent.ts); Chat's only ever ends its turn. The real ones never run here.
import { cpSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../../src/server.ts';
import { fakeChat } from '../fake-chat.ts';
import { discussAgent } from './discuss-agent.ts';

const root = mkdtempSync(join(tmpdir(), 'specfit-ui-'));
const dir = join(root, 'design', 'coffee');
const bare = process.argv[3] === 'bare';
if (!bare) mkdirSync(dir, { recursive: true });
if (bare) {
  // nothing on disk: the home does not exist yet
} else if (process.argv[3] === 'empty') writeFileSync(join(dir, 'design.md'), '# coffee\n');
else cpSync(join(import.meta.dir, '../../fixtures/coffee/design.md'), join(dir, 'design.md'));
const lang = process.argv[2] === '-' ? undefined : process.argv[2];
if (lang && !bare) writeFileSync(join(root, 'design', 'specfit.json'), JSON.stringify({ lang }));
const homeFixture = process.argv[3] === 'home';
if (homeFixture) {
  const comment = (id: string) => `<!-- @sf-comment id=${id} target="prose:doc#p-goal" at=2026-12-16T10:00 status=open -->note ${id}<!-- /@sf-comment -->\n`;
  mkdirSync(join(root, 'design', 'tea'));
  writeFileSync(join(root, 'design', 'tea', 'design.md'), `# 紅茶研究\n\n${comment('c1')}\n${comment('c2')}`);
  mkdirSync(join(root, 'design', 'broken', 'design.md'), { recursive: true });
  // coffee was last changed an hour ago: tea is the newest.
  const hourAgo = new Date(Date.now() - 3_600_000);
  utimesSync(join(dir, 'design.md'), hourAgo, hourAgo);
}
const server = startServer({ home: join(root, 'design'), name: homeFixture || bare ? undefined : 'coffee', port: 0, discuss: discussAgent(process.argv[4]), chat: fakeChat([]).open });
console.log(JSON.stringify({ url: server.url, dir }));

let done = false;
const stop = async () => {
  if (done) return;
  done = true;
  await server.stop();
  rmSync(root, { recursive: true, force: true });
  process.exit(0);
};
process.stdin.on('end', stop);
process.stdin.on('close', stop);
process.stdin.resume();
process.once('SIGTERM', stop);
process.once('SIGINT', stop);
