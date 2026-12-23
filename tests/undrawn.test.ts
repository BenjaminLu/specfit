// What keeps a view from being drawn is told to the agent (src/check.ts undrawn): in the message, and after an edit.
import { expect, test } from 'bun:test';
import { chatMessage } from '../src/chat.ts';
import { undrawn } from '../src/check.ts';
import { parseDoc } from '../src/parse/doc.ts';

const MERMAID = '# T\n\n```erd id=refund-data\nerDiagram\n  a ||--o{ b : has\n```\n';
const DBML = '# T\n\n```erd id=refund-data\nTable a {\n  id int [pk]\n}\n```\n';
const SEQ = '\n```sequence id=s\nsequenceDiagram\n  participant a as A\n  participant b as B\n  %% @id m\n  %% @api POST /x\n  a->>b: go\n```\n';
const API = '\n```openapi id=api\nopenapi: 3.1.0\ninfo: { title: T, version: "1" }\npaths:\n  /x:\n    post:\n      operationId: x\n      responses: {}\n```\n';

test('a Mermaid erDiagram in an erd block is named as one', () => {
  expect(undrawn(parseDoc(MERMAID)).map(s => JSON.parse(s))).toEqual([{ block: 'erd:refund-data', line: 1, error: expect.stringContaining('Mermaid erDiagram') }]);
  expect(undrawn(parseDoc(DBML))).toEqual([]);
});

test('API calls with no openapi block are named; with one, or without calls, nothing is', () => {
  expect(undrawn(parseDoc(DBML + SEQ)).map(s => JSON.parse(s))).toEqual([{ view: 'API', error: expect.any(String), calls: ['POST /x'] }]);
  expect(undrawn(parseDoc(DBML + SEQ + API))).toEqual([]);
});

test('the chat message carries them only when there are any', () => {
  const ask = (md: string) =>
    chatMessage({ text: 'hi', view: 'er', conversation: 'c' }, { md, doc: parseDoc(md), version: 1 } as never, 'en', { turns: [], turnsAre: '', designIs: null });
  expect(ask(MERMAID)).toMatch(/<undrawn-\w+>\n\{"block":"erd:refund-data"/);
  expect(ask(DBML)).not.toContain('undrawn');
});
