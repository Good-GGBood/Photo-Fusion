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
