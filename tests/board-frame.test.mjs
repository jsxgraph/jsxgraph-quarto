// The frame of a board in the page, in real browsers. Needs Quarto (see
// tests/support/render.mjs) and Playwright (see tests/support/browser.mjs);
// skipped without them.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { inflateRawSync } from 'node:zlib';
import { loadPlaywright, staticFiles } from './support/browser.mjs';
import { cleanup, findQuarto, renderProject } from './support/render.mjs';

const quarto = findQuarto();
const playwright = await loadPlaywright();
const skip = !quarto ? 'Quarto not found (set QUARTO or put quarto on the PATH)' :
  !playwright ? 'Playwright not found (npm install playwright, or set JXG_TEST_PLAYWRIGHT)' : false;
const browsers = (process.env.JXG_TEST_BROWSERS || 'chromium').split(',');

// A document whose boards need no network
const head = ['---', 'title: t', 'filters: [jsxgraph]', 'jsxgraph:', '  src_jxg: bundled', '  src_css: bundled', '  src_mjx: ""', '---', ''].join('\n');
const board = (attrs = '', options = '', more = '') => '\n```{.jsxgraph ' + attrs + '}\n' +
  'var board = JXG.JSXGraph.initBoard(BOARDID, {boundingbox: [-5, 5, 5, -5]' + options + '});\n' + more + '```\n';

function render(t, text, files = {}) {
  const r = renderProject({ quarto, files: { ...files, 'a.qmd': text }, doc: 'a.qmd' });
  t.after(() => cleanup(r.dir));
  assert.equal(r.status, 0, r.stderr);
  return r;
}

async function open(t, r, name, viewport = { width: 1000, height: 800 }) {
  const options = name === 'chromium' && process.env.CHROMIUM_EXECUTABLE ? { executablePath: process.env.CHROMIUM_EXECUTABLE } : {};
  const browser = await playwright[name].launch(options);
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport });
  // Over HTTP, since a local file gave a page without frames in an older WebKit
  const server = createServer(staticFiles('/', r.dir)).listen(0, '127.0.0.1');
  t.after(() => { server.close(); server.closeAllConnections(); });
  await once(server, 'listening');
  await page.goto('http://127.0.0.1:' + server.address().port + '/a.html');
  return page;
}

for (const name of browsers) {
  test('a board with large local files is drawn, and reloads, in ' + name, { skip }, async (t) => {
    // Chromium does not open a data: URL of more than 2 MiB. The board code
    // has the characters that matter in an attribute.
    const r = render(t, head + board('src_jxg_post="large.js" reload=true', '', "window.text = '<b title=\"x\">&amp;</b>';\n"),
      { 'large.js': 'window.LARGE = true;\n//' + 'x'.repeat(200 * 1024) });
    const page = await open(t, r, name);
    const frame = await (await page.$('iframe')).contentFrame();
    const drawn = () => frame.waitForFunction(() => window.LARGE && window.JXG && Object.keys(JXG.boards).length === 1);
    await drawn();
    assert.equal(await frame.evaluate(() => window.text), '<b title="x">&amp;</b>');
    assert.equal(await frame.evaluate(() => window.origin), 'null', 'the frame has no access to the page');
    await frame.evaluate(() => { window.before = true; Object.values(JXG.boards)[0].reload(); });
    await frame.waitForFunction(() => !window.before);
    await drawn();
  });
}

for (const name of browsers) {
  test('the fullscreen button of a board works in ' + name, { skip }, async (t) => {
    const r = render(t, head + board('', ', showFullscreen: true'));
    const page = await open(t, r, name);
    const frame = await (await page.$('iframe')).contentFrame();
    const state = () => frame.evaluate(() => {
      const b = Object.values(JXG.boards)[0];
      return { size: [b.canvasWidth, b.canvasHeight], view: b.getBoundingBox().map((v) => Math.round(v * 1000) / 1000) };
    });
    // The page can be loaded before the board in its frame is made
    await frame.waitForFunction(() => window.JXG && Object.keys(JXG.boards).length);
    const before = await state();
    await frame.click('[id$="_navigation_button_fullscreen"], .JXG_navigation_button_fullscreen');
    await frame.waitForFunction(() => document.fullscreenElement);
    await frame.evaluate(() => document.exitFullscreen());
    await frame.waitForFunction(() => !document.fullscreenElement);
    await frame.waitForFunction((width) => Object.values(JXG.boards)[0].canvasWidth === width, before.size[0]);
    assert.deepEqual(await state(), before);
  });
}

// The text of one file in a zip archive
function unzip(zip, wanted) {
  let at = zip.readUInt32LE(zip.lastIndexOf('PK\x05\x06') + 16);
  while (zip.readUInt32LE(at) === 0x02014b50) {
    const [name, extra, comment] = [28, 30, 32].map((offset) => zip.readUInt16LE(at + offset));
    if (zip.toString('utf8', at + 46, at + 46 + name) === wanted) {
      const local = zip.readUInt32LE(at + 42);
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + zip.readUInt32LE(at + 20));
      return (zip.readUInt16LE(at + 10) ? inflateRawSync(data) : data).toString();
    }
    at += 46 + name + extra + comment;
  }
}

test('the chapter of an EPUB is well-formed, with and without a class', { skip }, async (t) => {
  const browser = await playwright[browsers[0]].launch(browsers[0] === 'chromium' && process.env.CHROMIUM_EXECUTABLE ?
    { executablePath: process.env.CHROMIUM_EXECUTABLE } : {});
  t.after(() => browser.close());
  const page = await browser.newPage();
  for (const text of [head, head.replace('jsxgraph:\n', 'jsxgraph:\n  class: mine\n')]) {
    const r = renderProject({ quarto, files: { 'a.qmd': text + board() + board('src_jxg_post="large.js"'), 'large.js': '//' + 'x'.repeat(200 * 1024) },
      doc: 'a.qmd', extraArgs: ['--to', 'epub'] });
    t.after(() => cleanup(r.dir));
    assert.equal(r.status, 0, r.stderr);
    const chapter = unzip(readFileSync(join(r.dir, 'a.epub')), 'EPUB/text/ch001.xhtml');
    const { error, classes, sources } = await page.evaluate((xml) => {
      const doc = new DOMParser().parseFromString(xml, 'application/xhtml+xml');
      const frames = [...doc.querySelectorAll('iframe')];
      return { error: doc.querySelector('parsererror')?.textContent, classes: frames.map((f) => f.getAttribute('class')),
        sources: frames.map((f) => f.getAttribute('src')?.slice(0, 5)) };
    }, chapter);
    assert.equal(error, undefined, 'the chapter is not well-formed XML');
    assert.deepEqual(classes, text === head ? [null, null] : ['mine', 'mine']);
    assert.deepEqual(sources, ['data:', 'data:'], 'XML reads the line breaks in srcdoc as spaces');
  }
});
