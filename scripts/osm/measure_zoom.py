"""Replay a fixed wheel trace on the bundled album map with a read-only local MBTiles bridge."""

import argparse
import base64
import json
from pathlib import Path
import sqlite3
import subprocess

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
ORIGIN = "https://photofusion.local/"
RENDER_HTML = """
const ts = require("typescript"), fs = require("node:fs");
require.extensions[".ts"] = (mod, path) => {
  const opts = {module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022};
  const {outputText} = ts.transpileModule(fs.readFileSync(path,"utf8"), {compilerOptions:opts});
  mod._compile(outputText, path);
};
const {mapHtml} = require("./src/features/places/map-html.ts");
const pin = {key:"lake",title:"西湖",latitude:30.254,longitude:120.153,ids:["fixture"]};
const colors = {background:"#fff",card:"#fff",text:"#234",brand:"#0568bd",onBrand:"#fff"};
process.stdout.write(mapHtml([pin],colors,"照片",true,true));
"""
INIT = """
window.reads = 0;
window.lifecycle = [];
window.covers = [];
window.selections = [];
window.ReactNativeWebView = {async postMessage(json) {
  const msg = JSON.parse(json);
  if (msg.type === 'cover') {
    covers.push([msg.index, msg.revision]);
    const sample = document.createElement('canvas');
    sample.width = sample.height = 32;
    sample.getContext('2d').fillRect(4,4,24,24);
    window.showPhotoCover(msg.revision,msg.index,sample.toDataURL('image/jpeg').split(',')[1]);
    return;
  }
  if (msg.type === 'select') selections.push(msg.key);
  if (msg.type !== 'atlas') { lifecycle.push(msg.type); return; }
  reads++;
  const data = await window.readTile(msg.z, msg.x, msg.y);
  window.photoMapResult(msg.id, data);
}};
window.transfers = 0;
const draw = CanvasRenderingContext2D.prototype.drawImage;
CanvasRenderingContext2D.prototype.drawImage = function(...args) {
  if (args[0] instanceof ImageBitmap && this.canvas.classList.contains('pf-osm')) transfers++;
  return draw.apply(this,args);
};
const get = HTMLCanvasElement.prototype.getContext;
HTMLCanvasElement.prototype.getContext = function(...args) {
  if (args[0] === 'bitmaprenderer') transfers++;
  return get.apply(this,args);
};
"""
TRACE = """
async () => {
  const frames = [], tasks = [], paints = [];
  const wait = ms => new Promise(resolve=>setTimeout(resolve,ms));
  const map = window.fusionMap;
  const observer = new PerformanceObserver(l => tasks.push(...l.getEntries()));
  observer.observe({entryTypes:['longtask']});
  const changes = new MutationObserver(batch => {
    if (batch.some(m => [...m.addedNodes].some(n => n.matches?.('canvas.pf-osm'))))
      paints.push(performance.now());
  });
  changes.observe(map.getPane("tilePane"),{childList:true});
  let raf, lastInput;
  function frame(t) { frames.push(t); raf=requestAnimationFrame(frame); }
  raf=requestAnimationFrame(frame);
  reads=0;
  const start = performance.now();
  for (const dz of [1,1,1,1,-1,-1,-1,-1,1,1,1,1,-1,-1,1,-1]) {
    lastInput = performance.now();
    map.getContainer().dispatchEvent(new WheelEvent('wheel', {
      clientX:460, clientY:292, deltaY:-120*dz, bubbles:true, cancelable:true
    }));
    await wait(72);
  }
  await wait(1700);
  cancelAnimationFrame(raf);
  tasks.push(...observer.takeRecords());
  observer.disconnect();
  changes.disconnect();
  const canvases = document.querySelectorAll('canvas.pf-osm');
  const rect = canvases[0]?.getBoundingClientRect();
  if (map.getZoom() !== 15 || canvases.length !== 1 || !rect ||
      rect.left > 0 || rect.top > 0 || rect.right < 920 || rect.bottom < 584 ||
      !frames.length || !document.querySelector('.pf-offline').textContent.includes('街道'))
    throw Error('Missing final street view');
  // Keep pixel readback outside the trace. A successful handoff alone does
  // not guarantee visible map content. Also inspect screenshots on Android.
  const sample = document.createElement('canvas');
  sample.width = sample.height = 64;
  const ctx = sample.getContext('2d');
  ctx.drawImage(canvases[0], 0, 0, 64, 64);
  const pixels = ctx.getImageData(0, 0, 64, 64).data;
  if (new Set(new Uint32Array(pixels.buffer)).size < 8)
    throw Error('Blank map surface');
  return {
    inputSpanMs:Math.round(lastInput-start), reads, redraws:paints.length,
    maxRafGapMs:Math.round(Math.max(...frames.slice(1).map((t,i)=>t-frames[i]))),
    longTasks:tasks.length, workerFramesSoFar:transfers,
    finalSwapMs:paints.at(-1)>=lastInput ? Math.round(paints.at(-1)-lastInput) : null
  };
}
"""


