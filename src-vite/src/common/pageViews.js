import { watch } from 'vue';
import { SIDEBAR } from './constants';

export function pageViewKey(index, pane = 'main') {
  if (pane === 'collection') return 'collections';
  switch (index) {
    case SIDEBAR.LIBRARY:
    case SIDEBAR.ALBUM: return 'library';
    case SIDEBAR.TAG:
    case SIDEBAR.SMART_ALBUM: return 'organize';
    case SIDEBAR.SEARCH: return 'search';
    case SIDEBAR.CALENDAR: return 'calendar';
    case SIDEBAR.PERSON: return 'people';
    case SIDEBAR.LOCATION: return 'location';
    case SIDEBAR.CAMERA: return 'camera';
    default: return 'photos';
  }
}

const copy = value => JSON.parse(JSON.stringify(value));
const snapshot = config => ({
  grid: { ...config.settings.grid },
  search: Object.fromEntries(['fileType', 'sortType', 'sortOrder', 'groupBy'].map(key => [key, config.search[key]])),
  filmStripPaneHeight: config.content.filmStripPaneHeight,
  mapTheme: config.settings.mapTheme,
  rightPanel: { show: config.rightPanel.show, mode: config.rightPanel.mode },
});

function normalize(value, defaults, key) {
  const result = {
    grid: { ...defaults.grid, ...value?.grid },
    search: { ...defaults.search, ...value?.search },
    filmStripPaneHeight: Number(value?.filmStripPaneHeight) || defaults.filmStripPaneHeight,
    mapTheme: Number(value?.mapTheme) === 1 ? 1 : 0,
    rightPanel: { ...defaults.rightPanel, ...value?.rightPanel },
  };
  if (!['grid', 'filmstrip', 'map'].includes(result.grid.viewMode)) result.grid.viewMode = 'grid';
  if (![0, 1, 2, 3].includes(result.grid.style)) result.grid.style = defaults.grid.style;
  result.grid.sizePosition = Math.min(1, Math.max(0, Number(result.grid.sizePosition) || 0));
  if (key === 'location') {
    result.grid.viewMode = 'map';
    result.search = { fileType: 0, sortType: 0, sortOrder: 0, groupBy: 0 };
    result.rightPanel = { ...result.rightPanel, show: false };
  }
  return copy(result);
}

// Bind the existing grid/query components to the active page's saved preferences.
// Applying before Content mounts keeps all existing layout/query code on one source.
export function usePageViewPreferences(config, library, views) {
  const legacy = snapshot(config);
  if (views.version !== 1 || !views.defaults || !views.pages) {
    Object.assign(views, {
      version: 1,
      defaults: {
        ...copy(legacy),
        grid: { ...legacy.grid, viewMode: 'grid' },
        search: { fileType: 0, sortType: 0, sortOrder: 0, groupBy: 0 },
        rightPanel: { ...legacy.rightPanel, show: false },
      },
      pages: {},
    });
    // Preserve the old shared preference only on the page that was actually open.
    const initialKey = pageViewKey(config.main.sidebarIndex, library.activePane);
    views.pages[initialKey] = normalize(legacy, views.defaults, initialKey);
  }
  let activeKey = null;
  let applying = false;
  function apply(value) {
    applying = true;
    try {
      Object.assign(config.settings.grid, value.grid);
      Object.assign(config.search, value.search);
      config.content.filmStripPaneHeight = value.filmStripPaneHeight;
      config.settings.mapTheme = value.mapTheme;
      Object.assign(config.rightPanel, value.rightPanel);
    } finally { applying = false; }
  }
  const stopNavigation = watch(
    () => pageViewKey(config.main.sidebarIndex, library.activePane),
    key => {
      if (activeKey) views.pages[activeKey] = normalize(snapshot(config), views.defaults, activeKey);
      const next = normalize(views.pages[key] || views.defaults, views.defaults, key);
      activeKey = key;
      views.pages[key] = copy(next);
      apply(next);
    },
    { immediate: true, flush: 'sync' },
  );
  const stopPreferences = watch(
    () => JSON.stringify(snapshot(config)),
    raw => {
      if (applying || !activeKey) return;
      const next = normalize(JSON.parse(raw), views.defaults, activeKey);
      views.pages[activeKey] = copy(next);
      if (JSON.stringify(next) !== raw) apply(next);
    },
    { flush: 'sync' },
  );
  return () => { stopNavigation(); stopPreferences(); };
}
