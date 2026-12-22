import test from 'node:test';
import assert from 'node:assert/strict';
import { startFailure } from '../server/health.js';

// What `codex --version` printed on 2026-11-04 after a update replaced simdjson under node.
test('a crash keeps the error line, not the stack or the version footer', () => {
  const crash = `node:internal/modules/cjs/loader:1228\n  throw err;\n  ^\n\nError: Cannot find module '/x/cli.js'\n    at Module._resolveFilename (node:internal/modules/cjs/loader:1225:15)\n\nNode.js v26.13.0`;
  assert.equal(startFailure(crash), "Error: Cannot find module '/x/cli.js'");
});

test('long and empty output stay readable', () => {
  assert.equal(startFailure(''), 'CLI did not respond');
  assert.equal(startFailure('x'.repeat(500)).length, 160);
  assert.equal(startFailure('\x1b[31mboom\x1b[0m'), 'boom');
});
