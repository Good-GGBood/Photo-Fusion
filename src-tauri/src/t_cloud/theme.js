// Photo Fusion bridge for the pinned MIT LibrePhotos client. No native IPC is exposed.
(() => {
  let colors, observer;
  const mix = (a, b, ratio) => '#' + [1, 3, 5].map(i => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - ratio) + parseInt(b.slice(i, i + 2), 16) * ratio).toString(16).padStart(2, '0')).join('');
  const apply = () => {
    if (!colors || !document.documentElement) return;
    const t = colors, root = document.documentElement;
    const scheme = t.dark ? 'dark' : 'light';
    if (root.dataset.mantineColorScheme !== scheme) root.dataset.mantineColorScheme = scheme;
    let style = document.getElementById('fusion-desktop-theme');
    if (!style) { style = document.createElement('style'); style.id = 'fusion-desktop-theme'; (document.head || root).appendChild(style); }
    const vars = {body:t.bg,text:t.text,dimmed:t.muted,bright:t.text,default:t.surface,'default-hover':t.panel,'default-color':t.text,'default-border':t.border,'placeholder':t.muted,'anchor':t.primary};
    const rules = Object.entries(vars).map(([k,v]) => `--mantine-color-${k}:${v}!important`);
    for(let i=0;i<10;i++) {
      rules.push(`--mantine-color-dark-${i}:${mix(t.text,t.bg,i/9)}!important`);
      rules.push(`--mantine-color-gray-${i}:${mix(t.dark?t.text:t.surface,t.dark?t.surface:t.text,i/9)}!important`);
      for(const color of ['blue','green','teal']) rules.push(`--mantine-color-${color}-${i}:${mix(t.surface,t.primary,(i+1)/10)}!important`);
    }
    for(const color of ['blue','green','teal','primary']) {
      rules.push(`--mantine-color-${color}-filled:${t.primary}!important`,`--mantine-color-${color}-filled-hover:${mix(t.primary,t.text,.12)}!important`,`--mantine-color-${color}-light:${mix(t.bg,t.primary,.12)}!important`,`--mantine-color-${color}-light-color:${t.primary}!important`);
    }
    rules.push(`--mantine-primary-color-filled:${t.primary}!important`,`--mantine-primary-color-contrast:${t.onPrimary}!important`,`--mantine-radius-default:${t.radius}px!important`);
    const css = `:root, :root[data-mantine-color-scheme]{${rules.join(';')};color-scheme:${scheme}}body{background:${t.bg}!important;color:${t.text}!important}#root>div,[class*="AppShell-main"]{background:${t.bg}!important;color:${t.text}!important}[class*="AppShell-header"],[class*="AppShell-navbar"]{background:${t.panel}!important;border-color:${t.border}!important}nav a,nav a p{color:${t.text}!important}nav a[aria-current="page"]{background:${mix(t.panel,t.primary,.14)}!important;color:${t.primary}!important}nav a[aria-current="page"] p{color:inherit!important}a[href*="sponsors"],a[href*="opencollective"],a[href*="ko-fi"]{display:none!important}`;
    if (style.textContent !== css) style.textContent = css;
    document.title = 'Photo Fusion · 智能图库';
  };
  window.__fusionApplyTheme = value => {
    if (!value?.bg) return;
    colors = value;
    const scheme = value.dark ? 'dark' : 'light', key = 'mantine-color-scheme-value';
    if (localStorage.getItem(key) !== scheme) {
      const oldValue = localStorage.getItem(key);
      localStorage.setItem(key, scheme);
      // The official Mantine manager subscribes to storage events. This also
      // updates React hooks/inline styles, beyond the root CSS attribute.
      window.dispatchEvent(new StorageEvent('storage', {key,oldValue,newValue:scheme,storageArea:localStorage}));
    }
    // Same key as the upstream i18next detector; read before its first render.
    if (!localStorage.getItem('i18nextLng')) localStorage.setItem('i18nextLng',value.lang || 'zh_Hans');
    apply();
    if (!observer && document.documentElement) {
      observer = new MutationObserver(apply);
      observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-mantine-color-scheme'],childList:true});
    }
  };
  document.addEventListener('DOMContentLoaded', apply, {once:true});
})();
