// The frame of a board in the page, in real browsers. Needs Quarto (see
// tests/support/render.mjs) and Playwright (see tests/support/browser.mjs);
// skipped without them.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { loadPlaywright } from './support/browser.mjs';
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
  await page.goto(pathToFileURL(join(r.dir, 'a.html')).href);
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
    const before = await state();
    await frame.click('[id$="_navigation_button_fullscreen"], .JXG_navigation_button_fullscreen');
    await frame.waitForFunction(() => document.fullscreenElement);
    await frame.evaluate(() => document.exitFullscreen());
    await frame.waitForFunction(() => !document.fullscreenElement);
    await frame.waitForFunction((width) => Object.values(JXG.boards)[0].canvasWidth === width, before.size[0]);
    assert.deepEqual(await state(), before);
  });
}
