// The options of a block: what the filter writes into the page, and what it
// says about values that it cannot use. Needs Quarto (see
// tests/support/render.mjs), some tests also Playwright (see
// tests/support/browser.mjs); skipped without them.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { loadPlaywright, staticFiles } from './support/browser.mjs';
import { cleanup, findQuarto, renderProject } from './support/render.mjs';

const quarto = findQuarto();
const skip = quarto ? false : 'Quarto not found (set QUARTO or put quarto on the PATH)';

const BOARD = 'var board = JXG.JSXGraph.initBoard(BOARDID, {boundingbox: [-5, 5, 5, -5]});';
const playwright = await loadPlaywright();
const skipBrowser = skip || (playwright ? false : 'Playwright not found (npm install playwright, or set JXG_TEST_PLAYWRIGHT)');
const browsers = (process.env.JXG_TEST_BROWSERS || 'chromium').split(',');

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

// Opens the rendered page and returns what fn gives in each frame, and the iframe elements
async function inFrames(t, r, name, fn) {
  const options = name === 'chromium' && process.env.CHROMIUM_EXECUTABLE ? { executablePath: process.env.CHROMIUM_EXECUTABLE } : {};
  const browser = await playwright[name].launch(options);
  t.after(() => browser.close());
  const page = await browser.newPage();
  // Over HTTP, since a local file gave a page without frames in an older WebKit
  const server = createServer(staticFiles('/', r.dir)).listen(0, '127.0.0.1');
  t.after(() => { server.close(); server.closeAllConnections(); });
  await once(server, 'listening');
  await page.goto('http://127.0.0.1:' + server.address().port + '/a.html');
  const elements = await page.$$('iframe');
  const inside = await Promise.all(elements.map(async (e) => {
    const frame = await e.contentFrame();
    // The page can be loaded before the board in its frame is made
    await frame.waitForFunction(() => window.JXG && Object.keys(JXG.boards).length);
    return frame.evaluate(fn);
  }));
  return { elements, inside };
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
  const r = render(t, ['height: 300'], [{ attrs: 'width="40" height="20" unit="%"' }, { attrs: 'width="480" height="" aspect_ratio="16/9"' },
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

const POINT = "\nboard.create('point', [1, 1]);";
for (const name of browsers) {
  test('script tags in the code and quotes in the options do not break the board in ' + name, { skip: skipBrowser }, async (t) => {
    const r = render(t, ['src_mjx: ""'], [
      { code: BOARD + "\nboard.create('text', [0, 0, 'a </script> b </SCRIPT > c']);" },
      { code: BOARD + '\n// before: <!-- <script src="x.js">' + POINT },
      // Comment lines of old pages, which hid the code from browsers without scripts
      { code: '<!--\n' + BOARD + POINT },
      { code: '<!--\n' + BOARD + "\nwindow.tag = '<script>';" + POINT + '\n//-->' },
      { attrs: `style='background: url("x.png"); margin: 7px' class='a"b' iframe_id='c"d'` }
    ]);
    const { elements, inside } = await inFrames(t, r, name, () => Object.values(JXG.boards)
      .flatMap((b) => b.objectsList.map((o) => o.elType === 'text' ? o.plaintext : o.elType)));
    assert.ok(inside[0].includes('a </script> b </SCRIPT > c'), 'text of the first board: ' + inside[0]);
    for (const i of [1, 2, 3]) assert.ok(inside[i].includes('point'), 'point of board ' + (i + 1));
    const frame = await elements[4].evaluate((e) => [e.style.margin, e.className, e.id]);
    assert.deepEqual(frame, ['7px', 'a"b', 'c"d']);
  });
}

test('quotes in the style leave the script of the static export intact', { skip }, (t) => {
  const r = renderProject({ quarto, files: { 'a.qmd': '---\nfilters: [jsxgraph]\n---\n\n```{.jsxgraph out="svg" style=\'background: url("x.png")\'}\n' + BOARD + '\n```\n' }, doc: 'a.qmd' });
  t.after(() => cleanup(r.dir));
  // Only the syntax is checked, so the test needs no browser
  const folder = join(r.dir, '.temp_jsxgraph');
  const scripts = readdirSync(folder).filter((name) => name.endsWith('.mjs'));
  assert.equal(scripts.length, 1);
  const check = spawnSync(process.execPath, ['--check', join(folder, scripts[0])], { encoding: 'utf8' });
  assert.equal(check.status, 0, check.stderr);
});

for (const name of browsers) {
  test("initBoard('BOARDID') makes a board also without options in " + name, { skip: skipBrowser }, async (t) => {
    const own = "document.body.insertAdjacentHTML('beforeend', '<div id=\"own\" style=\"width:100px;height:100px\"></div>');\n";
    const r = render(t, ['src_mjx: ""'], [
      { code: "JXG.JSXGraph.initBoard('BOARDID');" }, { code: 'JXG.JSXGraph.initBoard( "BOARDID" );' }, { code: 'JXG.JSXGraph.initBoard(BOARDID);' },
      // A container that the code makes itself keeps its id
      { code: own + "JXG.JSXGraph.initBoard('own');" }
    ]);
    const { inside } = await inFrames(t, r, name, () => Object.values(JXG.boards).map((b) => b.container === window.BOARDID ? 'BOARDID' : b.container));
    assert.deepEqual(inside, [['BOARDID'], ['BOARDID'], ['BOARDID'], ['own']]);
  });
}
