import { discardCandidate, uploadGenerated } from '../../creative-canvas/editor/media.ts'
import { iframeFactory, SandboxHost } from '../sandbox/host.ts'
import { renderThumbnail } from '../sandbox/thumbnail.ts'
import { SceneExecutor } from './executor.ts'
import type { JobApi } from './jobs.ts'
import type { PageRunner } from './launcher.ts'
import { readScene } from '../api.ts'
import { renderShots } from './exportShots.ts'
import { loadModels } from './loadModels.ts'
import { defaultPoseDeps, solvePose } from '../pose/solvePose.ts'
import { openShooter, renderView } from './render.ts'
import { backgroundTicker } from './ticker.ts'

// The executor as a page runs it, loaded (with three.js) on the first job:
// its own sandbox frame, started with the first bake, and Worker-paced
// timers for renewals, upload polling and sandbox timeouts, so a hidden tab
// keeps its pace.

import { shotVersion } from '../shots/api.ts'
import type { ShotRef } from '../shots/address.ts'
const pinned = (s?:ShotRef) => async (id:string)=>{
  if(!s)return readScene(id)
  const doc=await shotVersion(id,{id:s.shot_id,generation:s.generation??0},s.revision)
  if(doc.generation!==s.generation || doc.trashed_at)throw Error('任务所属分镜已变更')
  return doc
}

export function createPageExecutor(api: JobApi, deviceLost: () => void): PageRunner {
  const ticker = backgroundTicker()
  let sandbox: SandboxHost | null = null
  const executor = new SceneExecutor({
    api,
    ticker,
    compile: (input) => {
      sandbox ??= new SandboxHost(iframeFactory(document.body), undefined, ticker.after)
      return sandbox.compile(input)
    },
    thumbnail: renderThumbnail,
    upload: (file, declared, signal) => uploadGenerated(file, declared, { kind: 'staged' }, signal, ticker.wait),
    uploadExport: (file, declared, target, signal) => uploadGenerated(file, declared, { kind: 'staged', scene_export: target }, signal, ticker.wait),
    discard: (upload) =>
      upload.publication?.kind === 'candidate' ? discardCandidate(upload.publication.id, upload.publication.revision) : Promise.resolve(),
    render: (documentID, request, source) => renderView(documentID, request, pinned(source)),
    replaced: async (documentID, objectID,source) => {
      const doc = await pinned(source)(documentID)
      const revision = doc.scene.objects.find((o) => o.id === objectID)?.model?.content_revision_id
      return (revision && doc.models[revision]) || null
    },
    exportImages: (documentID, plan,source) =>
      renderShots({ read: pinned(source), loadModels: (doc) => loadModels(doc.scene, doc.models), open: (doc, look) => openShooter(doc.scene, doc.models, look) }, documentID, plan),
    solvePose: (documentID, request,source) => solvePose(documentID, request, {...defaultPoseDeps,read:pinned(source)}),
    deviceLost,
  })
  return {
    run: (job) => executor.run(job),
    dispose: () => {
      sandbox?.dispose()
      sandbox = null
    },
  }
}
