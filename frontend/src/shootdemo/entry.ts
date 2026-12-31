// The same frontend directory is served by all the local demos. Each port
// has its own API, refresh cookie and database. Choose the origin before auth.
export const demoPorts = {
  v8: 8788,
  v9: 8789,
  v10: 8790,
  v11: 8791,
  v12: 8792,
  v13: 8793,
  v14: 8794,
  v15: 8795,
  v16: 8796,
  v17: 8797,
  v18: 8798,
  v19: 8799,
  v20: 8800,
  v21: 8801,
  v22: 8802,
  v23: 8803,
  v24: 8804,
  v25: 8805,
  v26: 8806,
  v27: 8807,
  v28: 8808,
  v29: 8809,
  v30: 8810,
  v31: 8811,
  v32: 8812,
  v33: 8813,
  v34: 8814,
  v35: 8815,
  v36: 8816,
  v37: 8817,
  v38: 8818,
  v39: 8819,
  v40: 8820,
  v41: 8821,
  v42: 8822,
} as const
export type DemoVersion = keyof typeof demoPorts

export function demoPage(path: string): DemoVersion | undefined {
  const key = /^\/(v\d+)(?:\.html)?\/?$/i.exec(path)?.[1].toLowerCase()
  return key && Object.hasOwn(demoPorts, key) ? (key as DemoVersion) : undefined
}

export const demoURL = (v: DemoVersion) => `http://127.0.0.1:${demoPorts[v]}/${v}.html`

// Only redirect known entry pages. Leave /api, assets and Vite internals on
// their own origin. The browser carries the hash route across the redirect.
export function demoRedirect(server: DemoVersion, request: string) {
  const path = request.split('?', 1)[0]
  const version = path === '/' ? server : demoPage(path)
  if (!version) return
  const search = request.slice(path.length)
  if (version !== server) return demoURL(version) + search
  const page = `/${version}.html`
  if (path !== page) return page + search
}
