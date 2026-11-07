import path from 'node:path';
import {readFile,writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
const root=path.resolve(import.meta.dirname,'..'),work=path.join(root,'work/integration-phase5');
const {chromium}=createRequire(import.meta.url)('playwright');
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
const page=await browser.newPage({viewport:{width:850,height:650}}),messages=[],errors=[];
await page.exposeFunction('__mapMessage',value=>messages.push(JSON.parse(value)));
await page.route('https://tile.openstreetmap.org/**',route=>route.fulfill({body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7S8AAAAASUVORK5CYII=','base64'),contentType:'image/png'}));
page.on('pageerror',e=>errors.push(e.message));
async function load(name){await page.goto('about:blank');await page.evaluate(()=>{window.ReactNativeWebView={postMessage:window.__mapMessage};});await page.setContent(await readFile(path.join(work,name+'.html'),'utf8'));await page.waitForFunction(()=>!!window.fusionMap);}
const checks=[];const passed=x=>{checks.push(x);console.log('PASS '+x);};
try{
 await load('map-light');await page.locator('.leaflet-marker-icon[title="Nanning · 2 photos"]').waitFor();
 await page.locator('.leaflet-marker-icon[title="Nanning · 2 photos"]').click();assert.ok(messages.some(m=>m.type==='select'&&typeof m.key==='string'));passed('Bundled real Leaflet/MarkerCluster renders the shared locations and emits a scoped photo group selection');
 const before=await page.evaluate(()=>window.fusionMap.getZoom());await page.locator('.leaflet-control-zoom-in').click();await page.waitForFunction(z=>window.fusionMap.getZoom()>z,before);passed('Interactive map zoom and standard attribution controls work');
 assert.ok(await page.getByText('OpenStreetMap',{exact:true}).isVisible());
 await page.getByText('OpenStreetMap',{exact:true}).click();assert.ok(messages.some(m=>m.type==='attribution'));
 await load('map-dark');assert.equal(await page.locator('body').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(11, 13, 15)');await page.screenshot({path:path.join(work,'map-dark.png')});passed('Map controls and markers inherit the native dark palette');
 await load('map-xss');assert.equal(await page.evaluate(()=>window.mapInjected),undefined);assert.deepEqual(errors,[]);passed('Location strings cannot inject script into the map document');
 await writeFile(path.join(work,'browser-report.json'),JSON.stringify({passed:true,checks,errors,scope:'Real bundled Leaflet JS/CSS and MarkerCluster in Chromium. Native postMessage is a test bridge and all tile requests are intercepted to a one-pixel fixture; no live OSM tile scraping and no native E2E claim.'},null,2));
}finally{await browser.close();}
