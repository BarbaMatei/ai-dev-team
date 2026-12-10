import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (plugin) =>
  fs.readFileSync(path.join(root, 'plugins', plugin, 'scripts', 'lib', 'summary.mjs'), 'utf8').replace(/\r\n/g, '\n');

test('review keeps a byte-equal copy of the guardrails summary parser', () => {
  assert.equal(read('review'), read('guardrails'));
});
