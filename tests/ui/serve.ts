// Starts Specfit on a temp copy of the fixture for the page suite and prints
// {"url","dir"} as one JSON line. Ends when stdin closes or on SIGTERM.
// argv: [lang] [empty]: `-` for no lang; `empty` starts a design with only its title (the import page).
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../../src/server.ts';

const root = mkdtempSync(join(tmpdir(), 'specfit-ui-'));
const dir = join(root, 'design', 'coffee');
mkdirSync(dir, { recursive: true });
if (process.argv[3] === 'empty') writeFileSync(join(dir, 'design.md'), '# coffee\n');
else cpSync(join(import.meta.dir, '../../fixtures/coffee/design.md'), join(dir, 'design.md'));
const lang = process.argv[2] === '-' ? undefined : process.argv[2];
if (lang) writeFileSync(join(root, 'design', 'specfit.json'), JSON.stringify({ lang }));
const server = startServer({ home: join(root, 'design'), name: 'coffee', port: 0 });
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
