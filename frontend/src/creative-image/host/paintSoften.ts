import { intersectRect, type IntRect } from '../engine/geometry.ts'

// A tile and its halo see the same immutable pre-stroke surface. Accumulate
// premultiplied values so hidden RGB cannot tint a transparent edge.
export function softenPixels(pixels: Uint8Array, mask: Uint8Array, width: number, radius: number, lockAlpha: boolean) {
  const height = pixels.length / 4 / width
  const horizontal = new Float32Array(pixels.length)
  const span = 2*radius+1
  for (let y=0; y<height; y++) {
    const row = y*width
    for (let c=0; c<4; c++) {
      const value = (x: number) => {
        const i = (row+Math.max(0,Math.min(width-1,x)))*4
        return c===3 ? pixels[i+3] : pixels[i+c]*pixels[i+3]
      }
      let sum = 0
      for (let x=-radius; x<=radius; x++) sum+=value(x)
      for (let x=0; x<width; x++) {
        horizontal[(row+x)*4+c]=sum
        sum += value(x+radius+1)-value(x-radius)
      }
    }
  }
  const out=pixels.slice()
  const column=new Float64Array(4)
  for (let x=0; x<width; x++) {
    column.fill(0)
    const at = (y: number) => (Math.max(0,Math.min(height-1,y))*width+x)*4
    for (let y=-radius;y<=radius;y++) for (let c=0;c<4;c++) column[c]+=horizontal[at(y)+c]
    for (let y=0; y<height; y++) {
      const i=at(y), weight=mask[i+3]/255
      if (weight && (!lockAlpha || pixels[i+3])) {
        const keep=pixels[i+3]*(1-weight)
        const take=weight*(lockAlpha ? pixels[i+3] : column[3]/(span*span))
        if (!lockAlpha) out[i+3]=Math.round(keep+take)
        if (column[3] && out[i+3]) for (let c=0;c<3;c++) {
          out[i+c]=Math.round((keep*pixels[i+c]+take*column[c]/column[3])/(keep+take))
        }
      }
      const head=at(y+radius+1), tail=at(y-radius)
      for (let c=0;c<4;c++) column[c]+=horizontal[head+c]-horizontal[tail+c]
    }
  }
  return out
}

export function padded(tile: IntRect, halo: number, width: number, height: number): IntRect {
  const x = Math.max(0,tile.x-halo)
  const y = Math.max(0,tile.y-halo)
  return { x,y,width:Math.min(width,tile.x+tile.width+halo)-x,height:Math.min(height,tile.y+tile.height+halo)-y }
}

// A shifted layer can extend beyond the canvas. Only read the visible
// part for filtering, then restore the untouched off-canvas source bytes.
export function unpad(pixels: Uint8Array, expanded: IntRect, tile: IntRect, source?: Uint8Array) {
  const result=source?.slice() ?? new Uint8Array(tile.width*tile.height*4)
  const area=intersectRect(expanded,tile)
  if (!area) return result
  for(let y=area.y;y<area.y+area.height;y++) {
    const start=((y-expanded.y)*expanded.width+area.x-expanded.x)*4
    result.set(pixels.subarray(start,start+area.width*4),((y-tile.y)*tile.width+area.x-tile.x)*4)
  }
  return result
}
