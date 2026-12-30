// Browser-only observation. No app hooks or mock render paths.
export async function instrument(page) {
  await page.addInitScript(() => {
    const t = () => performance.now()
    let next = 0
    const mm = (window.__mm = { events: [], ticks: [], clicks: [], devices: 0, loaf: [], tasks: [] })
    const events = mm.events,
      ids = new WeakMap()
    const tick = () => {
      mm.ticks.push(t())
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
    const record = (window.__mark = (k, ...v) => events.push([t(), k, ...v]))
    const obj = (window.__id = (o) => (!o ? 'none' : ids.get(o) || (ids.set(o, ++next), next)))
    window.__gpu = (gpu, options, start) => {
      const renderer = gpu.renderer
      const dev = renderer.backend.device
      const name =
        (options.role === 'viewport'
          ? 'general'
          : options.output === 'direct'
            ? 'clay'
            : options.canvas?.dataset?.live
              ? 'monitor'
              : options.role) +
        '-' +
        obj(renderer)
      renderer.__tag = name
      record('gpu', name, obj(dev), obj(options.canvas), t() - start, gpu.backend)
      const old = gpu.dispose
      gpu.dispose = function (...args) {
        record('dispose', name)
        return old.apply(this, args)
      }
      if (dev)
        for (const key of [
          'createShaderModule',
          'createRenderPipeline',
          'createRenderPipelineAsync',
          'createComputePipeline',
          'createComputePipelineAsync',
          'destroy',
        ]) {
          const orig = dev[key]
          dev[key] = function (...args) {
            const before = t()
            const res = orig.apply(this, args)
            const dt = t() - before
            record('devicefn', name, key, dt, args[0]?.label?.slice(0, 50))
            return res
          }
        }
    }
    if (window.GPUAdapter) {
      const req = GPUAdapter.prototype.requestDevice
      GPUAdapter.prototype.requestDevice = function (...args) {
        let a = t()
        const f = req.apply(this, args)
        f.then((d) => {
          mm.devices++
          record('requestDevice', obj(d), t() - a)
        })
        return f
      }
    }
    const cp = CanvasRenderingContext2D.prototype,
      orig = cp.drawImage
    cp.drawImage = function (...args) {
      const a = t(),
        r = orig.apply(this, args)
      if (this.canvas.getAttribute('aria-label') === '3D 分镜预演')
        record('clay', obj(this.canvas), obj(args[0]), t() - a)
      return r
    }
    new PerformanceObserver((l) => {
      for (const r of l.getEntries()) mm.tasks.push([r.startTime, r.duration])
    }).observe({ entryTypes: ['longtask'] })
    if (PerformanceObserver.supportedEntryTypes.includes('long-animation-frame'))
      new PerformanceObserver((l) => {
        for (const r of l.getEntries())
          mm.loaf.push([
            r.startTime,
            r.duration,
            r.blockingDuration,
            r.scripts
              .map((s) => [
                s.invoker,
                s.sourceURL.split('/').at(-1)?.split('?')[0],
                s.sourceFunctionName,
                s.duration,
              ])
              .sort((a, b) => b[3] - a[3])
              .slice(0, 4),
          ])
      }).observe({ entryTypes: ['long-animation-frame'] })
    document.addEventListener(
      'click',
      (e) => {
        const b = e.target.closest('.cc-workspace-modes button')
        if (!b) return
        const photo = b.getAttribute('aria-label') === '摄影师模式'
        mm.clicks.push([t(), photo ? 'P' : 'G'])
        record('click', photo)
      },
      true,
    )
    let state
    new MutationObserver(() => {
      const ph = document.querySelector('dialog.ph'),
        c = ph?.querySelector('canvas[data-live]'),
        g = document.querySelector('.cc-scene-viewport canvas')
      const v = [
        !!ph,
        obj(c),
        ph?.querySelector('.ph-monitor')?.getAttribute('aria-busy'),
        obj(g),
        obj(ph?.querySelector('canvas[aria-label="3D 分镜预演"]')),
      ]
      const k = JSON.stringify(v)
      if (state !== k) {
        state = k
        record('ui', ...v)
      }
    }).observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['aria-busy', 'data-live', 'inert'],
    })
  })
  const match =
    /\/src\/(creative-scene\/render\/(gpu|sceneRenderer|deferredBuild)\.ts|creative-scene\/SceneEditor\.tsx|shootphoto\/(Photography\.tsx|LiveCamera\.tsx|StudioScene\.ts))(\?|$)/
  await page.route(match, async (route) => {
    const response = await route.fetch()
    let body = await response.text()
    const patch = (before, after) => {
      if (!body.includes(before)) throw Error('not found ' + before)
      body = body.replace(before, after)
    }
    const path = new URL(route.request().url()).pathname
    if (path.endsWith('/gpu.ts')) {
      patch(
        'const g = await make(options);',
        'const __s=performance.now(); const g = await make(options); globalThis.__gpu?.(g,options,__s);',
      )
    }
    if (path.endsWith('/deferredBuild.ts')) {
      patch(
        'const builder = within(r, lightsNode, s, () => {',
        'const __started=performance.now(); const builder = within(r, lightsNode, s, () => {',
      )
      patch(
        'for (const buildStage of defaultBuildStages) {',
        'const __r = r.__tag; const __n=renderObject.material.name||renderObject.material.type;globalThis.__mark?.("build",__r,__n,performance.now()-__started);for (const buildStage of defaultBuildStages) {',
      )
      patch(
        'builder.setBuildStage(buildStage);',
        'const __time=performance.now();builder.setBuildStage(buildStage);',
      )
      patch(
        'else node.build(builder);\n\t\t\t\t}',
        'else node.build(builder);\n\t\t\t\t} const __dt=performance.now()-__time;if(__dt>0.25)globalThis.__mark?.("stage",__r,__n,__dt,buildStage,shaderStage);',
      )
    }
    if (path.endsWith('/sceneRenderer.ts')) {
      const i = body.indexOf('//# sourceMappingURL')
      body =
        body.slice(0, i) +
        '\n' +
        `
        const __p=SceneRenderer.prototype,__real=__p.render,__dispose=__p.dispose;
        __p.render=function(camera,frame){
          const t=performance.now(),ok=__real.call(this,camera,frame)
          globalThis.__mark?.("draw",this.monitorView ? "monitor-shared" : this.gpu.renderer.__tag,ok,performance.now()-t,frame.engine,window.__id(this),window.__id(this.scene),window.__id(camera),this.built?.key?.slice(0,80),this.gpu.renderer.info.memory.geometries,this.gpu.renderer.info.memory.textures);
          return ok;
        }
        __p.dispose=function(){globalThis.__mark?.("sceneDispose",this.gpu.renderer.__tag,window.__id(this));return __dispose.call(this)}
      ` +
        '\n'
    }
    if (path.endsWith('/StudioScene.ts')) {
      const i = body.indexOf('//# sourceMappingURL')
      body =
        body.slice(0, i) +
        '\n' +
        `
        const __p=StudioScene.prototype,__real=__p.draw,__dispose=__p.dispose;
        __p.draw=function(gpu,...args){
          const t=performance.now(),ok=__real.call(this,gpu,...args);
          globalThis.__mark?.("clayDraw",gpu.renderer.__tag,window.__id(this),performance.now()-t,window.__id(this.scene));return ok;
        }
        __p.dispose=function(){globalThis.__mark?.("clayDispose",window.__id(this));return __dispose.call(this)}
      ` +
        '\n'
    }
    try {
      await route.fulfill({ response, body })
    } finally {
      await response.dispose()
    }
  })
}
export function measure({ clicks, events, ticks }) {
  return clicks.map(([start, mode], i) => {
    const end = clicks[i + 1]?.[0] ?? ticks.at(-1)
    const a = events.filter((e) => e[0] >= start && e[0] < end)
    const first = (fn) => {
      const e = a.find(fn)
      return e ? Math.round(e[0] - start) : null
    }
    const max = (after) =>
      Math.round(
        Math.max(
          0,
          ...ticks
            .slice(1)
            .flatMap((t, j) =>
              t >= start && t < end && (!after || ticks[j] >= start + after) ? [t - ticks[j]] : [],
            ),
        ),
      )
    const draws = a.filter((e) => e[1] === 'draw' && e[3])
    const photo = mode === 'P'
    const monitor = (e) => e[1] === 'draw' && e[2]?.startsWith('monitor') && e[3]
    const main = (e) => (photo && e[1] === 'clay') || (e[1] === 'draw' && e[2]?.startsWith('general') && e[3])
    const general = draws.find(main),
      m = draws.find(monitor)
    return {
      mode,
      first: first(main),
      monitor: first(monitor),
      ready: first((e) => e[1] === 'ui' && e[2] && e[3] !== 'none' && e[4] === 'false'),
      max: max(0),
      after: max(300),
      devices: a.filter((e) => e[1] === 'gpu').map((e) => e[2]),
      created: a.filter((e) => e[1] === 'requestDevice').length,
      compiled: a.filter((e) => e[1] === 'build').length,
      monitorDraws: draws.filter(monitor).length,
      longSSR: a
        .filter((e) => e[1] === 'stage' && e[3] === 'SSRNode.SSR' && e[4] > 200)
        .map((e) => Math.round(e[4])),
      hidden: photo ? 0 : draws.filter(monitor).length,
      scene: general?.[7],
      preview: m?.[7],
      camera: general?.[8],
      monitorCamera: m?.[8],
      memory: general?.slice(10, 12),
      canvases: a.filter((e) => e[1] === 'ui' && e[5] !== 'none').map((e) => e[5]),
    }
  })
}

