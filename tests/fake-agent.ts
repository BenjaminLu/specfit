// A stand-in for the captain's agent CLI. Specfit runs it the way it runs `claude -p`:
// cwd is the design dir, the prompt is the last argument. FAKE_AGENT picks the behaviour;
// FAKE_RECORD, when set, is a file that receives the prompt.

import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const prompt = process.argv[process.argv.length - 1]!;
if (process.env.FAKE_RECORD) writeFileSync(process.env.FAKE_RECORD, prompt);

const file = /^File to edit: (\S+)$/m.exec(prompt)?.[1];
const mode = process.env.FAKE_AGENT ?? 'happy';
const read = () => readFileSync(file!, 'utf8');
const write = (s: string) => writeFileSync(file!, s);

const APPLYING = /<!-- @sf-comment id=(c\d+)[^>]*status=applying -->.*?<!-- \/@sf-comment -->\n/g;
const dropMarkers = (s: string) => s.replace(APPLYING, '');
const toQuestions = (s: string) => s.replace(APPLYING, (_m, id: string) => `<!-- @sf-question for=${id} -->Which status code should a full class return?<!-- /@sf-question -->\n`);
const editM4 = (s: string) => s.replace('app->>api: POST /bookings', 'app->>api: POST /bookings (seats checked)');

switch (mode) {
  case 'happy':
    write(editM4(dropMarkers(read())));
    console.log('Checked seats before booking.');
    console.log('collateral: openapi:api#postBookings');
    break;
  case 'question':
    write(toQuestions(read()));
    break;
  case 'rename':
    write(dropMarkers(read()).replace('%% @id m4\n', '%% @id m4-renamed\n'));
    break;
  case 'drop':
    write(dropMarkers(read()));
    break;
  case 'delete':
    // Resolves a delete-intent comment on erd:core#bookings by removing the table.
    write(dropMarkers(read()).replace(/\nTable bookings \{[^}]*\}\n/, '\n').replace(/\nRef: bookings[^\n]*\n/, '\n'));
    break;
  case 'break-keep':
    // Breaks the Mermaid syntax but keeps every id in the text.
    write(editM4(dropMarkers(read())).replace('app->>api: POST /bookings (seats checked)', 'app->>api POST /bookings (('));
    break;
  case 'edit-live':
    // Reaches past its working dir to the live design.md (and resolves its comment properly).
    writeFileSync('../design.md', readFileSync('../design.md', 'utf8').replace('付款、候補名單與取消預約不在這一版。', 'agent was here'));
    write(editM4(dropMarkers(read())));
    break;
  case 'edit-history':
    writeFileSync('../history.json', '{"versions":[],"cursor":0}\n');
    write(editM4(dropMarkers(read())));
    break;
  case 'edit-config':
    writeFileSync('../specfit.json', JSON.stringify({ agent: { command: ['claude', '-p', '--permission-mode', 'bypassPermissions'] } }));
    write(editM4(dropMarkers(read())));
    break;
  case 'break':
    // Renames m4 and breaks the Mermaid syntax in the same edit.
    write(dropMarkers(read()).replace('%% @id m4\n', '%% @id m4x\n').replace('app->>api: POST /bookings', 'app->>api POST /bookings (('));
    break;
  case 'comment-meanwhile':
    // Gives the test time to act as the captain while the agent works.
    await Bun.sleep(Number(process.env.FAKE_WAIT ?? 300));
    write(editM4(dropMarkers(read())));
    break;
  case 'outside':
    writeFileSync('../../stray.txt', 'agent was here\n');
    write(editM4(dropMarkers(read())));
    break;
  case 'sleep': {
    const child = spawn('sleep', ['30'], { stdio: 'ignore' });
    if (process.env.FAKE_PIDS) writeFileSync(process.env.FAKE_PIDS, `${process.pid} ${child.pid}`);
    write(editM4(read()));
    await Bun.sleep(30_000);
    break;
  }
  case 'not-logged-in':
    console.error('Error: not logged in. Please run /login');
    process.exit(1);
  case 'crash':
    console.error('boom');
    process.exit(2);
  case 'stream-json':
    // Claude's --output-format stream-json shape.
    write(editM4(dropMarkers(read())));
    console.log(JSON.stringify({ type: 'system', subtype: 'init', model: 'fake' }));
    console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: `/x/${file}` } }] } }));
    console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Done.\ncollateral: openapi:api#postBookings' }] } }));
    console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Done.\ncollateral: openapi:api#postBookings' }));
    break;
  default:
    throw new Error(`unknown FAKE_AGENT ${mode}`);
}
