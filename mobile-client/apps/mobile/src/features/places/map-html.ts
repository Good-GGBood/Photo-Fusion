import type {MapPhoto} from '@librephotos/api-client';
import type {ThemeColors} from '@/theme';
import {LEAFLET_JS,LEAFLET_CSS,CLUSTER_JS,CLUSTER_CSS,VECTOR_JS,ATLAS_JS} from './map-assets.generated';

import { overviewLayer } from "./overview";

export type PhotoMapGroup={key:string;latitude:number;longitude:number;title:string;ids:string[]};
export function mapGroups(photos:readonly MapPhoto[]):PhotoMapGroup[]{
 const groups=new Map<string,PhotoMapGroup>();
 const seen=new Set<string>();
 for(const p of photos){
  if(!Number.isFinite(p.latitude)||!Number.isFinite(p.longitude)||Math.abs(p.latitude)>90||Math.abs(p.longitude)>180)continue;
  const coordinate=`${p.latitude.toFixed(6)},${p.longitude.toFixed(6)}`;
  const group=groups.get(coordinate)??{key:coordinate,latitude:p.latitude,longitude:p.longitude,title:p.location||'',ids:[]};
  if(seen.has(p.id))continue;
  seen.add(p.id);
  group.ids.push(p.id);
  groups.set(coordinate,group);
 }
 return [...groups.values()];
}
const safeJson=(value:unknown)=>JSON.stringify(value).replace(/</g,'\\u003c');

export function displayMapGroups(groups:readonly PhotoMapGroup[]):PhotoMapGroup[]{
 const longitudes=[...new Set(groups.map(g=>(g.longitude+360)%360))].sort((a,b)=>a-b);
 if(!longitudes.length)return [];
 let largest=-1,start=longitudes[0];
 for(let i=0;i<longitudes.length;i++){
  const next=longitudes[(i+1)%longitudes.length],gap=(i===longitudes.length-1?next+360:next)-longitudes[i];
  if(gap>largest){largest=gap;start=next;}
 }
 return groups.map(g=>{const lon=(g.longitude+360)%360;return {...g,longitude:lon<start?lon+360:lon};});
}

export function mapPayload(groups:readonly PhotoMapGroup[]):string {
 // The web map only needs coordinates and counts. Keep photo ids and
 // authenticated thumbnail requests on the native side.
 return safeJson(displayMapGroups(groups).map(({key,title,latitude,longitude,ids})=>(
   {key,title,latitude,longitude,count:ids.length}
 )));
}

