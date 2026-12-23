import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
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

for (const [name, code, env, diagnostic] of [
  ['a syntax error', 'const value = ;', {}, /SyntaxError/],
  ['a missing browser', '', { PLAYWRIGHT_BROWSERS_PATH: 'missing-browsers' }, /executable doesn't exist/i]
]) {
  test('Quarto fails the static render for ' + name, { skip: missing }, async t => {
    const dir = project(t, { 'board.qmd': documentWithBoard(code) });
    const { status, log } = await render(dir, 'board.qmd', 'html', env);
    assert.match(log, diagnostic);
    assert.ok(status > 0, log);
    assert.doesNotMatch(log, /static board .* done/);
    assert.equal(existsSync(join(dir, 'board.html')), false);
  });
}

// Exercise the real exporter. Exit status alone cannot detect a missing picture.
for (const [format, output, suffix] of [['html', 'board.html', '.svg'], ['latex', 'board.tex', '.pdf']]) {
  test('static ' + format + ' references a rendered board', { skip: missing }, async t => {
    const dir = project(t, { 'board.qmd': documentWithBoard("board.create('point', [1, 1], {name: 'Marker'});") });
    const { status, log } = await render(dir, 'board.qmd', format);
    assert.equal(status, 0, log);
    const folder = join(dir, '.temp_jsxgraph');
    const images = readdirSync(folder).filter(name => name.endsWith(suffix));
    assert.equal(images.length, 1);
    assert.ok(readFileSync(join(dir, output), 'utf8').includes(images[0]));
    const image = readFileSync(join(folder, images[0]));
    if (format === 'html') {
      assert.match(image.toString(), /<svg\b[\s\S]*Marker/);
    } else {
      assert.equal(image.subarray(0, 5).toString(), '%PDF-');
    }
  });
}
