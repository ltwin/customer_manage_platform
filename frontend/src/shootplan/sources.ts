import {listShots} from '../creative-scene/shots/api.ts'
import type {Catalog} from '../creative-scene/shots/address.ts'
import {liveSourceKey,shotSource} from '../creative-scene/shots/source.ts'
import { useEffect, useState } from 'react'
import { readScene, type SceneDocument } from '../creative-scene/api.ts'
import { prepareAttached } from '../creative-scene/rig/attachmentRuntime.ts'
import { snapshot, type Plan, type Shot } from '../shootdemo/data.ts'

export type Sources = Record<string, SceneDocument>
export const sourceKey = (s: Shot) => liveSourceKey(s) + s.adopted

/**
 * Loads the live scene of every shot plus the adopted revision each shot
 * points at. Mirrors the V16 editor: `scene@` is the latest scene, `scene@rev`
 * is the frozen edition a shot adopted.
 */
export function useSources(
  plan: Plan | undefined,
  sceneDocuments: string[],
  changed: number,
): { sources: Sources; missing: string[] } {
  const [sources, setSources] = useState<Sources>({})
  const [missing, setMissing] = useState<string[]>([])
  const requestKeys = JSON.stringify(
    Array.from(
      new Set([
        ...sceneDocuments.map((id) => id + '@'),
        ...(plan?.shots ?? []).flatMap((s) => (s.scene ? [liveSourceKey(s), sourceKey(s)] : [])),
      ]),
    ),
  )
  useEffect(() => {
    let dead = false
    const ids = JSON.parse(requestKeys) as string[]
    const ctrl = new AbortController()
    void (async()=>{
      const rows:[string,SceneDocument|undefined][]=[]
      const catalogs=new Map<string,Catalog>()
      const heads=new Map<string,SceneDocument>()
      for(const key of ids){
        if(dead)return
        const [source,rev]=key.split('@')
        const [scene,shot]=source.split('/')
        try{
          const same=heads.get(source)
          if (rev && same?.revision===rev) {
            rows.push([key,same])
            continue
          }
          if(shot&&!rev&&!catalogs.has(scene)) catalogs.set(scene,await listShots(scene,ctrl.signal))
          const d=shot?await shotSource(scene,shot,rev,ctrl.signal,catalogs.get(scene))
            :rev?await snapshot(scene,rev):await readScene(scene,ctrl.signal).then(prepareAttached)
          if(!rev)heads.set(source,d)
          rows.push([key,d])
        }catch{rows.push([key,undefined])}
      }
      if (dead) return
      setMissing(rows.filter(([, d]) => !d).map(([k]) => k))
      setSources((old) =>
        Object.fromEntries(
          rows.flatMap(([k, d]) => (d ? [[k, old[k]?.revision === d.revision && old[k]?.generation===d.generation && old[k]?.title===d.title ? old[k] : d]] : [])),
        ),
      )
    })()
    return () => {
      ctrl.abort()
      dead = true
    }
  }, [requestKeys, changed])
  return { sources, missing }
}