COVERAGE = """
async ({point, zoom, reverse, edge}) => {
  const wait = ms => new Promise(resolve=>setTimeout(resolve,ms));
  const map = window.fusionMap, el = map.getContainer();
  map.setView(point, zoom, {animate:false});
  const wheel = deltaY => el.dispatchEvent(new WheelEvent('wheel', {
    clientX:edge ? 60 : 427, clientY:edge ? 85 : 296, deltaY,
    bubbles:true, cancelable:true
  }));
  await wait(2400);
  if (reverse) {
    wheel(-360);
    await wait(1050);
  }
  const before = map.getZoom();
  wheel(360);
  let minFraction = 1;
  const sample = () => {
    const a = el.querySelector('canvas.pf-osm').getBoundingClientRect();
    const b = el.getBoundingClientRect();
    const w = Math.max(0, Math.min(a.right,b.right)-Math.max(a.left,b.left));
    const h = Math.max(0, Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top));
    minFraction = Math.min(minFraction,w*h/(b.width*b.height));
  };
  sample();
  for (let i=0; i<46; i++) {
    await new Promise(requestAnimationFrame);
    sample();
  }
  if (map.getZoom() !== before-3) throw Error('Wheel trace missed a zoom level');
  return {before, after:map.getZoom(), minFraction};
}
"""


def pinch(page):
    """Exercise Leaflet touch handling, not the native Android compositor."""
    page.set_viewport_size({"width": 360, "height": 438})
    page.evaluate("fusionMap.setView([30.254,120.153],13,{animate:false}); void 0")
    page.wait_for_function("fusionMap.getSize().x === 360")
    page.wait_for_selector(".leaflet-control-scale-line")
    page.wait_for_timeout(750)
    cdp = page.context.new_cdp_session(page)

    def touch(action, radius):
        points = [{"x": 180 + sign * radius, "y": 219, "id": sign + 2}
                  for sign in (-1, 1)] if radius else []
        cdp.send("Input.dispatchTouchEvent", {"type": "touch" + action, "touchPoints": points})
        page.evaluate("() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))")

    for direction, level in (("in", 15), ("out", 13)):
        spans = [34, 46, 58, 73, 88, 105, 120, 136]
        if direction == "out":
            spans.reverse()
        page.evaluate("""() => {
          const scale = document.querySelector('.leaflet-control-scale-line');
          window.scaleWrites = 0;
          window.scaleObserver = new MutationObserver(() => scaleWrites++);
          scaleObserver.observe(scale, {childList:true, attributes:true, subtree:true});
        }""")
        touch("Start", spans[0])
        for radius in spans[1:]:
            touch("Move", radius)
            if not page.evaluate("""() => {
                const nodes = document.querySelectorAll('canvas.pf-osm');
                return !scaleWrites && nodes.length === 1 && nodes[0].checkVisibility();
            }"""):
                raise RuntimeError("Scale was rewritten or map was hidden mid-pinch")
        moving = page.evaluate("fusionMap.getZoom()")
        touch("End", 0)
        page.wait_for_function("scaleWrites > 0")
        page.evaluate("scaleObserver.disconnect()")
        result = page.evaluate("""() => ({
            level: fusionMap.getZoom(),
            drift: fusionMap.latLngToContainerPoint([30.254,120.153]).distanceTo(L.point(180,219)),
            updates: scaleWrites
        })""")
        print(json.dumps(dict(pinch=direction, moving=moving, **result)), flush=True)
        if abs(moving - level) > 0.1 or result["level"] != level or result["drift"] > 3:
            raise RuntimeError("Pinch motion or final photo position changed")
        page.wait_for_timeout(450)
    cdp.detach()