export function mapHtml(groups:readonly PhotoMapGroup[],theme:ThemeColors,photoLabel:string, useAtlas=false, zh=true, preview=false):string {
 const data=mapPayload(groups),label=safeJson(photoLabel);
 return `<!doctype html><html><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1" />
 <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src ${useAtlas?'':'https://tile.openstreetmap.org '}data: blob:; connect-src 'none'; worker-src ${useAtlas?'blob:':"'none'"}; font-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'" />
 <style>${LEAFLET_CSS}\n${CLUSTER_CSS}\nhtml,body,#map{width:100%;height:100%;padding:0;margin:0;background:${theme.background};font-family:system-ui,sans-serif}
 .leaflet-container{background:${theme.card}}
 .pf-offline{display:none!important}
 .pf-atlas-panel{bottom:10px!important;max-height:calc(100% - 20px)!important}
 .fusion-pin{box-sizing:border-box;display:flex;align-items:center;justify-content:center;position:absolute;left:50%;transform:translateX(-50%);top:2px;width:36px;height:36px;padding:0 4px;border-radius:20px;background:#116b65;color:white;border:2px solid white;font:700 13px/1 system-ui,sans-serif;box-shadow:0 2px 6px #18383b4d}
 .fusion-cluster{box-shadow:0 0 0 4px #116b6529,0 2px 6px #18383b4d}
 </style></head><body><div id="map" aria-label="Photo map"></div><script>${LEAFLET_JS}\n${CLUSTER_JS}\n
 const groups=${data},photoLabel=${label};
 function send(data){window.ReactNativeWebView?.postMessage(JSON.stringify(data));}
 const map=L.map('map',{maxZoom:19,minZoom:1,zoomAnimation:false,bounceAtZoomLimits:false,attributionControl:false,zoomControl:false});window.fusionMap=map;
 if(!${preview})L.control.scale({imperial:false,updateWhenIdle:true,maxWidth:88,position:'bottomright'}).addTo(map);
 ${useAtlas?offline(zh,preview):online(theme)}
 function icon(count,cluster=false){const e=document.createElement('div');e.className='fusion-pin'+(cluster?' fusion-cluster':'');e.textContent=count>999?'999+':String(count);if(count>999)e.style.fontSize='11px';return L.divIcon({html:e,iconSize:[40,40],iconAnchor:[20,20],className:''});}
 const cluster=L.markerClusterGroup({showCoverageOnHover:false,maxClusterRadius:55,animate:false,iconCreateFunction:c=>icon(c.getAllChildMarkers().reduce((n,m)=>n+m.options.photoCount,0),true)});
 let markers=[],autoFrame=true,fitting=false;
 function fitGroups(){
   const size=map.getSize();
   if(!autoFrame||!markers.length||!size.x||!size.y)return;
   fitting=true;
   try{
     if(markers.length===1){
       map.setView(markers[0].getLatLng(),13,{animate:false});
       return;
     }
     const padX=Math.min(54,Math.floor(size.x*.2));
     const padY=Math.min(68,Math.floor(size.y*.25),Math.max(34,Math.floor(size.y*.14)));
     map.fitBounds(L.latLngBounds(markers.map(m=>m.getLatLng())),{padding:[padX,padY],maxZoom:14,animate:false});
   }finally{fitting=false;}
 }
 // Keep the same document, tile cache and camera while the media reader pages.
 window.updatePhotoGroups=next=>{
   cluster.clearLayers();
   markers=next.map(group=>{
     const marker=L.marker([group.latitude,group.longitude],{icon:icon(group.count),photoCount:group.count,
       title:(group.title?group.title+' · ':'')+group.count+' '+photoLabel});
     marker.on('click',()=>send({type:'select',key:group.key}));
     return marker;
   });
   cluster.addLayers(markers);
   fitGroups();
 };
 let painted=false;
 function checkPaint(){
   const size=map.getSize();
   if(painted||!size.x||!size.y)return;
   if(${useAtlas}&&!map.getPane('tilePane').querySelector('canvas.pf-osm'))return;
   painted=true;
   send({type:'painted'});
 }
 // A normal canvas can still be empty outside the installed region.
 const coverage=document.querySelector('.pf-offline');
 if(coverage){
   let missing=false;
   const status=new MutationObserver(()=>{
     const next=/暂无覆盖|No coverage/.test(coverage.textContent);
     if(missing!==next){missing=next;send({type:missing?'uncovered':'covered'});}
   });
   status.observe(coverage,{childList:true});
   map.once('unload',()=>status.disconnect());
 }
 const observer=new MutationObserver(checkPaint);
 observer.observe(map.getPane('tilePane'),{childList:true});
 map.once('unload',()=>observer.disconnect());
 window.updatePhotoGroups(groups);
 // A hidden tab can have a 0 x 0 viewport. Leaflet still needs an initial view.
 if(!markers.length || !map.getSize().x || !map.getSize().y){
   if(${useAtlas})map.setView([30.254,120.153],14);else map.setView([25,105],4);
 }
 map.addLayer(cluster);
 map.on('dragstart boxzoomstart zoomstart',()=>{if(!fitting)autoFrame=false;});
 function resizeMap(){
   map.invalidateSize({animate:false});
   fitGroups();
   checkPaint();
 }
 window.resumePhotoMap=()=>{
   painted=false;
   resizeMap();
   if(!painted)map.fire('resize');
 };
 if(typeof ResizeObserver!=='undefined'){
   const sizes=new ResizeObserver(resizeMap);
   sizes.observe(map.getContainer());
   map.once('unload',()=>sizes.disconnect());
 }
 send({type:'ready'});
 checkPaint();
 </script></body></html>`;
}