const gap = (ticks, a, b) =>
  Math.round(Math.max(0, ...ticks.slice(1).map((t, i) => (ticks[i] >= a && t <= b ? t - ticks[i] : 0))))
// Start with the first visible editor frame, excluding route/auth/dev-server load.
// Keep the gaps while the strip is refining visible: the initial monitor alone
// is not a useful measure of whether a cold workspace is responsive.
export function initial({ events, ticks, clicks }) {
  const end = clicks[0]?.[0] ?? ticks.at(-1)
  const ui = events.find((e) => e[1] === 'ui' && e[2])
  const shown = ui?.[0] ?? 0
  const opened = events.filter((e) => e[0] >= shown && e[0] < end)
  const first = (fn) => opened.find(fn)?.[0]
  const monitor = first((e) => e[1] === 'draw' && e[2].startsWith('monitor') && e[3])
  const main = first((e) => e[1] === 'clay' || (e[1] === 'draw' && e[2].startsWith('general') && e[3]))
  const ready = first((e) => e[1] === 'ui' && e[2] && e[4] === 'false' && e[0] >= monitor)
  const diff = (t) => (t === undefined ? null : Math.round(t - shown))
  return {
    opened: Math.round(shown),
    first: diff(main),
    monitor: diff(monitor),
    ready: diff(ready),
    peak: gap(ticks, shown, end),
    stripPeak: gap(ticks, ready, end),
    ssr: opened
      .filter((e) => e[1] === 'stage' && e[3] === 'SSRNode.SSR' && e[5] === 'setup' && e[6] === 'fragment')
      .map((e) => Math.round(e[4])),
    priorDevices: events.filter((e) => e[0] < end && e[1] === 'gpu').map((e) => e[2]),
  }
}
export function report(rows) {
  const pair = (key) => rows.filter((r) => r.mode === key)
  const median = (a, k) => {
    const n = a
      .map((v) => v[k])
      .filter(Number.isFinite)
      .sort((a, b) => a - b)
    return n.length ? (n[Math.floor((n.length - 1) / 2)] + n[Math.floor(n.length / 2)]) / 2 : null
  }
  const summary = (g) => ({
    rounds: g.length,
    main: median(g, 'first'),
    monitor: median(g, 'monitor'),
    ready: median(g, 'ready'),
    longestMedian: median(g, 'max'),
    longest: Math.max(...g.map((x) => x.max)),
    after300: Math.max(...g.map((x) => x.after)),
    memory: g.map((x) => x.memory),
  })
  return {
    general: summary(pair('G')),
    photo: summary(pair('P')),
    hidden: rows.reduce((s, e) => s + e.hidden, 0),
    ssr: rows.flatMap((e) => e.longSSR),
    devices: rows.flatMap((e) => e.devices),
  }
}
