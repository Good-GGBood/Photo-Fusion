// Canvas renderer for Photo Fusion's OSM vector layers. Layout labels across
// the entire viewport so that Chinese names aren't cut off at tile seams.
// Regional roads are context, not the focus of a photo map. The map's
// screen zoom is one higher than the 512 px vector tile source level.
export function roadAtZoom(kind,zoom) {
  if(zoom>=13)return true
  if(kind==='motorway')return zoom>=6
  if(kind==='trunk')return zoom>=7
  if(kind==='primary')return zoom>=9
  if(kind==='secondary'||kind==='rail')return zoom>=11
  return kind==='tertiary'&&zoom>=12
}

export function placeAtZoom(name,kind,zoom) {
  if(!name)return 0
  if(kind==='country')return zoom<=5?100:0
  if(kind==='state')return zoom>=4&&zoom<=6?95:0
  if(kind==='city'){
    // Many county seats also use place=city. Keep prefecture names first.
    if(/(县|区|旗|镇|乡|街道)$/.test(name))return zoom>=9?72:0
    return zoom>=6?90:0
  }
  if(kind==='town')return zoom>=11?68:0
  if(kind==='village'||kind==='neighbourhood')return zoom>=15?51:0
  return zoom>=12?60:0
}

export function paintOsm(ctx, tiles, zoom, W, H, viewport={x:0,y:0,w:W,h:H,exclude:[]}) {
  const regional=zoom<=10
  const water='#a7d5e2'
  const major='#f3cd92'
  const land = {
    forest:'#d1e3d3', wood:'#d1e3d3', park:'#bfe2ca', garden:'#bee0c6',
    scrub:'#d7e5cf', grass:'#d7ead3', grassland:'#d7ead3', meadow:'#d7ead3',
    village_green:'#d1e8cb', orchard:'#d4e5cf', farmland:'#eff1e6',
    residential:'#f1f0ed', commercial:'#f3eae2', retail:'#f4e9e2', industrial:'#eae9eb',
    pitch:'#aae0cb', sports_centre:'#aae0cb', playground:'#aae0cb',
    university:'#fffbdc', school:'#fffbdc', college:'#fffbdc', hospital:'#ffe4e4', cemetery:'#c4e0ba'
  }
  const roads = {
    path:[.95,'#df9683'],steps:[1.2,'#e28582'],footway:[1,'#ed827a'],cycleway:[1,'#687bae'],
    track:[1,'#b2916c'],service:[2.6,'#fff','#c7c6c2'],pedestrian:[4,'#eeeef3','#bbb9bf'],
    living_street:[3.3,'#fff','#c6c6c6'],residential:[4.2,'#fff','#c2bfb9'],unclassified:[4.6,'#fff','#c2bfb9'],
    rail:[2.6,'#8a8484','#fcfcf5'],tertiary:[6.4,'#fff','#aba79e'],secondary:[8,'#f7fabf','#b1ac6e'],
    primary:[9,'#fff4d5','#ebd7b3'],trunk:[9.6,'#ffe8b7','#edd3a6'],motorway:[10,major,'#e9bc7c']
  }
  const order=Object.keys(roads)
  const factor=Math.max(.28,Math.min(2.6,2**((zoom-16)*.52)))
  ctx.fillStyle=regional?'#eff3ee':'#f7f5f0'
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
      if(viewport.overview&&(id==='places'||id==='lakes'||id==='pois'))continue
      const layer=layers[id]
      if(!layer || !layer.length)continue
      if((id==='pois'||id==='buildings')&&zoom<14)continue
      if(id==='lakes'&&zoom<11)continue
      const s=size/layer.extent
      // Edge tiles and overscaled streets can be mostly outside the backing
      // canvas. Cull only if every part is beyond the same edge. Allow for
      // round caps and the widest bridge casing at the maximum zoom.
      const partial=x<0||y<0||x+size>W||y+size>H
      const minX=(-20-x)/s,maxX=(W+20-x)/s,minY=(-20-y)/s,maxY=(H+20-y)/s
      for(let i=0;i<layer.length;i++){
        const f=layer.feature(i)
        const name=String(f.properties.name||'').trim().slice(0,36)
        const kind=String(f.properties.kind||'').replace(/_link$/,'')
        if(id==='roads'&&!roadAtZoom(kind,zoom))continue
        if(id==='places'&&!placeAtZoom(name,kind,zoom))continue
        const geo=f.loadGeometry()
        if(partial&&f.type!==1){
          let outside=15
          for(const path of geo){
            for(const p of path){
              outside&=(p.x<minX?1:p.x>maxX?2:0)|(p.y<minY?4:p.y>maxY?8:0)
              if(!outside)break
            }
            if(!outside)break
          }
          if(outside)continue
        }
        if(f.type===1){
          if(!name||!geo.length||!geo[0].length)continue
          const a=geo[0][0]
          const lake=id==='lakes',place=id==='places'
          const tier=place?placeAtZoom(name,kind,zoom):0
          const city=tier>=90
          const state=kind==='state'||kind==='country'
          const metro=kind==='station'
          const green=['park','garden','peak','zoo'].includes(kind)
          const priority=lake?96:place?tier:metro?57:green?65:45
          if(zoom<11&&!place)continue
          labels.push({name,priority,x:x+a.x*s,y:y+a.y*s,angle:0,
            size:lake?15:state?14:city?13:place?12:11.5,city:city&&!state,state,
            fill:lake?'#26678a':state?'#637e74':city?'#354e5d':place?'#576972':metro?'#24649b':green?'#266039':'#884729'})
          continue
        }
        if(id==='roads'){
          const rank=order.indexOf(kind)
          if(rank<0)continue
          const tunnel=f.properties.tunnel && f.properties.tunnel!=='no'
          const bridge=f.properties.bridge && f.properties.bridge!=='no'
          lines.push({geo,rank,s,kind,tunnel,bridge,key:rank+(tunnel?-20:bridge?20:0)})
          if(name && zoom>=13 && rank>=6 && !tunnel){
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
          stroke(zoom<=8?'#b8dbe0':water,regional ? 1:factor*(kind==='river'?5:kind==='canal'?3:1.5))
        }else{
          ctx.fillStyle=id==='water'||id==='ocean'?water:id==='buildings'?'#e8e3dc':land[kind]||'#e9ede6'
          ctx.fill('evenodd')
          if(id==='buildings' && zoom>=15)stroke('#d9d2c8',.5)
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
    function stroke(color,width,dash){
      ctx.strokeStyle=color
      ctx.lineWidth=width
      if(dash)ctx.setLineDash(dash)
      ctx.stroke()
      if(dash)ctx.setLineDash([])
    }
    lines.sort((a,b)=>a.key-b.key)
    for(const {geo,s,rank,kind,tunnel,bridge} of lines){
      const [w,fill,edge]=roads[kind],width=w*factor
      trace(geo,s)
      if(zoom<=12){
        const highway=kind==='motorway'||kind==='trunk'
        const thin=zoom<=7?1.05:zoom<=9?1.15:zoom<=10?1.35:1.8
        const tint=kind==='motorway'?'#e6ceac':kind==='trunk'?'#e7d9bf':'#dcdcd2'
        if(zoom>=9&&highway)stroke('#fffefa',thin+1.2)
        stroke(tint,highway?thin:thin*.65)
        continue
      }
      if(tunnel){stroke('#80919a99',Math.max(1,width*.4),[4,4]);continue}
      if(edge)stroke(bridge?'#a59989':edge,width+factor*1.3)
      stroke(fill,width,rank<5?[2,3]:null)
      if(kind==='rail')stroke('white',width*.55,[7,7])
    }
    ctx.restore()
    for(let i=firstLabel;i<labels.length;i++)labels[i].clips=clips
  }
  if(viewport.overview)return
  // Work in the visible viewport, not the padded backing store. Labels
  // outside it must not displace text on screen or be sliced at the bezel.
  const {x:left,y:top,w,h,exclude}=viewport
  const boxes=exclude.slice(),seen=new Set()
  const pins=regional?exclude.filter(b=>b.pin):[]
  const maxLabels=Math.min(180,Math.max(4,Math.floor(w*h/(zoom<=7?15000:regional?10800:zoom<14?6800:5000))))
  const gapX=regional?13:6,gapY=regional?10:5
  ctx.textAlign='center'
  ctx.textBaseline='middle'
  const distance=l=>Math.hypot(l.x-left-w/2,l.y-top-h/2)
  const visible=labels.filter(l=>l.x>=left&&l.x<=left+w&&l.y>=top&&l.y<=top+h&&
    l.clips.some(r=>l.x>=r.x&&l.x<r.x+r.size&&l.y>=r.y&&l.y<r.y+r.size))
  // A dot for the city centre can be hidden by a photo pin. In that case
  // anchor the name next to the pin and still check it against every box.
  for(const pin of pins){
    let closest,dist=Infinity
    for(const l of visible){
      if(!(l.city||l.state)||l.pin||l.x<pin.x||l.x>pin.x+pin.w||l.y<pin.y||l.y>pin.y+pin.h)continue
      const d=Math.hypot(l.x-pin.x-pin.w/2,l.y-pin.y-pin.h/2)
      if(d<dist){dist=d;closest=l}
    }
    if(closest){closest.pin=pin;closest.priority+=12}
  }
  for(const l of visible.sort((a,b)=>b.priority-a.priority||distance(a)-distance(b))){
    if(seen.size>=maxLabels)break
    const {name,x,y,angle,fill,size}=l
    if(seen.has(name))continue
    ctx.font=(l.priority>=90?'600 ':'400 ')+size+'px "Microsoft YaHei",system-ui,sans-serif'
    const width=ctx.measureText(name).width
    const cos=Math.abs(Math.cos(angle)),sin=Math.abs(Math.sin(angle))
    const dx=(width*cos+size*sin)/2,dy=(width*sin+size*cos)/2
    const pin=l.pin
    const dot=l.city&&regional&&!pin
    const choices=pin?[
      [pin.x+pin.w+gapX+dx-x,0],[pin.x-gapX-dx-x,0],
      [0,pin.y-gapY-dy-y],[0,pin.y+pin.h+gapY+dy-y],
    ]:dot?[[dx+7,0],[-dx-7,0],[0,-dy-7],[0,dy+7]]:[[0,0]]
    for(const [ox,oy] of choices){
      const cx=x+ox,cy=y+oy
      const x0=dot?Math.min(x-3,cx-dx):cx-dx,x1=dot?Math.max(x+3,cx+dx):cx+dx
      const y0=dot?Math.min(y-3,cy-dy):cy-dy,y1=dot?Math.max(y+3,cy+dy):cy+dy
      if(x0<left+7||x1>left+w-7||y0<top+7||y1>top+h-7)continue
      if(boxes.some(b=>x1+gapX>b.x&&x0-gapX<b.x+b.w&&y1+gapY>b.y&&y0-gapY<b.y+b.h))continue
      boxes.push({x:x0,y:y0,w:x1-x0,h:y1-y0})
      seen.add(name)
      ctx.save()
      if(dot){
        ctx.beginPath();ctx.arc(x,y,2.5,0,Math.PI*2)
        ctx.strokeStyle='white';ctx.lineWidth=2.5;ctx.stroke()
        ctx.fillStyle='#829b9d';ctx.fill()
      }
      ctx.translate(cx,cy);ctx.rotate(angle)
      ctx.lineWidth=3;ctx.strokeStyle='#fffffff2';ctx.strokeText(name,0,0)
      ctx.fillStyle=fill;ctx.fillText(name,0,0);ctx.restore()
      break
    }
  }
}
