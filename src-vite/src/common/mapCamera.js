// Refresh the points on every query change. Fit only on first load, on an
// actual change of selection, or when an empty result gains its first pins.
// A fresh random seed and a different order don't change the selected photos.
function selectionKey({querySource,collectionId,queryParams,fileIds}) {
  const filters=Object.entries(queryParams||{})
    .filter(([key])=>!['randomSeed','sortType','sortOrder'].includes(key))
    .sort(([a],[b])=>a<b?-1:a>b?1:0)
  const ids=querySource==='search'?[...fileIds].sort((a,b)=>a-b):null
  return JSON.stringify([querySource,collectionId,filters,ids])
}

export function mapCamera() {
  let lastKey,hadPoints=false,revision=0
  return {
    moved(){revision++},
    request(props) {
      const key=selectionKey(props)
      const started=revision
      return (count)=>{
        const changed=lastKey!==key || (!hadPoints && count>0)
        lastKey=key
        hadPoints=count>0
        if(started!==revision)return 'keep'
        if(props.restoreView)return 'restore'
        return changed?'fit':'keep'
      }
    }
  }
}
