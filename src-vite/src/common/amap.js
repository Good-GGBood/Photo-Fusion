import gcoord from 'gcoord'

// Do not pass file IDs, labels or thumbnails to a third-party script.
export function projectPins(points) {
  return points.flatMap(({ lat, lon, count }, index) => {
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return []
    const [x, y] = gcoord.transform([lon, lat], gcoord.WGS84, gcoord.GCJ02)
    return [{ x, y, index, count: Number(count) || 1 }]
  })
}

export function validKey(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9]{32}$/.test(value)
}

// Executed only in an opaque-origin sandbox. No access to the application DOM,
// app storage, Tauri IPC, or any local photo resources.
function boot() {
  const send = (type, index) => parent.postMessage({ type, index }, '*')
  function start(e) {
    if (e.source !== parent || e.data?.type !== 'start') return
    window.removeEventListener('message', start)
    const { key, security, pins } = e.data
    window._AMapSecurityConfig = { securityJsCode: security }
    window.photoMapLoaded = () => {
      try {
        const center = pins[0] ? [pins[0].x, pins[0].y] : [120.148, 30.25]
        const map = new AMap.Map('scene', {
          viewMode: '2D', zoom: 14, center, resizeEnable: true, showBuildingBlock: true
        })
        map.on('complete', () => send('loaded'))
        map.on('error', () => send('failed'))
        if (pins.length > 1) {
          let west = 180, east = -180, north = -90, south = 90
          for (const { x, y } of pins) {
            west = Math.min(west, x)
            east = Math.max(east, x)
            south = Math.min(south, y)
            north = Math.max(north, y)
          }
          if (east > west || north > south)
            map.setBounds(new AMap.Bounds([west, south], [east, north]), true, [42, 42, 42, 42])
        }
        let markers = []
        function draw() {
          const buckets = new Map()
          const { clientWidth: w, clientHeight: h } = document.getElementById('scene')
          for (const pin of pins) {
            const pixel = map.lngLatToContainer(new AMap.LngLat(pin.x, pin.y))
            if (pixel.x < -35 || pixel.y < -35 || pixel.x > w + 35 || pixel.y > h + 35) continue
            const cell = map.getZoom() >= 18 ? pin.index : Math.floor(pixel.x / 48) + ',' + Math.floor(pixel.y / 48)
            const group = buckets.get(cell) || { pin, count: 0, length: 0 }
            group.count += pin.count
            group.length++
            buckets.set(cell, group)
          }
          if (markers.length) map.remove(markers)
          markers = []
          for (const { pin, count, length } of buckets.values()) {
            const position = [pin.x, pin.y]
            const content = document.createElement('button')
            content.textContent = String(count)
            const marker = new AMap.Marker({ position, content, anchor: 'center' })
            marker.on('click', () => {
              if (length > 1 && map.getZoom() < 18) map.setZoomAndCenter(Math.min(18, map.getZoom() + 2), position)
              else send('pick', pin.index)
            })
            markers.push(marker)
          }
          if (markers.length) map.add(markers)
        }
        map.on('moveend', draw)
        map.on('resize', draw)
        draw()
        for (const [id, step] of [['plus', 1], ['minus', -1]]) {
          document.getElementById(id).onclick = () => map.setZoom(map.getZoom() + step)
        }
      } catch { send('failed') }
    }
    const script = document.createElement('script')
    script.src = 'https://webapi.amap.com/maps?v=2.0&key=' + encodeURIComponent(key) + '&callback=photoMapLoaded'
    script.onerror = () => send('failed')
    document.head.appendChild(script)
  }
  window.addEventListener('message', start)
  send('ready')
}

export const mapFrame = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';script-src 'unsafe-inline' 'unsafe-eval' https://*.amap.com https://*.autonavi.com blob:;style-src 'unsafe-inline' https://*.amap.com;img-src https://*.amap.com https://*.autonavi.com data: blob:;connect-src https://*.amap.com https://*.autonavi.com;worker-src blob:;font-src data: https://*.amap.com;base-uri 'none';form-action 'none'">
<style>body,html,#scene{margin:0;height:100%}button{background:#146451;color:white;border:2px solid white;border-radius:23px;box-shadow:0 2px 6px #0003;min-width:37px;height:37px;font:bold 14px system-ui;cursor:pointer}nav{position:absolute;top:12px;right:12px;display:grid;gap:4px}nav button{background:white;color:#18463f;border-radius:10px;font-size:20px}</style>
<div id="scene"></div><nav><button id="plus">+</button><button id="minus">−</button></nav>
<script>(${boot.toString()})()</script>`
