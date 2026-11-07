import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {User} from '../mobile-client/packages/api-client/src/schemas/user.ts';
import {Photo} from '../mobile-client/packages/api-client/src/schemas/photos.ts';
import {PigPhoto} from '../mobile-client/packages/api-client/src/schemas/common.ts';
import {SiteSettings} from '../mobile-client/packages/api-client/src/schemas/settings.ts';
import {SyncPhotosResponse,SyncUserAlbumsResponse,SyncTagAlbumsResponse} from '../mobile-client/packages/api-client/src/schemas/sync.ts';
const root=process.cwd(),qa=JSON.parse(await readFile(path.join(root,'work/desktop-host/qa.json'),'utf8'));
let checked=0;
for(const [name,schema,key] of [['owner',User,'owner'],['phone user',User,'user'],['photo',Photo,'photo'],['initial photo sync',SyncPhotosResponse,'syncPhotos'],['delta photo sync',SyncPhotosResponse,'delta'],['albums sync',SyncUserAlbumsResponse,'syncAlbums'],['tag sync',SyncTagAlbumsResponse,'syncTags']]){const r=schema.safeParse(qa.shapes[key]);assert.ok(r.success,name+': '+JSON.stringify(r.error?.issues));checked++;}
const settings=await fetch(qa.url+'/api/sitesettings/').then(r=>r.json());assert.ok(SiteSettings.safeParse(settings).success,JSON.stringify(SiteSettings.safeParse(settings).error?.issues));checked++;
await writeFile(path.join(root,'work/desktop-host/mobile-contract.json'),JSON.stringify({passed:true,checked,scope:'Actual official mobile/shared zod schemas against generated fixtures returned by running bundled service adapter'}));
console.log('Passed '+checked+' actual mobile API schema contracts.');
