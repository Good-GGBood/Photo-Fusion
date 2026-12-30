import type {ViewerSlide} from '@/db/queries/detail';
import type {ViewerSeedSource} from './route';

// UI navigation snapshots, never credentials or persisted photo permissions.
// A missing snapshot after process recreation falls back to the selected
// photo; it must not silently widen a place/search viewer to the timeline.
const contexts=new Map<string,ViewerSlide[]>();
const MAX_CONTEXTS=8;
let serial=0;

export function clearViewerContexts(){contexts.clear();}

export function createViewerContext(items:readonly ViewerSeedSource[]):string {
 const token=`${Date.now().toString(36)}-${(++serial).toString(36)}-${Math.random().toString(36).slice(2)}`;
 const seen=new Set<string>();const slides:ViewerSlide[]=[];
 for(const item of items){
  const key=item.photoId??item.key;
  if(!key||seen.has(key))continue;
  seen.add(key);
  slides.push({key,remote_id:item.photoId??null,local_id:!item.photoId&&item.localUri?item.key:null,image_hash:item.imageHash??null,local_uri:item.localUri??null,type:item.type??null,
    deviceId:item.deviceId,revision:item.revision,live:item.live,aspectRatio:item.aspectRatio,
    timestamp:item.timestamp,fileName:item.fileName});
 }
 contexts.set(token,slides);
 while(contexts.size>MAX_CONTEXTS){const oldest=contexts.keys().next();if(oldest.done)break;contexts.delete(oldest.value);}
 return token;
}

export function viewerContext(token:string,id:string):ViewerSlide[]|null {
 const slides=contexts.get(token);
 if(!slides?.some(s=>[s.key,s.remote_id,s.local_id,s.image_hash].includes(id)))return null;
 return slides.map(s=>({...s}));
}
