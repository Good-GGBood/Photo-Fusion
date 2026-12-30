import {clearViewerContexts,createViewerContext,viewerContext} from './context';
beforeEach(clearViewerContexts);
it('freezes the caller order, deduplicates identities, and ignores later list changes',()=>{
 const photos=[{key:'a',photoId:'a',imageHash:'ha'},{key:'b',photoId:'b',imageHash:'hb'}];
 const token=createViewerContext([...photos,photos[0]]);photos.reverse();
 expect(viewerContext(token,'hb')?.map(p=>p.key)).toEqual(['a','b']);
 expect(viewerContext(token,'outside')).toBeNull();
});
it('expires old snapshots and clears them when account/session changes',()=>{
 const token=createViewerContext([{key:'a',imageHash:'ha'}]);
 for(let i=0;i<8;i++)createViewerContext([{key:String(i)}]);
 expect(viewerContext(token,'ha')).toBeNull();
 const latest=createViewerContext([{key:'b',imageHash:'hb'}]);clearViewerContexts();
 expect(viewerContext(latest,'hb')).toBeNull();
});

it("keeps the current OS asset and capture time for local and matched motion photos", () => {
 const item = {key:"device-7",deviceId:"7",live:true,localUri:"content://media/7",
   fileName:"live.jpg",timestamp:1750000000000,revision:"rev",aspectRatio:1.5};
 const token=createViewerContext([item, {...item,photoId:"remote",imageHash:"hash"}]);
 const slides=viewerContext(token,"hash");
 expect(slides).toHaveLength(2);
 for(const slide of slides ?? [])expect(slide).toMatchObject({
   deviceId:"7",revision:"rev",timestamp:item.timestamp,live:true,aspectRatio:1.5,fileName:"live.jpg",
 });
});
