import test from 'node:test';
import assert from 'node:assert/strict';
import {importSourceBatches} from '../src/common/importSourceBatches.js';
const file=(name,parent='')=>({name,webkitRelativePath:parent?`${parent}/${name}`:''});

test('large drops keep Live/RAW/sidecars together across the worker boundary without losing file references',()=>{
  const singles=Array.from({length:127},(_,i)=>file(`photo-${i}.png`));
  const family=['实况.JPG','实况_HEVC.MOV','实况.AAE','实况.JPG.XMP','实况.CR2'].map(n=>file(n));
  const rest=Array.from({length:134},(_,i)=>file(`rest-${i}.jpg`));
  const input=[...singles,family[1],...rest,...family.filter(f=>f!==family[1])];
  const batches=importSourceBatches(input);
  assert.ok(batches.length>2);assert.ok(batches.every(b=>b.length<=128));
  assert.equal(batches.flat().length,input.length);assert.equal(new Set(batches.flat()).size,input.length);
  assert.equal(batches.filter(b=>family.some(f=>b.includes(f))).length,1);
});

test('same flat names and potential Live companions from different source folders never share a staging directory',()=>{
  const first=[file('IMG_1.JPG','phone-a'),file('IMG_1.MOV','phone-a')];
  const second=[file('IMG_1.JPG','phone-b'),file('IMG_1.MOV','phone-b')];
  const batches=importSourceBatches([...first,...second,file('IMG_1.MOV','phone-c')]);
  assert.equal(batches.length,3);assert.deepEqual(batches[0],first);assert.deepEqual(batches[1],second);
});

test('ambiguous duplicate names and oversized families fail before staging rather than splitting a media pair',()=>{
  assert.throws(()=>importSourceBatches([file('a.JPG'),file('a.jpg')]),/同名文件/);
  assert.throws(()=>importSourceBatches([file('a.JPG'),file('a.MOV'),file('a.AAE')],2),/配套文件过多/);
  assert.deepEqual(importSourceBatches([]),[]);
});
