import {useMemo,useRef,useState} from 'react';
import {ActivityIndicator,Linking,Pressable,Text,View} from 'react-native';
import {SafeAreaView} from 'react-native-safe-area-context';
import WebView from 'react-native-webview';
import {useQuery} from '@tanstack/react-query';
import {endpoints,photoGridKeys,useApiClient,useSiteSettingsQuery} from '@librephotos/api-client';
import {sql} from 'drizzle-orm';
import {useReactiveQuery} from '@/db/provider';
import {useRouter} from 'expo-router';
import {useTranslation} from 'react-i18next';
import {useTheme} from '@/theme';
import {useAuthStore} from '@/stores/auth';
import {useOnlineStatus} from '@/hooks/use-online-status';
import {serverAddress} from '@/lib/apiClient';
import {goBackOr} from '@/lib/navigation';
import {pigPhotoToItem} from '@/lib/pigPhoto';
import {OnlinePhotoGrid} from '@/components/OnlinePhotoGrid';
import {mapGroups,mapHtml} from './map-html';

export function PlaceMapScreen(){
 const {t}=useTranslation(),theme=useTheme(),router=useRouter(),api=useApiClient();
 const userId=useAuthStore(s=>s.userId),online=useOnlineStatus(),site=useSiteSettingsQuery();
 const query=useQuery({queryKey:[...photoGridKeys.kind('map'),serverAddress(),userId],queryFn:()=>endpoints.fetchMapPhotos(api),enabled:online,staleTime:30000});
 const hidden=useReactiveQuery(db=>(db.all(sql`SELECT id FROM remote_photo WHERE hidden=1 OR in_trashcan=1 OR removed=1`) as {id:string}[]).map(p=>p.id),[]);
 const photos=useMemo(()=>{const excluded=new Set(hidden);return (query.data??[]).filter(p=>!excluded.has(p.id));},[query.data,hidden]);
 const groups=useMemo(()=>mapGroups(photos),[photos]);
 const [selected,setSelected]=useState<string|null>(null),[tileError,setTileError]=useState(false),[mapError,setMapError]=useState(false),[generation,setGeneration]=useState(0);
 const web=useRef<WebView>(null);
 const html=useMemo(()=>mapHtml(groups,theme,t('placesMap.photos')),[groups,theme,t]);
 const group=groups.find(g=>g.key===selected);
 const items=useMemo(()=>group?photos.filter(p=>group.ids.includes(p.id)).map(pigPhotoToItem):[],[photos,group]);
 const disabled=site.data?.map_tile_provider==='none';
 function back(){if(selected){setSelected(null);requestAnimationFrame(()=>web.current?.injectJavaScript('window.fusionMap?.invalidateSize();true;'));}else goBackOr(router,'/albums');}
 function retry(){setMapError(false);setTileError(false);setGeneration(n=>n+1);void query.refetch();}
 return <SafeAreaView style={{flex:1,backgroundColor:theme.background}} edges={['top']}>
  <View style={{padding:16,gap:8}}><Pressable accessibilityRole="button" testID="place-map-back" onPress={back}><Text style={{color:theme.brand}}>{t(selected?'placesMap.backMap':'placesMap.backAlbums')}</Text></Pressable>
   <View style={{flexDirection:'row',justifyContent:'space-between',alignItems:'center'}}><Text testID="place-map-title" style={{fontSize:22,fontWeight:'700',color:theme.text,flex:1}}>{selected?(group?.title||t('placesMap.selected')):t('placesMap.title')}</Text><Pressable accessibilityRole="button" onPress={retry}><Text style={{color:theme.brand}}>{t('placesMap.refresh')}</Text></Pressable></View>
   <Text testID="place-map-count" style={{color:theme.muted}}>{t('placesMap.count',{count:selected?items.length:photos.length})}</Text>
  </View>
  {!online&&!query.data?<Text style={{padding:20,color:theme.muted}}>{t('common.offlineHint')}</Text>:null}
  {query.isLoading?<ActivityIndicator color={theme.brand}/>:null}
  {query.isError&&!query.data?<View style={{padding:20,gap:12}}><Text style={{color:theme.muted}}>{t('common.error')}</Text><Pressable onPress={retry} accessibilityRole="button"><Text style={{color:theme.brand}}>{t('common.retry')}</Text></Pressable></View>:null}
  {disabled?<Text style={{padding:20,color:theme.muted}}>{t('viewer.mapsDisabled')}</Text>:null}
  {!disabled&&query.data&&photos.length===0?<Text style={{padding:20,color:theme.muted}}>{t('placesMap.empty')}</Text>:null}
  {tileError&&!selected?<Text testID="place-map-tile-error" style={{paddingHorizontal:16,color:theme.muted}}>{t('placesMap.tileError')}</Text>:null}
  {mapError?<Pressable accessibilityRole="button" onPress={retry}><Text style={{padding:20,color:theme.brand}}>{t('common.retry')}</Text></Pressable>:null}
  {!disabled&&groups.length>0?<View style={{flex:1,display:selected?'none':'flex'}}><WebView key={generation} ref={web} testID="place-map-webview" source={{html,baseUrl:'https://photofusion.local/'}} applicationNameForUserAgent="PhotoFusionMobile/0.6.9" originWhitelist={['https://photofusion.local','about:blank']} onShouldStartLoadWithRequest={request=>request.url==='about:blank'||request.url.startsWith('https://photofusion.local/')} javaScriptEnabled cacheEnabled domStorageEnabled={false} sharedCookiesEnabled={false} thirdPartyCookiesEnabled={false} allowFileAccess={false} allowFileAccessFromFileURLs={false} allowUniversalAccessFromFileURLs={false} setSupportMultipleWindows={false} onError={()=>setMapError(true)} onRenderProcessGone={()=>setMapError(true)} onMessage={event=>{
   if(event.nativeEvent.data.length>512)return;
   try{const message=JSON.parse(event.nativeEvent.data);if(message.type==='select'&&groups.some(g=>g.key===message.key))setSelected(message.key);else if(message.type==='tileerror')setTileError(true);else if(message.type==='attribution')void Linking.openURL('https://www.openstreetmap.org/copyright');}catch{/* Ignore messages outside the map's typed bridge. */}
  }} style={{flex:1,backgroundColor:theme.card}}/></View>:null}
  {selected?<View style={{flex:1}}><OnlinePhotoGrid testID="place-map-photos" items={items} isLoading={false} isError={false}/></View>:null}
 </SafeAreaView>;
}
