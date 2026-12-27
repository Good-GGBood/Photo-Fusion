import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mobileRoot = path.join(root, 'mobile-client');
const installedRoot = process.argv[2] ? path.resolve(process.argv[2]) : mobileRoot;
const lock = JSON.parse(fs.readFileSync(path.join(mobileRoot, 'package-lock.json'), 'utf8'));
const appVersion=JSON.parse(fs.readFileSync(path.join(mobileRoot,'apps/mobile/app.json'),'utf8')).expo.version;
const notices = [{ name: 'LibrePhotos Mobile / Photo Fusion', version: appVersion, license: 'MIT',
  source: 'https://github.com/LibrePhotos/librephotos/tree/3735817d309579eb17cd2051f8c353197f62857c/apps/mobile',
  text: fs.readFileSync(path.join(mobileRoot, 'LICENSE'), 'utf8') }];
const seen = new Set();
for (const [relative, info] of Object.entries(lock.packages)) {
  if (!relative.includes('node_modules/') || info.dev || info.link) continue;
  const folder = path.join(installedRoot, relative);
  const manifest = path.join(folder, 'package.json');
  if (!fs.existsSync(manifest)) continue; // optional packages for other operating systems
  const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  const id = `${pkg.name}@${pkg.version}`;
  if (seen.has(id)) continue;
  seen.add(id);
  const files = fs.readdirSync(folder).filter(name => /^(licen[cs]e|copying|notice|copyright)([.-]|$)/i.test(name));
  const text = files.filter(name => fs.statSync(path.join(folder, name)).isFile())
    .map(name => `${name}\n${fs.readFileSync(path.join(folder, name), 'utf8')}`).join('\n\n');
  notices.push({ name: pkg.name, version: pkg.version, license: typeof pkg.license === 'string' ? pkg.license : 'See source',
    source: typeof pkg.repository === 'string' ? pkg.repository : (pkg.repository?.url || pkg.homepage || ''),
    text: text || 'License text is provided by the package source repository linked above.' });
}
const mapVendor=path.join(mobileRoot,'apps/mobile/assets/maps');
if(fs.existsSync(path.join(mapVendor,'SOURCES.json'))){
  const info=JSON.parse(fs.readFileSync(path.join(mapVendor,'SOURCES.json'),'utf8'));
  for(const [key,name,file] of [['leaflet','Leaflet','LICENSE-Leaflet.txt'],['markercluster','Leaflet.markercluster','LICENSE-markercluster.txt']]){
    notices.push({name,version:info[key].version,license:info[key].license,source:info[key].source,text:fs.readFileSync(path.join(mapVendor,file),'utf8')});
  }
}
const apache = fs.readFileSync(path.join(root, 'src-tauri/vendor/drag/LICENSE_APACHE-2.0'), 'utf8');
for (const [name, version, source] of [
  ['ZXing core', '3.5.3', 'https://github.com/zxing/zxing'],
  ['ZXing Android Embedded', '4.3.0', 'https://github.com/journeyapps/zxing-android-embedded'],
]) {
  notices.push({name, version, source, license: 'Apache-2.0', text: 'ZXing authors and JourneyApps\n' + apache});
}
notices.push({name:'Protomaps / MapLibre / China-GeoData', version:'13.8.1', license:'See notices',
  source:'https://docs.protomaps.com/basemaps/downloads',
  text:fs.readFileSync(path.join(mobileRoot, 'apps/mobile/assets/atlas/NOTICE.txt'),'utf8')});
notices.sort((a, b) => a.name.localeCompare(b.name));
const target = path.join(mobileRoot, 'apps/mobile/src/features/fusion/licenses.generated.json');
fs.writeFileSync(target, JSON.stringify(notices));
console.log(`Preserved license metadata and notices for ${notices.length} installed runtime packages (${fs.statSync(target).size} bytes).`);
