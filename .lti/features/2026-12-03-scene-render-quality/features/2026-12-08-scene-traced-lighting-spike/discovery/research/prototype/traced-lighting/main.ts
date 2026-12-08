import { classifyWGSL, loadReferenceScene, mountScene, setStatus, wgslModules } from './common.ts'
import { runTrack1, runTrack1Fixups } from './tracks/shadows.ts'
import { runTrack2, runTrack2Fixups } from './tracks/finalGather.ts'
import { runTrack3 } from './tracks/reversedZ.ts'
import { runTrack4 } from './tracks/viewportSwitch.ts'
import { runTrack5, runTrack5Fixups } from './tracks/benchmarks.ts'

async function smoke() {
  setStatus('Running Q3 spike smoke test on cornell...')
  const raw = await loadReferenceScene('cornell')
  raw.render.engine = 'realtime_gi'
  const startIdx = wgslModules().length
  const mounted = await mountScene(raw, { width: 512, height: 341, engine: 'realtime_gi', initTrace: true, warmProbes: true, probeWarmupFrames: 4 })
  try {
    const audit = classifyWGSL(wgslModules().slice(startIdx))
    setStatus(`Smoke OK: backend=${mounted.gpu.backend}, trace=${mounted.base?.state.state}, probes=${mounted.probes?.levels}, modules=${audit.totalModules}`)
    return {
      ok: true,
      backend: mounted.gpu.backend,
      traceState: mounted.base?.state,
      probeLevels: mounted.probes?.levels,
      wgsl: { total: audit.totalModules, maxFragTex: audit.maxFragmentTextures, maxCompTex: audit.maxComputeTextures },
    }
  } finally {
    mounted.dispose()
  }
}

const api = {
  smoke,
  runTrack1,
  runTrack1Fixups,
  runTrack2,
  runTrack2Fixups,
  runTrack3,
  runTrack4,
  runTrack5,
  runTrack5Fixups,
  getWGSL: () => classifyWGSL(wgslModules()),
}

Object.assign(globalThis, { __spike: api, __spikeReady: true })
setStatus('Q3 spike harness ready. Expose window.__spike.{smoke, runTrack1, runTrack1Fixups, runTrack2, ...}')
