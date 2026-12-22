import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { cleanup, findQuarto, renderProject } from './support/render.mjs';

const quarto = findQuarto();
const skip = quarto ? false : 'Quarto not found';
const manifest = '_extensions/jsxgraph/upstream-runtime.json';
const read = (file) => readFileSync(new URL('../' + file, import.meta.url));
const record = JSON.parse(read(manifest));

function render(runtimeVersion) {
  const lines = ['---', 'filters: [jsxgraph]', '---', ''];
  for (const attrs of ['', ' src_jxg="https://example.org/a.js" src_css="https://example.org/a.css"',
    ' src_jxg="local" src_css="local"']) {
    lines.push('```{.jsxgraph' + attrs + '}', 'var board = JXG.JSXGraph.initBoard(BOARDID, {});', '```', '');
  }
  return renderProject({ quarto, doc: 'board.qmd', files: {
    'board.qmd': lines.join('\n'),
    [manifest]: JSON.stringify({ ...record, runtimeVersion })
  } });
}

// Change just the pin in the temporary installation. No CDN requests are made.
for (const version of [record.runtimeVersion, '99.8.7']) {
  test('the runtime pin selects both default URLs for ' + version + ' and leaves overrides intact', { skip }, () => {
    const r = render(version);
    try {
      assert.equal(r.status, 0, r.stderr);
      const [defaults, custom, offline] = r.frames.map(f => f.html);
      const cdn = 'https://cdn.jsdelivr.net/npm/jsxgraph@' + version + '/distrib/';
      assert.ok(defaults.includes('<script src="' + cdn + 'jsxgraphcore.js">'));
      assert.ok(defaults.includes('@import url("' + cdn + 'jsxgraph.css")'));
      assert.ok(custom.includes('<script src="https://example.org/a.js">'));
      assert.ok(custom.includes('@import url("https://example.org/a.css")'));
      for (const asset of ['js/jsxgraphcore.js', 'css/jsxgraph.css']) {
        assert.ok(offline.includes(read('_extensions/jsxgraph/resources/' + asset).toString('base64')), asset);
      }
    } finally { cleanup(r.dir); }
  });
}

test('an invalid runtime pin fails the render with the name of the manifest', { skip }, () => {
  const r = render('latest');
  try {
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /upstream-runtime\.json/);
  } finally { cleanup(r.dir); }
});
