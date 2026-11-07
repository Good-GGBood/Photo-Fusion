import { readFile, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { FusionSmartAlbumsPage, FusionSmartPhotosPage } from '../mobile-client/packages/api-client/src/schemas/fusionSmart.ts';
import { AutoAlbum, FetchAutoAlbumsListResponse } from '../mobile-client/packages/api-client/src/schemas/albums.ts';
async function main(){
 const value=JSON.parse(await readFile('work/integration-phase12/smart-api-responses.json','utf8'));
 const cases=[['list',FusionSmartAlbumsPage],['photos',FusionSmartPhotosPage],['eventList',FetchAutoAlbumsListResponse],['event',AutoAlbum]] as const;
 for(const [key,schema] of cases){const result=schema.safeParse(value[key]);assert.ok(result.success,key+': '+JSON.stringify(result.error?.issues));}
 await writeFile('work/integration-phase12/mobile-contract.json',JSON.stringify({passed:true,checked:cases.length,scope:'Actual standalone HTTP and native Rust saved-rule dispatcher responses, parsed by shared pinned Zod contracts. Generated catalogs; not complete Windows GUI E2E.'},null,2));
 console.log('PASS actual smart and event response contracts: '+cases.length);
}
void main();
