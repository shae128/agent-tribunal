import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

process.env.TODO_FILE = join(mkdtempSync(join(tmpdir(), 'todo-')), 't.json');
const { add, complete, load } = await import('../src/store.js');

test('add and complete', () => {
  const id = add('milk');
  complete(id);
  assert.equal(load()[0].done, true);
});