function online(theme:ThemeColors) {
 return ` ${overviewLayer(theme)}
 const tiles=L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{zIndex:1,maxZoom:19,keepBuffer:1,updateWhenIdle:true,crossOrigin:false}).addTo(map);
 // A hanging connection may emit neither tileload nor tileerror for minutes.
 let warned=false, loaded=false, timer, interacted=false;
 map.on('dragstart boxzoomstart',()=>{interacted=true;});
 document.addEventListener('pointerdown',()=>{interacted=true;},{passive:true});
 function unavailable(){
   if(warned)return;
   warned=true;
   send({type:'tileerror'});
   // Give small groups geographic context even without street tiles.
   if(!loaded&&!interacted&&map.getZoom()>8)map.setZoom(6,{animate:false});
 }
 tiles.on('loading',()=>{
   clearTimeout(timer);
   timer=setTimeout(unavailable,6000);
 });
 tiles.on('tileerror',unavailable);
 tiles.on('tileload',()=>{
   loaded=true;
   clearTimeout(timer);
   if(warned){warned=false;send({type:'tileready'});}
 });
`;
}

function offline(zh:boolean, preview:boolean) {
 return `
 ${VECTOR_JS}
 ${ATLAS_JS}
 const waiting=new Map();
 let serial=0;
 window.photoMapResult=(id,data)=>{
   const finish=waiting.get(id);
   if(finish)finish(data);
 };
 function read(z,x,y) {
   return new Promise((resolve,reject)=>{
     const id=++serial;
     const timer=setTimeout(()=>window.photoMapResult(id,null),24500);
     waiting.set(id,data=>{
       clearTimeout(timer);
       waiting.delete(id);
       if(typeof data==="string")resolve(data);else reject(Error('Map block unavailable'));
     });
     send({type:'atlas',id,z,x,y});
   });
 }
 const files=new Map();
 window.offlineFileResult=(id,n)=>{const cb=files.get(id);if(cb)cb(n);};
 function callNative(payload){
   return new Promise((resolve,reject)=>{
     const id=++serial;
     const timer=setTimeout(()=>window.offlineFileResult(id,null),payload.type==='pack'?30000:1800000);
     files.set(id,n=>{
       clearTimeout(timer);files.delete(id);
       if(n===null)reject(Error('Map unavailable'));else resolve(n);
     });
     send({...payload,id});
   });
 }
 // Only a user-selected native document enters this buffer. No path is exposed.
 const incoming=new Map();
 window.offlineFileChunk=(id,offset,bytes)=>{
   if(!files.has(id))return;
   const chunk=Uint8Array.from(atob(bytes),c=>c.charCodeAt(0));
   const part=incoming.get(id)||{blocks:[],length:0};
   if(part.length!==offset||part.length+chunk.length>96*1048576)return;
   part.blocks.push(chunk);part.length+=chunk.length;
   incoming.set(id,part);
 };
 async function pick(){
   const result=callNative({type:'pick'});
   const id=serial;
   try{
     const length=await result;
     if(!length)return null;
     const data=incoming.get(id);
     if(!data||data.length!==length)throw Error('Incomplete transfer');
     return new Blob(data.blocks);
   }finally{incoming.delete(id);}
 }
 async function transfer(blob,save){
   const token=String(Date.now());
   const size=blob?.size||0;
   for(let offset=0;offset<size;offset+=196608){
     const part=new Uint8Array(await blob.slice(offset,offset+196608).arrayBuffer());
     let raw='';
     for(let i=0;i<part.length;i+=8192)raw+=String.fromCharCode(...part.subarray(i,i+8192));
     if(await callNative({type:'pack',token,offset,bytes:btoa(raw)})!==offset+part.length)throw Error('Transfer failed');
   }
   const {lat,lng}=map.getCenter().wrap();
   return callNative({type:save?'save':'render',token,size,lat,lon:lng,zoom:map.getZoom()});
 }
 window.restorePhotoCamera=([lat,lon,zoom])=>{
   autoFrame=false;
   const nearest=lon+360*Math.round((map.getCenter().lng-lon)/360);
   map.setView([lat,nearest],Math.round(zoom),{animate:false});
 };
 window.renderOfflineMap=()=>transfer(null,false).catch(()=>{});
 mountAtlas(L,map,OsmVector,read,{transfer,pick,install:()=>callNative({type:"install"}),zh:${zh},preview:${preview},position:'bottomleft',error:()=>send({type:'tileerror'})});
 `;
}
