import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { loadPlaywright } from './browser.mjs';
import { cleanup, extensionDir, findQuarto } from './render.mjs';

const quarto = findQuarto();
const playwright = await loadPlaywright();
export const missing = !quarto ? 'Quarto unavailable' : !playwright ? 'Playwright unavailable' : false;

export function documentWithBoard(code, { core = join(extensionDir, 'resources/js/jsxgraphcore.js') } = {}) {
  return `---
filters: [jsxgraph]
jsxgraph:
  dom: playwright
  out: svg
  src_jxg: ${JSON.stringify(core)}
  src_mjx: "data:text/javascript,"
  src_css: "data:text/css,"
---

~~~{.jsxgraph width="320" height="240"}
const board = JXG.JSXGraph.initBoard(BOARDID, {boundingbox: [-4, 3, 4, -3]});
${code}
~~~
`;
}

// Keep the generated Node program and its module resolution inside the fixture.
export function project(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'jsxgraph-render-'));
  t.after(() => cleanup(dir));
  cpSync(extensionDir, join(dir, '_extensions/jsxgraph'), { recursive: true });
  mkdirSync(join(dir, 'node_modules'));
  const entry = createRequire(import.meta.url).resolve(process.env.JXG_TEST_PLAYWRIGHT || 'playwright');
  symlinkSync(dirname(entry), join(dir, 'node_modules/playwright'), 'junction');
  for (const [name, source] of Object.entries(files)) writeFileSync(join(dir, name), source);
  return dir;
}

// An exporter stuck with an open browser also blocks Quarto. Bound the whole
// render and stop its process group on timeout, including the Node child.
export function render(dir, doc = 'board.qmd', format = 'html', env = {}) {
  return new Promise((resolve, reject) => {
    const group = process.platform !== 'win32';
    const child = spawn(quarto.exe, ['render', doc, '--to', format], {
      cwd: dir, detached: group, env: { ...process.env, ...env }
    });
    let log = '';
    child.stdout.on('data', data => { log += data; });
    child.stderr.on('data', data => { log += data; });
    const timer = setTimeout(() => {
      if (group) process.kill(-child.pid, 'SIGKILL');
      else child.kill();
      reject(new Error('Static export timed out: ' + log));
    }, 45000);
    child.on('error', reject);
    child.on('close', status => {
      clearTimeout(timer);
      resolve({ status, log });
    });
  });
}
