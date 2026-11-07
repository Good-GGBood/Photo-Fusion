import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { reactive, watch, effectScope } from 'vue';
import { SIDEBAR } from '../src/common/constants.ts';

const source = await readFile(new URL('../src/common/pageViews.js', import.meta.url), 'utf8');
const context = vm.createContext({ JSON, Object, Number, Math });
const module = new vm.SourceTextModule(source, { context });
await module.link(specifier => {
  const exports = specifier === 'vue' ? { watch } : { SIDEBAR };
  return new vm.SyntheticModule(Object.keys(exports), function () {
    for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
  }, { context });
});
await module.evaluate();
const { usePageViewPreferences } = module.namespace;
const plain = value => JSON.parse(JSON.stringify(value));
function fixture(saved) {
  const config = reactive(saved?.config || {
    main: { sidebarIndex: SIDEBAR.PHOTOS },
    settings: { grid: { viewMode: 'filmstrip', style: 2, sizePosition: 0.8, previewPosition: 1 }, mapTheme: 0 },
    search: { fileType: 1, sortType: 2, sortOrder: 1, groupBy: 2 },
    content: { filmStripPaneHeight: 180 },
    rightPanel: { show: true, mode: 'info', width: 360 },
  });
  const views = reactive(saved?.views || { version: 1, defaults: null, pages: {} });
  const library = reactive({ activePane: 'main' });
  const scope = effectScope();
  scope.run(() => usePageViewPreferences(config, library, views));
  return { config, views, library, scope, go(index) { config.main.sidebarIndex = index; } };
}

test('page layouts, thumbnail size, query controls and panels restore independently after restart', () => {
  const f = fixture();
  f.go(SIDEBAR.ALBUM);
  assert.equal(f.config.settings.grid.viewMode, 'grid');
  assert.equal(f.config.search.fileType, 0);
  f.config.settings.grid.style = 0;
  f.config.settings.grid.sizePosition = 0.2;
  f.config.search.sortType = 1;
  f.config.rightPanel.mode = 'dedup';
  f.config.rightPanel.show = true;
  f.go(SIDEBAR.PHOTOS);
  assert.equal(f.config.settings.grid.viewMode, 'filmstrip');
  assert.equal(f.config.settings.grid.style, 2);
  assert.equal(f.config.settings.grid.sizePosition, 0.8);
  assert.equal(f.config.search.fileType, 1);
  assert.equal(f.config.search.sortType, 2);
  assert.equal(f.config.rightPanel.mode, 'info');
  const saved = { config: plain(f.config), views: plain(f.views) }; f.scope.stop();
  const restored = fixture(saved);
  restored.go(SIDEBAR.ALBUM);
  assert.equal(restored.config.settings.grid.style, 0);
  assert.equal(restored.config.settings.grid.sizePosition, 0.2);
  assert.equal(restored.config.search.sortType, 1);
  assert.equal(restored.config.rightPanel.mode, 'dedup');
  assert.equal(restored.config.rightPanel.show, true);
  restored.scope.stop();
});

test('location stays on map and ignores hidden filters and panel toggles without changing other pages', () => {
  const f = fixture();
  const photos = plain(f.views.pages.photos);
  f.go(SIDEBAR.LOCATION);
  assert.equal(f.config.settings.grid.viewMode, 'map');
  assert.equal(f.config.search.fileType, 0);
  assert.equal(f.config.search.groupBy, 0);
  assert.equal(f.config.rightPanel.show, false);
  f.config.settings.grid.viewMode = 'filmstrip';
  f.config.search.fileType = 4;
  f.config.rightPanel.show = true;
  assert.equal(f.config.settings.grid.viewMode, 'map');
  assert.equal(f.config.search.fileType, 0);
  assert.equal(f.config.rightPanel.show, false);
  assert.deepEqual(plain(f.views.pages.photos), photos);
  f.go(SIDEBAR.PHOTOS);
  assert.equal(f.config.settings.grid.viewMode, 'filmstrip');
  assert.equal(f.config.search.fileType, 1);
  f.scope.stop();
});

test('library and organizer query aliases share their page while search, calendar and collections do not', () => {
  const f = fixture();
  f.go(SIDEBAR.LIBRARY); f.config.settings.grid.style = 1;
  f.go(SIDEBAR.ALBUM); assert.equal(f.config.settings.grid.style, 1);
  f.go(SIDEBAR.TAG); f.config.settings.grid.viewMode = 'map';
  f.go(SIDEBAR.SMART_ALBUM); assert.equal(f.config.settings.grid.viewMode, 'map');
  f.go(SIDEBAR.SEARCH); assert.equal(f.config.settings.grid.viewMode, 'grid');
  f.config.settings.grid.style = 3;
  f.go(SIDEBAR.CALENDAR); f.config.settings.grid.style = 0;
  f.library.activePane = 'collection'; f.config.settings.grid.viewMode = 'filmstrip';
  f.library.activePane = 'main'; assert.equal(f.config.settings.grid.style, 0);
  assert.equal(f.config.settings.grid.viewMode, 'grid');
  f.go(SIDEBAR.SEARCH); assert.equal(f.config.settings.grid.style, 3);
  f.scope.stop();
});

test('invalid stored layout values fall back without discarding other saved page choices', () => {
  const f = fixture();
  const saved = { config: plain(f.config), views: plain(f.views) }; f.scope.stop();
  saved.views.pages.calendar = { grid: { viewMode: 'invalid', style: 99, sizePosition: 8 } };
  const r = fixture(saved); r.go(SIDEBAR.CALENDAR);
  assert.equal(r.config.settings.grid.viewMode, 'grid');
  assert.equal(r.config.settings.grid.style, 2);
  assert.equal(r.config.settings.grid.sizePosition, 1);
  r.go(SIDEBAR.PHOTOS); assert.equal(r.config.settings.grid.viewMode, 'filmstrip');
  r.scope.stop();
});
