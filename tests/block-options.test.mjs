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

test('a size that is not a number, or a ratio that cannot be used, is named on the console', { skip }, (t) => {
  const r = render(t, [], [{ attrs: 'width="40%" height="200"' }, { attrs: 'width="300px" height="200px"' },
    { attrs: 'width="480" aspect_ratio="16:9"' }, { attrs: 'width="480" aspect_ratio="0"' }]);
  for (const [name, value] of [['width', '40%'], ['width', '300px'], ['height', '200px'], ['aspect_ratio', '16:9'], ['aspect_ratio', '0']]) {
    assert.ok(r.stderr.includes('option ' + name + ": '" + value + "' "), name + ' ' + value + ': ' + r.stderr);
  }
  assert.match(r.frames[3].element, /width:480px; height:480(\.0)?px/);
});

test('sizes and ratios that can be used, and empty ones, give no message', { skip }, (t) => {
  const r = render(t, ['height: 300'], [{ attrs: 'width="40" height="20" unit="%"' }, { attrs: 'width="480" height="" aspect_ratio=" 16/9 "' },
    { attrs: 'width="480" height="" aspect_ratio="1.5"' }, {}]);
  assert.ok(!r.stderr.includes('JSXGraph: option'), r.stderr);
  const sizes = [/ style="width:40%; aspect-ratio:40\/20;/, / style="width:480px; height:270(\.0)?px;/,
    / style="width:480px; height:320(\.0)?px;/, / style="width:300(\.0)?px; height:300px;/];
  sizes.forEach((size, i) => assert.match(r.frames[i].element, size));
});

test('a src_mjx that is not a URL is named on the console, an empty one is not', { skip }, (t) => {
  const values = ['mathjax.js', '/abs/mathjax.js', 'file:///abs/mathjax.js', '', 'https://example.test/mathjax.js', 'data:text/javascript,'];
  const r = render(t, [], values.map((value) => ({ attrs: 'src_mjx="' + value + '"' })));
  const named = [...r.stderr.matchAll(/option src_mjx: '([^']*)' is not an http/g)].map((m) => m[1]);
  assert.deepEqual(named, values.slice(0, 3));
  assert.deepEqual(r.frames.map((f) => f.html.match(/id="MathJax-script" async src="([^"]*)"/)[1]), values);
});
