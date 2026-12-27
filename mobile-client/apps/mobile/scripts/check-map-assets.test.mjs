import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { appRoot, checkMapAssets } from "./check-map-assets.mjs";

function fixture(action) {
  const base = path.join(appRoot, "work/map-asset-checks");
  fs.mkdirSync(base, { recursive: true });
  const root = fs.mkdtempSync(path.join(base, "case-"));
  try {
    fs.mkdirSync(path.join(root, "assets"), { recursive: true });
    fs.cpSync(path.join(appRoot, "assets/maps"), path.join(root, "assets/maps"), { recursive: true });
    fs.mkdirSync(path.join(root, "src/features/places"), { recursive: true });
    fs.copyFileSync(path.join(appRoot, "src/features/places/map-assets.generated.ts"), path.join(root, "src/features/places/map-assets.generated.ts"));
    action(root);
  } finally {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(base));
    fs.rmSync(root, { recursive: true });
  }
}
test("pinned map sources and generated strings match", () => {
  assert.deepEqual(checkMapAssets(), { sourceFiles: 8, embeddedAssets: 5 });
});
test("modified vendor bytes or license fail verification", () => {
  for (const name of ["leaflet.js.txt", "LICENSE-markercluster.txt"]) fixture(root => {
    fs.appendFileSync(path.join(root, "assets/maps", name), "\nchanged");
    assert.throws(() => checkMapAssets(root), /digest mismatch/);
  });
});
test("stale generated map source fails verification", () => fixture(root => {
  const file = path.join(root, "src/features/places/map-assets.generated.ts");
  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  lines[1] = 'export const LEAFLET_JS="changed";';
  fs.writeFileSync(file, lines.join("\n"));
  assert.throws(() => checkMapAssets(root), /Generated map source differs/);
}));
test("new untracked scripts cannot hide among vendor inputs", () => fixture(root => {
  fs.writeFileSync(path.join(root, "assets/maps/custom.js"), "var changed=1;");
  assert.throws(() => checkMapAssets(root), /Unexpected map source file/);
}));
test("an unintended library version fails verification", () => fixture(root => {
  const file = path.join(root, "assets/maps/SOURCES.json");
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  manifest.leaflet.version = "2.0.0";
  fs.writeFileSync(file, JSON.stringify(manifest));
  assert.throws(() => checkMapAssets(root));
}));
test("a bundle missing the shared zoom helpers fails verification", () => fixture(root => {
  const file = path.join(root, "src/features/places/map-assets.generated.ts");
  const source = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, source.replace("function atlasWheel(", "function obsoleteWheel("));
  assert.throws(() => checkMapAssets(root), /Missing map implementation: atlasWheel/);
}));
test("a stale map without its worker or frame handoff fails verification", () => fixture(root => {
  const file = path.join(root, "src/features/places/map-assets.generated.ts");
  const source = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, source.replace("function atlasWorker(", "function obsoleteWorker("));
  assert.throws(() => checkMapAssets(root), /Missing map implementation: atlasWorker/);
  fs.writeFileSync(file, source.replace("surface.transferToImageBitmap()", "null"));
  assert.throws(() => checkMapAssets(root), /Missing offline map worker transfer/);
  fs.writeFileSync(file, source.replace("const useBitmapRenderer=false", "const useBitmapRenderer=true"));
  assert.throws(() => checkMapAssets(root), /Missing Android canvas presentation/);
}));
