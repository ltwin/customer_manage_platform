import { useEffect, useState } from 'react'
import { readScene, type SceneDocument } from '../creative-scene/api.ts'
import { prepareAttached } from '../creative-scene/rig/attachmentRuntime.ts'
import { snapshot, type Plan, type Shot } from '../shootdemo/data.ts'

export type Sources = Record<string, SceneDocument>
export const sourceKey = (s: Shot) => s.scene + '@' + s.adopted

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
        ...(plan?.shots ?? []).flatMap((s) => (s.scene ? [s.scene + '@', sourceKey(s)] : [])),
      ]),
    ),
  )
  useEffect(() => {
    let dead = false
    const ids = JSON.parse(requestKeys) as string[]
    void Promise.all(
      ids.map(async (key) => {
        const [scene, rev] = key.split('@')
        try {
          return [
            key,
            await (rev ? snapshot(scene, rev) : readScene(scene).then(prepareAttached)),
          ] as const
        } catch {
          return [key, undefined] as const
        }
      }),
    ).then((rows) => {
      if (dead) return
      setMissing(rows.filter(([, d]) => !d).map(([k]) => k))
      setSources((old) =>
        Object.fromEntries(
          rows.flatMap(([k, d]) => (d ? [[k, old[k]?.revision === d.revision ? old[k] : d]] : [])),
        ),
      )
    })
    return () => {
      dead = true
    }
  }, [requestKeys, changed])
  return { sources, missing }
}
