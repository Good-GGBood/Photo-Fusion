import test from 'node:test';
import assert from 'node:assert/strict';
import { appendPhotos, groupsFromResponse, latestRequest, mediaFileName, photoTags } from '../src/fusion/cloud/catalog.mjs';
import { smartPage, ruleText } from '../src/fusion/cloud/smart.mjs';
const a={image_hash:'a'},b={image_hash:'b'};
test('native smart pagination preserves cursor and rejects wrong albums, oversized pages and duplicate ids',()=>{
 const page={results:[{id:'photo',image_hash:'a',type:'image'}],photo_count:2,next_cursor:'opaque',evaluated_at:1700000000,album:{id:7,rules:[]}};
 assert.equal(smartPage(page,7).next_cursor,'opaque');
 assert.throws(()=>smartPage(page,8));assert.throws(()=>smartPage({...page,results:[...page.results,...page.results]},7));
 assert.throws(()=>smartPage({...page,results:Array.from({length:101},(_,id)=>({id}))},7));
 assert.equal(ruleText({field:'tag',operator:'has',value:42,value_label:'旅行'}),'标签 · 包含 · 旅行');
 assert.equal(ruleText({field:'favorite',operator:'is',value:true}),'收藏 · 是 · 是');
});
test('flat semantic, grouped text, timeline and tag envelopes share photo cards',()=>{
 assert.equal(groupsFromResponse({results:[a,b,a]})[0].items.length,2);
 assert.equal(groupsFromResponse({results:[{date:'2026-10-22',items:[a]}]})[0].date,'2026-10-22');
 assert.equal(groupsFromResponse({results:{id:2,incomplete:true,items:[a]}})[0].id,2);
 assert.equal(groupsFromResponse({results:{grouped_photos:[{items:[b]}]}})[0].items[0].image_hash,'b');
});
test('lazy date pages retain existing photos and stop at complete size',()=>{
 const first={id:2,numberOfItems:2,incomplete:true,items:[a]};
 const next=appendPhotos(first,{results:{id:2,numberOfItems:2,incomplete:true,items:[a,b]}});
 assert.deepEqual(next.items,[a,b]);assert.equal(next.incomplete,false);
});
test('late navigation/search results cannot replace a newer view',()=>{
 const requests=latestRequest(),old=requests.begin(),current=requests.begin();
 assert.equal(requests.current(old),false);assert.equal(requests.current(current),true);
 requests.dispose();assert.equal(requests.current(current),false);
});
test('media uses validated file names and both supported tag encodings',()=>{
 assert.equal(mediaFileName('http://localhost/media/faces/abc.jpg?x=1'),'abc.jpg');
 assert.equal(mediaFileName('../..'),'');
 assert.deepEqual(photoTags({captions_json:{one:{tags:['food','food']},two:{tags:[{tag:'dog'},{name:'cat'}]}}}),['food','dog','cat']);
});
