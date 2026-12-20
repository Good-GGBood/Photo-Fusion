import type { ThemeColors } from "@/theme";
import rings from "./land-110m.json";

// Made with Natural Earth, public domain, 1:110m land. Polygon rings rounded to 3 decimals.
// https://github.com/nvkelso/natural-earth-vector/blob/v5.1.2/geojson/ne_110m_land.geojson
// SHA-256 of the original 9e0729ee253ca7d7a5c4ae9395fb1902264c5377c52e224d13dd85010e2835d9
const land = JSON.stringify(rings);

/** A locally drawn overview underneath the network tiles, including wrapped longitudes. */
export function overviewLayer(theme: ThemeColors): string {
  return `
  const landRings = ${land}.map(ring => {
    const points = ring.map(([lng,lat]) => map.project([lat,lng], 0));
    return {points, bounds: L.bounds(points)};
  });
  const Overview = L.GridLayer.extend({
    createTile(coords) {
      const tile = document.createElement('canvas');
      tile.width = tile.height = 256;
      const ctx = tile.getContext('2d');
      ctx.fillStyle = '${theme.card}';
      ctx.fillRect(0,0,256,256);
      const scale = 2 ** coords.z;
      const left = coords.x*256, top = coords.y*256;
      // The source is intentionally coarse. Do not imply street-level accuracy.
      if (coords.z <= 8) {
        const bounds = L.bounds([left/scale,top/scale],[(left+256)/scale,(top+256)/scale]);
        ctx.beginPath();
        for (const ring of landRings) {
          if (!bounds.intersects(ring.bounds)) continue;
          ring.points.forEach((pt,i) => {
            const x=pt.x*scale-left, y=pt.y*scale-top;
            if(i) ctx.lineTo(x,y); else ctx.moveTo(x,y);
          });
          ctx.closePath();
        }
        ctx.fillStyle = '${theme.border}';
        ctx.fill('evenodd');
        ctx.lineWidth = 1;
        ctx.strokeStyle = '${theme.muted}';
        ctx.stroke();
      }
      ctx.strokeStyle = '${theme.muted}';
      ctx.globalAlpha = .15;
      ctx.beginPath();
      for (let n=0; n<256; n+=64) {
        ctx.moveTo(n+.5,0); ctx.lineTo(n+.5,256);
        ctx.moveTo(0,n+.5); ctx.lineTo(256,n+.5);
      }
      ctx.stroke();
      return tile;
    }
  });
  new Overview({zIndex: 0, keepBuffer: 1, updateWhenIdle: true}).addTo(map);
  `;
}
