// The options of a block: what the filter writes into the page, and what it
// says about values that it cannot use. Needs Quarto (see
// tests/support/render.mjs); skipped without it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanup, findQuarto, renderProject } from './support/render.mjs';

const quarto = findQuarto();
const skip = quarto ? false : 'Quarto not found (set QUARTO or put quarto on the PATH)';

const BOARD = 'var board = JXG.JSXGraph.initBoard(BOARDID, {boundingbox: [-5, 5, 5, -5]});';

// One document with the given document options and one board for each entry of blocks
function render(t, meta, blocks, front = ['filters: [jsxgraph]']) {
  const text = ['---', 'title: t', ...front, 'jsxgraph:', '  src_jxg: bundled', '  src_css: bundled',
    ...meta.map((line) => '  ' + line), '---', '',
    ...blocks.map(({ attrs = '', code = BOARD }) => '```{.jsxgraph ' + attrs + '}\n' + code + '\n```\n')].join('\n');
  const r = renderProject({ quarto, files: { 'a.qmd': text }, doc: 'a.qmd' });
  t.after(() => cleanup(r.dir));
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.frames.length, blocks.length);
  return r;
}

test('a class of the block is on its frame and replaces the class of the document', { skip }, (t) => {
  const r = render(t, ['class: all'], [{ attrs: 'class="mine wide"' }, { attrs: '.mine' }, {}]);
  assert.deepEqual(r.frames.map((f) => f.element.match(/ class="([^"]*)"/)[1]), ['mine wide', 'mine', 'all']);
  // Quarto marks a block with a class of its own if the lines of code are numbered
  const late = render(t, ['class: all'], [{}], ['filters: [quarto, jsxgraph]', 'format: {html: {code-line-numbers: true}}']);
  assert.match(late.frames[0].element, / class="all"/);
});
