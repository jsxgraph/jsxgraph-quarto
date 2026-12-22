import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {loadPlaywright} from './support/browser.mjs';
const root=new URL('../_extensions/jsxgraph/',import.meta.url);
const receipt=JSON.parse(readFileSync(new URL('upstream-runtime.json',root)));
const lua=readFileSync(new URL('lua/jsxgraph.lua',root),'utf8');
// The extension's keepaspectratio code, as the bridge script runs it.
const keepView=lua.slice(lua.indexOf('  function fit(box, width, height)'),lua.indexOf('  JXG.QuartoAssessment = {'));
test('bundled runtime files match the released package record',()=>{
 assert.equal(receipt.runtimeVersion,'1.14.4');
 for(const [name,sha] of Object.entries(receipt.files))assert.equal(createHash('sha256').update(readFileSync(new URL(name,root))).digest('hex'),sha);
});
const playwright=await loadPlaywright();
async function open(name){
 return playwright[name].launch({headless:true,...(name==='chromium' && process.env.CHROMIUM_EXECUTABLE ? {executablePath:process.env.CHROMIUM_EXECUTABLE}:{})});
}
for(const name of (process.env.JXG_TEST_BROWSERS || 'chromium').split(',')) {
 test('JSXGraph alone keeps a hidden board\'s view and explicit units in '+name,{skip:!playwright && 'Playwright unavailable'},async()=>{
  const browser=await open(name);
  try{
   const page=await browser.newPage();
   await page.setContent('<div id="visible" style="width:400px;height:200px"></div><div id="holder" style="display:none;width:400px"><div id="hidden" style="width:100%;height:200px"></div><div id="units" style="width:100%;height:200px"></div></div>');
   await page.addScriptTag({path:fileURLToPath(new URL('resources/js/jsxgraphcore.js',root))});
   const expected=await page.evaluate(()=>{
    const options={boundingbox:[-5,5,5,-5],axis:false,keepaspectratio:false,showCopyright:false,showNavigation:false};
    window.control=JXG.JSXGraph.initBoard('visible',options);control.setBoundingBox([0,10,10,0],false);
    window.hiddenBoard=JXG.JSXGraph.initBoard('hidden',options);hiddenBoard.setBoundingBox([0,10,10,0],false);
    window.unitsBoard=JXG.JSXGraph.initBoard('units',{originX:50,originY:250,unitX:40,unitY:20,axis:false,showCopyright:false,showNavigation:false});
    return {version:JXG.version,bbox:control.getBoundingBox()};
   });
   assert.equal(expected.version,receipt.runtimeVersion);
   await page.evaluate(()=>{document.querySelector('#holder').style.display='';});
   await page.waitForFunction(()=>hiddenBoard.canvasWidth>0 && unitsBoard.canvasWidth>0);
   const actual=await page.evaluate(()=>({bbox:hiddenBoard.getBoundingBox(),units:[unitsBoard.unitX,unitsBoard.unitY],origin:unitsBoard.origin.scrCoords.slice(1)}));
   assert.deepEqual(actual.bbox,expected.bbox);assert.deepEqual(actual.units,[40,20]);assert.deepEqual(actual.origin,[50,250]);
  }finally{await browser.close();}
 });
 for (const pan of [false, true]) {
  test((pan ? 'a panned view survives' : 'the requested view survives') + ' the first resize before observer delivery in ' + name,
    {skip:!playwright && 'Playwright unavailable'}, async () => {
    const browser = await open(name);
    try {
      const page = await browser.newPage();
      await page.setContent('<div id="box" style="width:600px;height:200px"></div>');
      await page.addScriptTag({path:fileURLToPath(new URL('resources/js/jsxgraphcore.js',root))});
      await page.addScriptTag({content:keepView});
      // Run in a single task. initBoard sets canvasWidth immediately, but the
      // first ResizeObserver measurement may already see the narrower width.
      const result = await page.evaluate(pan => {
        const requested = [0, 6, 14, 0];
        const b = JXG.JSXGraph.initBoard('box', {
          boundingbox: requested, keepaspectratio:true, axis:false, showCopyright:false, showNavigation:false
        });
        if (pan) b.moveOrigin(b.origin.scrCoords[1] + 100, b.origin.scrCoords[2] + 50);
        const start = b.getBoundingBox();
        const resize = width => {
          b.containerObj.style.width = width + 'px';
          b.updateContainerDims(width, 200);
          return b.getBoundingBox();
        };
        return {start, target:pan ? start : requested, narrow:resize(273), wide:resize(600)};
      }, pan);
      const {start, target, narrow, wide} = result;
      if (pan) assert.ok(start[0] < -4 && start[1] > 7, 'the pan moved both axes');
      assert.ok(narrow[0] <= target[0] + 1e-8 && narrow[1] >= target[1] - 1e-8 &&
          narrow[2] >= target[2] - 1e-8 && narrow[3] <= target[3] + 1e-8, 'whole view on first resize: ' + narrow);
      assert.ok(wide.every((v, i) => Math.abs(v - start[i]) < 1e-8), 'same view after widening: ' + wide);
    } finally {
      await browser.close();
    }
  });
 }
 // Once the first measurement has been delivered, the core fits the whole
 // requested box on its own. Both paths should agree on this settled case.
 test('a narrowed keepaspectratio board shows its whole box, with JSXGraph alone and with the extension\'s code in '+name,{skip:!playwright && 'Playwright unavailable'},async()=>{
  const browser=await open(name);
  try{
   const result={};
   for(const wrapped of [false,true]){
    const page=await browser.newPage();
    await page.setContent('<div id="outer" style="width:600px"><div id="box" style="width:100%;height:150px"></div></div>');
    await page.addScriptTag({path:fileURLToPath(new URL('resources/js/jsxgraphcore.js',root))});
    if(wrapped)await page.addScriptTag({content:keepView});
    await page.evaluate(()=>{window.board=JXG.JSXGraph.initBoard('box',{boundingbox:[0,6,14,0],keepaspectratio:true,axis:false,showCopyright:false,showNavigation:false});});
    await page.waitForTimeout(100);// a resize within milliseconds of initBoard is not handled reliably by JSXGraph 1.14.4
    await page.evaluate(()=>{document.querySelector('#outer').style.width='273px';});
    await page.waitForFunction(()=>board.canvasWidth===273);
    await page.waitForTimeout(100);
    result[wrapped]=await page.evaluate(()=>board.getBoundingBox());
    await page.close();
   }
   const whole=(box)=>box[0]<=1e-9 && box[1]>=6-1e-9 && box[2]>=14-1e-9 && box[3]<=1e-9;
   assert.ok(whole(result[false]),'JSXGraph alone shows the whole box: '+result[false]);
   assert.ok(whole(result[true]),'with the extension the whole box is shown: '+result[true]);
  }finally{await browser.close();}
 });
 test('the home button shows the whole box of a narrowed keepaspectratio board only with the extension\'s code in '+name,{skip:!playwright && 'Playwright unavailable'},async()=>{
  const browser=await open(name);
  try{
   const result={};
   for(const wrapped of [false,true]){
    const page=await browser.newPage();
    await page.setContent('<div id="outer" style="width:600px"><div id="box" style="width:100%;height:150px"></div></div>');
    await page.addScriptTag({path:fileURLToPath(new URL('resources/js/jsxgraphcore.js',root))});
    if(wrapped)await page.addScriptTag({content:keepView});
    await page.evaluate(()=>{window.board=JXG.JSXGraph.initBoard('box',{boundingbox:[0,6,14,0],keepaspectratio:true,axis:false,showCopyright:false,showNavigation:true,showZoom:true});});
    await page.waitForTimeout(100);// a resize within milliseconds of initBoard is not handled reliably by JSXGraph 1.14.4
    await page.evaluate(()=>{document.querySelector('#outer').style.width='273px';});
    await page.waitForFunction(()=>board.canvasWidth===273);
    await page.waitForTimeout(100);
    await page.evaluate(()=>{board.zoomIn();board.zoomIn();});
    await page.click('#box_navigation_100');
    result[wrapped]=await page.evaluate(()=>({box:board.getBoundingBox(),zoom:[board.zoomX,board.zoomY]}));
    await page.close();
   }
   const whole=(box)=>box[0]<=1e-9 && box[1]>=6-1e-9 && box[2]>=14-1e-9 && box[3]<=1e-9;
   assert.ok(!whole(result[false].box),'JSXGraph alone crops the sides: '+result[false].box);
   assert.ok(whole(result[true].box),'with the extension the whole box is shown: '+result[true].box);
   assert.deepEqual(result[true].zoom,[1,1]);
  }finally{await browser.close();}
 });
}
