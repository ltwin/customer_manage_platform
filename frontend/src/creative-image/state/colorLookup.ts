// Store an sRGB grid in the document, independent of the source file.
// Red varies fastest both in .cube and in the compositor's table.
export function colorCube(transform: (r: number, g: number, b: number) => number[]) {
  const byte = (n: number) => Math.round(255 * Math.min(1, Math.max(0,n)))
  return Array.from({ length: 17 ** 3 }, (_,i) => {
    const [r,g,b] = transform((i%17)/16, (Math.floor(i/17)%17)/16, Math.floor(i/289)/16)
    return (byte(r)<<16) | (byte(g)<<8) | byte(b)
  })
}

export function parseColorCube(text: string) {
  let size = 0
  const rows: number[][] = []
  const min = [0,0,0], max = [1,1,1]
  for (const line of text.split(/\r?\n/)) {
    const content = line.split('#',1)[0].trim()
    if (!content) continue
    const [key,...args] = content.split(/\s+/)
    if (key === 'TITLE') continue
    if (key === 'LUT_3D_SIZE') {
      const n = Number(args[0])
      if (size || args.length !== 1 || !Number.isInteger(n) || n < 2 || n > 65)
        throw new Error('仅支持 2 至 65 阶的三维 .cube 文件')
      size = n
      continue
    }
    const domain = key === 'DOMAIN_MIN' ? min : key === 'DOMAIN_MAX' ? max : null
    const values = (domain ? args : [key,...args]).map(Number)
    if (values.length !== 3 || !values.every(Number.isFinite)) throw new Error('无效的三维 .cube 文件')
    if (domain) domain.splice(0,3,...values)
    else {
      if (!size || rows.length >= size ** 3) throw new Error('查找表尺寸与数据不符')
      rows.push(values)
    }
  }
  if (!size || rows.length !== size ** 3 || min.some((v,i) => max[i] <= v)) throw new Error('查找表不完整或输入范围无效')
  return colorCube((r,g,b) => {
    const pos = [r,g,b].map((v,i) => Math.max(0, Math.min(1,(v-min[i])/(max[i]-min[i]))) * (size-1))
    const [x,y,z] = pos.map(Math.floor)
    const out = [0,0,0]
    for (let i=0; i<8; i++) {
      const dx = i&1, dy = (i>>1)&1, dz = i>>2
      const w = (1-Math.abs(pos[0]-x-dx)) * (1-Math.abs(pos[1]-y-dy)) * (1-Math.abs(pos[2]-z-dz))
      if (w <= 0) continue
      const row = rows[x + dx + size*(y + dy + size*(z+dz))]
      for (let c=0; c<3; c++) out[c] += row[c] * w
    }
    return out
  })
}
