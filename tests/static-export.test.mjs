import test from 'node:test';
import assert from 'node:assert/strict';
import { documentWithBoard, missing, project, render } from './support/static.mjs';

for (const [name, source, diagnostic] of [
  ['an exception in board code', documentWithBoard('missingFunction();'), /ReferenceError: missingFunction/],
  ['an unreachable core', documentWithBoard('', { core: 'http://127.0.0.1:9/core.js' }), /127\.0\.0\.1:9/]
]) {
  test('the Node exporter terminates after ' + name, { skip: missing }, async t => {
    const dir = project(t, { 'board.qmd': source });
    const { log } = await render(dir);
    assert.match(log, diagnostic);
    assert.match(log, /Node\.js execution failed/);
  });
}
