// Canvas renderer for Photo Fusion's OSM vector layers. Layout labels across
// the entire viewport so that Chinese names aren't cut off at tile seams.
export function paintOsm(ctx, tiles, zoom, W, H) {
  const land = {
    forest:'#add19e', wood:'#add19e', park:'#c8facc', garden:'#c8facc',
    scrub:'#c8d7ab', grass:'#cdebb0', grassland:'#cdebb0', meadow:'#cdebb0',
    village_green:'#cdebb0', orchard:'#aedfa3', farmland:'#eef0d5',
    residential:'#e0dfdf', commercial:'#f1dedd', retail:'#ffdad6', industrial:'#ebdbe8',
    pitch:'#aae0cb', sports_centre:'#aae0cb', playground:'#aae0cb',
    university:'#fffbdc', school:'#fffbdc', college:'#fffbdc', hospital:'#ffe4e4', cemetery:'#c4e0ba'
  }
  const roads = {
    path:[.95,'#df9683'],steps:[1.2,'#e28582'],footway:[1,'#ed827a'],cycleway:[1,'#687bae'],
    track:[1,'#b2916c'],service:[2.6,'#fff','#c7c6c2'],pedestrian:[4,'#eeeef3','#bbb9bf'],
    living_street:[3.3,'#fff','#c6c6c6'],residential:[4.2,'#fff','#c2bfb9'],unclassified:[4.6,'#fff','#c2bfb9'],
    rail:[2.6,'#8a8484','#fcfcf5'],tertiary:[6.4,'#fff','#aba79e'],secondary:[8,'#f7fabf','#b1ac6e'],
    primary:[9,'#fcd6a4','#cd924a'],trunk:[9.6,'#f9b29c','#d46c54'],motorway:[10,'#e892a2','#c84971']
  }
  const order=Object.keys(roads)
  const factor=Math.max(.28,Math.min(2.6,2**((zoom-16)*.52)))
  ctx.fillStyle='#f2efe9'
  ctx.fillRect(0,0,W,H)
  ctx.lineJoin='round'
  ctx.lineCap='round'
  const labels=[]
  for(const {layers,x,y,size,clips=[{x,y,size}]} of tiles){
    const firstLabel=labels.length
    ctx.save()
    ctx.beginPath()
    for(const r of clips)ctx.rect(Math.floor(r.x),Math.floor(r.y),Math.ceil(r.size)+1,Math.ceil(r.size)+1)
    ctx.clip()
    const lines=[]
    for(const id of ['ocean','land','water','river','buildings','roads','places','lakes','pois']){
      const layer=layers[id]
      if(!layer || !layer.length)continue
      const s=size/layer.extent
      for(let i=0;i<layer.length;i++){
        const f=layer.feature(i)
        const geo=f.loadGeometry()
        const name=String(f.properties.name||'').trim().slice(0,36)
        const kind=String(f.properties.kind||'').replace(/_link$/,'')
        if(f.type===1){
          if(!name||!geo.length||!geo[0].length)continue
          const a=geo[0][0]
          const lake=id==='lakes',place=id==='places'
          const city=['state','city','country'].includes(kind)
          const metro=kind==='station'
          const green=['park','garden','peak','zoo'].includes(kind)
          const priority=lake?96:city?94:place?72:metro?66:green?65:45
          if(zoom<11&&!place)continue
          labels.push({name,priority,x:x+a.x*s,y:y+a.y*s,angle:0,
            size:lake||city?16:place?14:12,
            fill:lake?'#26678a':place?'#4e4644':metro?'#24649b':green?'#266039':'#884729'})
          continue
        }
        if(id==='roads'){
          const rank=order.indexOf(kind)
          if(rank<0)continue
          const tunnel=f.properties.tunnel && f.properties.tunnel!=='no'
          const bridge=f.properties.bridge && f.properties.bridge!=='no'
          lines.push({geo,rank,s,kind,tunnel,bridge,key:rank+(tunnel?-20:bridge?20:0)})
          if(name && zoom>=12 && rank>=6 && !tunnel){
            let longest=0,a,b
            for(const path of geo) {
              if(path.length<2)continue
              const u=path[0],v=path[path.length-1]
              const d=Math.hypot(v.x-u.x,v.y-u.y)*s
              if(d>longest){longest=d;a=u;b=v}
            }
            if(longest>name.length*12+8){
              let angle=Math.atan2(b.y-a.y,b.x-a.x)
              if(Math.abs(angle)>Math.PI/2)angle+=angle>0?-Math.PI:Math.PI
              labels.push({name,x:x+(a.x+b.x)*s/2,y:y+(a.y+b.y)*s/2,priority:rank+36,
                angle,size:12,fill:'#604d3f'})
            }
          }
          continue
        }
        trace(geo,s)
        if(id==='river'){
          stroke('#aad3df',factor*(kind==='river'?5:kind==='canal'?3:1.5))
        }else{
          ctx.fillStyle=id==='water'||id==='ocean'?'#aad3df':id==='buildings'?'#d9d0c9':land[kind]||'#e0dfdf'
          ctx.fill('evenodd')
          if(id==='buildings' && zoom>=15)stroke('#c2b7ac',.6)
        }
      }
    }
    function trace(geometry,s) {
      ctx.beginPath()
      for(const path of geometry){
        if(!path.length)continue
        ctx.moveTo(x+path[0].x*s,y+path[0].y*s)
        for(let j=1;j<path.length;j++)ctx.lineTo(x+path[j].x*s,y+path[j].y*s)
      }
    }
    function stroke(color,width,dash=[]){
      ctx.strokeStyle=color;ctx.lineWidth=width;ctx.setLineDash(dash);ctx.stroke();ctx.setLineDash([])
    }
    lines.sort((a,b)=>a.key-b.key)
    for(const {geo,s,rank,kind,tunnel,bridge} of lines){
      const [w,fill,edge]=roads[kind],width=w*factor
      trace(geo,s)
      if(tunnel){stroke('#80919a99',Math.max(1,width*.4),[4,4]);continue}
      if(edge)stroke(bridge?'#a59989':edge,width+factor*1.3)
      stroke(fill,width,rank<5?[2,3]:[])
      if(kind==='rail')stroke('white',width*.55,[7,7])
    }
    ctx.restore()
    for(let i=firstLabel;i<labels.length;i++)labels[i].clips=clips
  }
  const boxes=[],seen=new Set()
  ctx.textAlign='center'
  ctx.textBaseline='middle'
  for(const l of labels.sort((a,b)=>b.priority-a.priority)){
    const {name,x,y,angle,fill,size}=l
    if(seen.has(name)||x<0||x>W||y<0||y>H)continue
    if(!l.clips.some(r=>x>=r.x&&x<r.x+r.size&&y>=r.y&&y<r.y+r.size))continue
    ctx.font=(l.priority>60?'600 ':'400 ')+size+'px "Microsoft YaHei",system-ui,sans-serif'
    const w=ctx.measureText(name).width
    const cos=Math.abs(Math.cos(angle)),sin=Math.abs(Math.sin(angle))
    const dx=(w*cos+size*sin)/2+5,dy=(w*sin+size*cos)/2+4
    if(x<dx||x>W-dx||y<dy||y>H-dy||boxes.some(b=>Math.abs(x-b.x)<dx+b.dx&&Math.abs(y-b.y)<dy+b.dy))continue
    if(boxes.length>=250)break
    boxes.push({x,y,dx,dy});seen.add(name)
    ctx.save();ctx.translate(x,y);ctx.rotate(angle)
    ctx.lineWidth=3;ctx.strokeStyle='#ffffffea';ctx.strokeText(name,0,0)
    ctx.fillStyle=fill;ctx.fillText(name,0,0);ctx.restore()
  }
}