def run(db, channel, fallback, coverage, touch=False):
    def tile(z, x, y):
        row = db.execute(
            "SELECT tile_data FROM tiles WHERE zoom_level=? AND tile_column=? AND tile_row=?",
            (z, x, (1 << z) - y - 1),
        ).fetchone()
        return base64.b64encode(row[0]).decode("ascii") if row else ""

    html = subprocess.check_output(
        ["node", "-e", RENDER_HTML], cwd=ROOT / "mobile-client/apps/mobile"
    )
    errors = []

    def local_only(route):
        if route.request.url == ORIGIN:
            route.fulfill(content_type="text/html; charset=utf-8", body=html)
        else:
            errors.append("Unexpected network request")
            route.abort()

    with sync_playwright() as p:
        browser = p.chromium.launch(channel=channel, headless=True)
        page = browser.new_page(viewport={"width": 920, "height": 584}, has_touch=True,
                                service_workers="block")
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.context.route("**/*", local_only)
        page.expose_function("readTile", tile)
        page.add_init_script(INIT)
        if fallback:
            page.add_init_script("Object.defineProperty(window,'OffscreenCanvas',{value:undefined})")
        page.goto(ORIGIN)
        page.wait_for_selector("canvas.pf-osm")
        for city, point in (("Hangzhou", [30.254, 120.153]), ("Shanghai", [31.226, 121.476])):
            for mode in ("first", "repeat"):
                page.evaluate("c=>{fusionMap.setView(c,13,{animate:false})}", point)
                page.wait_for_timeout(2300 if mode == "first" else 600)
                result = page.evaluate(TRACE)
                print(json.dumps(dict(city=city, mode=mode, **result)), flush=True)
                if errors:
                    raise RuntimeError(errors)
        if coverage:
            page.set_viewport_size({"width": 780, "height": 480})
            for title, point, z in (("reverse", [24.88, 107.1], 6),
                                    ("first", [30.254, 120.153], 13),
                                    ("edge", [31.226, 121.476], 14)):
                result = page.evaluate(COVERAGE, dict(point=point, zoom=z, reverse=title == "reverse",
                                                       edge=title == "edge"))
                print(json.dumps(dict(zoomOut=title, **result)), flush=True)
                if errors or result["minFraction"] < 0.999:
                    raise RuntimeError(errors or "Zoom-out left part of the viewport uncovered")
        if touch:
            pinch(page)
            if errors:
                raise RuntimeError(errors)
        # Reopen in a hidden tab and deliver multiple GPS pages before the
        # first layout. A resize must paint a real map, not only a ready event.
        html = html.replace(b'<div id="map"', b'<div style="display:none" id="map"')
        page.reload()
        if not page.evaluate("lifecycle.includes('ready')"):
            raise RuntimeError("Missing bridge readiness")
        page.evaluate("""() => {
          const root = document.querySelector('#map');
          if (lifecycle.includes('painted')) throw Error("Paint signalled without layout");
          window.instance = fusionMap;
          window.fixture = {key:'a', latitude:30.254, longitude:120.153, count:1};
          updatePhotoGroups([fixture, {...fixture,key:'b',latitude:30.26}]);
          root.style.display = 'block';
          resumePhotoMap();
        }""")
        page.wait_for_selector("canvas.pf-osm")
        if not page.evaluate("lifecycle.includes('painted')"):
            raise RuntimeError("Missing first frame acknowledgement")
        if page.locator(".leaflet-control-zoom:visible, .leaflet-control-attribution:visible, .pf-offline:visible").count():
            raise RuntimeError("Unexpected mobile overlays")
        page.evaluate("""() => {
          const map = fusionMap;
          if (Math.abs(map.getCenter().lat - 30.254) > .0001 || map.getZoom() !== 15)
            throw Error('Expected close-up of newest location on reveal');
          covers.length = 0;
          updatePhotoGroups([{...fixture, count:89}, {...fixture, key:'b', latitude:30.2541, count:4},
            {...fixture, key:'far', latitude:31.2, longitude:121.4}], 8);
        }""")
        page.wait_for_selector('.fusion-pin img.loaded[data-version="8"]', timeout=5000)
        page.evaluate("""() => {
          const pin = document.querySelector('.fusion-pin');
          if (pin.offsetWidth !== 58 || pin.offsetHeight !== 58 || pin.textContent !== '93'
              || pin.querySelector('img').dataset.photo !== '0'
              || JSON.stringify(covers.filter(item => item[1] === 8)) !== '[[0,8]]')
            throw Error('Incorrect photo cluster or loaded an offscreen cover');
          updatePhotoGroups([{...fixture,latitude:30.26}], 9);
          showPhotoCover(8, 0, 'stale');
        }""")
        page.wait_for_selector('.fusion-pin img.loaded[data-version="9"]', timeout=5000)
        page.locator(".fusion-pin").click()
        page.evaluate("""() => {
          const map = fusionMap;
          if (Math.abs(map.getCenter().lat - 30.26) > .0001 || document.querySelector('.fusion-pin span')
              || selections.join() !== 'a')
            throw Error('Newer GPS fix, single photo or selection failed');
          map.setView([30.25,120.15], 12, {animate:false});
          const center = map.getCenter();
          updatePhotoGroups([{...fixture,latitude:31.2,longitude:121.4}]);
          resumePhotoMap();
          // Leaflet converts coordinates back from integral CSS pixels on resize.
          const anchor = map.latLngToContainerPoint(center);
          if (instance !== fusionMap || map.getZoom() !== 12 || !anchor.equals(map.getSize().divideBy(2)))
            throw Error('GPS update moved camera or replaced map');
          document.querySelector('.pf-offline').click();
        }""")
        page.wait_for_selector(".pf-atlas-panel:visible")
        if errors:
            raise RuntimeError(errors)
        print("Hidden startup, incremental pins, resume and offline manager passed", flush=True)
        browser.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, help="Full Photo Fusion China MBTiles file")
    parser.add_argument("--channel", default="msedge", help="Playwright Chromium channel")
    parser.add_argument("--fallback", action="store_true", help="Disable OffscreenCanvas")
    parser.add_argument("--coverage", action="store_true", help="Check zoom-out after idle warm-up")
    parser.add_argument("--touch", action="store_true", help="Check pinch motion and scale updates")
    args = parser.parse_args()
    if args.coverage and args.fallback:
        parser.error("Overview warm-up requires a working OffscreenCanvas worker")
    database = sqlite3.connect(args.archive.resolve(strict=True).as_uri() + "?mode=ro", uri=True)
    try:
        run(database, args.channel, args.fallback, args.coverage, args.touch)
    finally:
        database.close()
