import { readFile, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { Photo } from '../mobile-client/packages/api-client/src/schemas/photos.ts';
import { FetchPlaceAlbumsListResponse, LocationClusters } from '../mobile-client/packages/api-client/src/schemas/albums.ts';
import { SyncPlaceAlbumsResponse } from '../mobile-client/packages/api-client/src/schemas/sync.ts';

async function main() {
const report=JSON.parse(await readFile('work/integration-phase3/media-report.json','utf8'));
assert.ok(report.passed);
const cases=[['video',Photo],['raw',Photo],['places',FetchPlaceAlbumsListResponse],['placeSync',SyncPlaceAlbumsResponse],['locationPoints',LocationClusters]] as const;
for (const [name,schema] of cases) {
  const result=schema.safeParse(report.shapes[name]);
  assert.ok(result.success,name+': '+JSON.stringify(result.error?.issues));
}
await writeFile('work/integration-phase3/mobile-contract.json',JSON.stringify({passed:true,checked:cases.length,scope:'Actual service responses parsed with pinned official mobile Zod schemas; not a mocked API or physical-device test.'},null,2));
console.log(`Passed ${cases.length} media/place mobile API schema contracts.`);
}
void main();
