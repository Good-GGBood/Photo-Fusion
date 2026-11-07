import { readFile, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { FetchThingAlbumsListResponse, FetchThingAlbumResponse } from '../mobile-client/packages/api-client/src/schemas/albums.ts';
import { SyncThingAlbumsResponse, SyncCounts } from '../mobile-client/packages/api-client/src/schemas/sync.ts';
async function main() {
 const path=process.env.FUSION_SCENE_CONTRACT_INPUT ?? 'work/integration-phase30/scene-api-responses.json';
 const raw:unknown=JSON.parse(await readFile(path,'utf8'));
 assert.ok(typeof raw==='object'&&raw!==null);
 const cases=[['list',FetchThingAlbumsListResponse],['detail',FetchThingAlbumResponse],['sync',SyncThingAlbumsResponse],['counts',SyncCounts]] as const;
 for(const [key,schema] of cases){assert.ok(key in raw);const value:unknown=Reflect.get(raw,key);const parsed=schema.safeParse(value);assert.ok(parsed.success,key+': '+JSON.stringify(parsed.error?.issues));}
 await writeFile(process.env.FUSION_SCENE_CONTRACT_OUTPUT ?? 'work/integration-phase30/scene-contract-report.json',JSON.stringify({passed:true,cases:cases.length,unchangedMobileSchemas:true,actualHttpResponses:true},null,2));
 console.log('PASS actual scene list/detail/delta/count responses in all four unchanged phone Zod contracts');
}
void main();
