// Bundle with esbuild 0.25.12 from the versions in assets/maps/SOURCES.json.
import { VectorTile } from '@mapbox/vector-tile'
import Pbf from 'pbf'
import { gunzipSync } from 'fflate'
export function decode(bytes) {
  if (bytes.length < 18 || bytes[0] !== 31 || bytes[1] !== 139) throw Error('Invalid vector tile')
  const size = new DataView(bytes.buffer, bytes.byteOffset).getUint32(bytes.byteLength - 4, true)
  if (!size || size > 16 * 1024 * 1024) throw Error('Invalid tile length')
  const raw = gunzipSync(bytes, {out: new Uint8Array(size)})
  if (raw.length !== size) throw Error('Invalid vector data')
  return new VectorTile(new Pbf(raw)).layers
}
