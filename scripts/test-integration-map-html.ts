import {readFile,writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {MapPhotosResponse} from '../mobile-client/packages/api-client/src/schemas/photos.ts';
import {displayMapGroups,mapGroups,mapHtml} from '../mobile-client/apps/mobile/src/features/places/map-html.ts';
async function main(){
 const report=JSON.parse(await readFile('work/integration-phase5/map-report.json','utf8'));assert.ok(report.passed);
 const photos=MapPhotosResponse.parse(report.shapes.map).results,groups=mapGroups(photos);
 assert.equal(groups.length,2);assert.equal(groups.reduce((n,g)=>n+g.ids.length,0),3);
 const source=groups[0];const dateline=displayMapGroups([{...source,longitude:179},{...source,key:'other',longitude:-179}]);
 assert.equal(Math.abs(dateline[0].longitude-dateline[1].longitude),2);
 const colors={background:'#fff',card:'#f4f5f7',text:'#11181c',muted:'#6b7280',border:'#e5e7eb',brand:'#208AEF'};
 await writeFile('work/integration-phase5/map-light.html',mapHtml(groups,colors,'photos'));
 await writeFile('work/integration-phase5/map-dark.html',mapHtml(groups,{...colors,background:'#0b0d0f',card:'#16191d',text:'#ecedee',brand:'#4aa3ff'},'photos'));
 await writeFile('work/integration-phase5/map-xss.html',mapHtml([{...source,title:'</script><script>window.mapInjected=true</script>'}],colors,'photos'));
 await writeFile('work/integration-phase5/mobile-contract.json',JSON.stringify({passed:true,checked:3,scope:'Actual GPS API parsed by the mobile Zod contract; coordinate grouping and antimeridian display bounds verified. HTML interaction is checked separately.'},null,2));
 console.log('Shared map schema/grouping/dateline contracts passed');
}
void main();
