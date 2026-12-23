// Node, no dependencies. Compare a 1/4-diameter dab train with swept cross-sections.
// One column of interior AA, including an off-grid centre and an oblique path.
const smooth = t => 1 - t * t * (3 - 2 * t)
const tip = (r, d, soft) => d >= r ? 0 : soft ? smooth(d / r) : 1
const cdf = (x, a, b) => {
  const t = Math.max(0, (a + b) / 2 - Math.abs(x))
  const area = b < 1e-5 ? t : t < b ? t*t / (2*a*b) : (t - b / 2) / a
  return x > 0 ? 1 - area : area
}
function strip(y, r, a, b, soft) {
  const band = radius => cdf(y + radius, a, b) - cdf(y - radius, a, b)
  if (!soft) return band(r)
  // Integrate a cubic falloff as nested opaque strips.
  let sum = 0
  for (let i = 0; i < 8; i++) sum += (smooth(i/8) - smooth((i+1)/8)) * band(r * (i + .5)/8)
  return sum
}
function sample(n, y, r, a, b, soft, step = 0) {
  let sum = 0
  for (let i=0; i<n; i++) for (let j=0; j<n; j++) {
    const x = (i+.5)/n-.5, v = (j+.5)/n-.5
    const normal = y+a*v+b*x, tangent = a*x-b*v
    if (!step) sum += tip(r, Math.abs(normal), soft)
    else {
      let alpha = 0
      for (let k=-5; k<=5; k++) alpha += (1-alpha)*tip(r, Math.hypot(normal,tangent - step*(k+.5)), soft)
      sum += alpha
    }
  }
  return sum/(n*n)
}
for (const soft of [false,true]) for (const width of [.5,1,2]) {
  const worst = [0,0,0]
  for (const angle of [0,Math.PI/6,Math.PI/4]) for (let dy=0; dy<=2; dy+=.125) {
    const args = [dy,width/2,Math.cos(angle),Math.sin(angle),soft]
    const ref = sample(128,...args)
    ;[sample(64,...args),sample(32,...args,width/4),strip(...args)].forEach((v,i)=>{
      worst[i]=Math.max(worst[i],Math.abs(ref-v))
    })
  }
  console.log({soft,width, maxError8:worst.map(v=>+(255*v).toFixed(2))})
}
