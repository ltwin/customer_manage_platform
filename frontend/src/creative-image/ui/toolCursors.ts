// Native cursors keep the hotspot aligned even when the GPU is reading a cold tile.
function icon(path: string, x: number, y: number, fill = '') {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28">
    <g fill="none" stroke-linejoin="round" stroke-linecap="round">
      <path d="${path}" stroke="white" stroke-width="3.7"/>
      <path d="${path}" stroke="#111" stroke-width="1.7"/>
    </g>${fill}</svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${x} ${y}, crosshair`
}

export const toolCursors = {
  eyedropper: icon('M3 24l1-5L15 8l4 4L8 23z M13 6l8 8 M15 8l4-4a3 3 0 0 1 4 4l-4 4 M7 19l2 2', 3, 24),
  bucket: icon('M3 14L13 4l9 9-10 10z M11 11L5 5 M6 16h13 M23 16q-5 7 0 8q5-1 0-8z', 23, 24),
  gradient: icon('M2 5h8 M6 1v8 M9 10h16v13H9z', 6, 5, `
    <defs><linearGradient id="r"><stop stop-color="#111"/><stop offset="1" stop-color="white"/></linearGradient></defs>
    <path d="M10 11h14v11H10z" fill="url(#r)"/>`),
}
