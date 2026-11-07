// Photo Fusion compatibility patch; Expo dependency and its MIT notices remain intact.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(process.argv[2] || path.join(__dirname,'..'));
const patch = JSON.parse(fs.readFileSync(path.join(__dirname,'../patches/expo-background-task-57.0.19.json'),'utf8'));
const dir = path.join(root,'node_modules',patch.package);
if(JSON.parse(fs.readFileSync(path.join(dir,'package.json'),'utf8')).version !== patch.version) throw Error('Unexpected expo-background-task version; review patch before changing the SDK.');
const file = path.join(dir,patch.file);
const source = fs.readFileSync(file,'utf8');
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
if(sha(source) === patch.afterSha256) { console.log('Background scheduler compatibility patch verified.'); process.exit(0); }
if(sha(source) !== patch.beforeSha256 || source.split(patch.search).length !== 2) throw Error('Unexpected background scheduler source; refusing an unreviewed patch.');
const updated = source.replace(patch.search,patch.replacement);
if(sha(updated) !== patch.afterSha256) throw Error('Background patch checksum mismatch.');
fs.writeFileSync(file,updated);
console.log('Applied pinned background scheduler compatibility patch (Expo MIT).');
