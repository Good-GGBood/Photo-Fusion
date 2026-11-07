import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {JobsResponse,JobDetail,JobStartedResponse} from '../mobile-client/packages/api-client/src/schemas/jobs.ts';
import {SemanticSearchPhotos} from '../mobile-client/packages/api-client/src/schemas/search.ts';
async function main(){
 const report=JSON.parse(await readFile('work/integration-phase4/ai-report.json','utf8'));assert.ok(report.passed);
 const cases=[['jobs',JobsResponse],['jobDetail',JobDetail],['started',JobStartedResponse],['semantic',SemanticSearchPhotos]] as const;
 for(const [key,schema] of cases){const result=schema.safeParse(report.shapes[key]);assert.ok(result.success,key+': '+JSON.stringify(result.error?.issues));}
 await writeFile('work/integration-phase4/mobile-contract.json',JSON.stringify({passed:true,checked:cases.length,scope:'Actual native-model-backed service responses parsed by pinned official mobile Zod schemas. No mock vectors or physical-device claims.'},null,2));
 console.log('Passed shared AI job/search mobile contracts: '+cases.length);
}
void main();
