import type { components } from '../api/schema'
import {
  read,
  currentAccount,
  type Asset,
  type GroupPage,
  type TagPage,
} from '../creative-canvas/editor/api.ts'
import { uploadGenerated, uploadFile, type MediaCapabilities } from '../creative-canvas/editor/media.ts'
import {
  createPoseAsset,
  poseWriteAttempt,
  poseRequestFields,
  stagePoseThumbnail,
  readPoseRevision,
  type PoseAssetTarget,
} from '../creative-scene/pose/api.ts'
import type { PoseAsset } from '../creative-scene/pose/library.ts'
import { post } from '../shootdemo/data.ts'
import { request } from '../api/transport.ts'
import type { Take } from './frame.ts'
import { female, male } from './body.ts'
import { itemKinds, seatKinds, type Gear } from './props.ts'
import { humanBones } from '../creative-scene/rig/bones.ts'

export type Origin = { document: string; revision: string; marker: string }
export type Attachment = { version: 1; take?: Take; source?: Origin }
type Reference = Pick<Asset, 'id' | 'content_revision_id'>
export const FOLIO = '分镜收藏'
function path(a: Reference) {
  return '/v11/attachment/' + encodeURIComponent(a.id) + '?rev=' + encodeURIComponent(a.content_revision_id)
}
const vec = (v: unknown, n = 3) => Array.isArray(v) && v.length === n && v.every(Number.isFinite)
const rotationOK = (q: number[]) => vec(q, 4) && Math.abs(Math.hypot(...q) - 1) < 0.002
function validGearLinks(gear: Gear[]) {
  const hands = new Set<string>()
  for (const g of gear) {
    const k = g.link
    if (k === undefined) continue
    if (!k || k.frame !== 0 || k.actor_id !== undefined || !['follow', 'fixed', 'free'].includes(k.mode))
      return false
    if (k.targets !== undefined && !Array.isArray(k.targets)) return false
    const targets = k.targets ?? []
    const held = [...(k.driver ? [k.driver] : []), ...targets]
    if (
      (k.mode === 'follow') !== !!k.driver ||
      (k.mode === 'free') !== !held.length ||
      held.length > 2 ||
      g.two !== (held.length === 2)
    )
      return false
    const p = k.placement
    if ((k.mode !== 'follow') !== !!p) return false
    if (
      p &&
      (!vec(p.position) ||
        !rotationOK(p.rotation) ||
        !vec(p.scale) ||
        p.scale.some((n) => n < 0.001 || n > 100))
    )
      return false
    for (const h of held) {
      if (!h || !humanBones.includes(h.bone) || !vec(h.point) || !vec(h.position) || !rotationOK(h.rotation))
        return false
      if (h.pole !== undefined && !vec(h.pole)) return false
      if (h.position_only !== undefined && typeof h.position_only !== 'boolean') return false
      if (h.bone === 'leftHand' || h.bone === 'rightHand') {
        if (hands.has(h.bone)) return false
        if (h === held[0] && h.bone !== g.side + 'Hand') return false
        hands.add(h.bone)
      } else if (targets.includes(h) || g.two) return false
    }
  }
  return true
}
export function validTake(input: unknown): input is Take {
  const t = input as Take | undefined
  if (!t || !(t.body === female || t.body === male) || !t.pose || !t.lens || !t.light) return false
  const { lens: l, light, seat } = t
  return (
    vec(l.target) &&
    Number.isFinite(l.distance) &&
    l.distance > 0 &&
    l.distance <= 100 &&
    l.mm >= 8 &&
    l.mm <= 800 &&
    Number.isFinite(l.mm) &&
    (!l.sensor || (vec(l.sensor, 2) && l.sensor.every((n) => n > 0 && n <= 500))) &&
    typeof l.aspect === 'string' &&
    /^[1-9]\d{0,3}:[1-9]\d{0,3}$/.test(l.aspect) &&
    +l.aspect.split(':')[0] / +l.aspect.split(':')[1] >= 0.1 &&
    +l.aspect.split(':')[0] / +l.aspect.split(':')[1] <= 10 &&
    [l.yaw, l.elevation, l.roll, light.azimuth, light.height, light.intensity, light.fill, light.rim].every(
      Number.isFinite,
    ) &&
    (!seat ||
      (seatKinds.includes(seat.kind) &&
        vec(seat.pos) &&
        Number.isFinite(seat.yaw) &&
        Number.isFinite(seat.height) &&
        seat.height > 0 &&
        seat.height <= 5)) &&
    Array.isArray(t.gear) &&
    t.gear.length <= 2 &&
    t.gear.every(
      (g) =>
        g &&
        itemKinds.includes(g.kind) &&
        ['left', 'right'].includes(g.side) &&
        [g.roll, g.slide, g.hinge, g.size, g.width].every(Number.isFinite) &&
        typeof g.reverse === 'boolean' &&
        typeof g.two === 'boolean' &&
        g.width > 0 &&
        g.width <= 5 &&
        g.size > 0 &&
        g.size <= 5,
    ) &&
    validGearLinks(t.gear) &&
    typeof t.pose === 'object' &&
    !Array.isArray(t.pose) &&
    Object.entries(t.pose).every(
      ([k, b]) =>
        humanBones.includes(k) &&
        b &&
        typeof b === 'object' &&
        (b.rotation !== undefined || b.position !== undefined) &&
        (!b.rotation || (vec(b.rotation, 4) && Math.abs(Math.hypot(...b.rotation) - 1) < 0.002)) &&
        (!b.position || vec(b.position)),
    )
  )
}
export async function attachment(a: Reference) {
  const meta = await read<Attachment | null>(path(a))
  if (
    meta &&
    (meta.version !== 1 ||
      (meta.take && !validTake(meta.take)) ||
      (meta.source &&
        ![meta.source.document, meta.source.revision, meta.source.marker].every(
          (v) => typeof v === 'string' && /^[A-Za-z0-9_-]+$/.test(v),
        )))
  ) {
    throw Error('分镜结构附件无法识别，原图可在资产库查看')
  }
  return meta
}
export async function attach(ref: Reference, body: Attachment) {
  await request<void>('/creative' + path(ref), { method: 'POST', body: JSON.stringify(body) })
}

export async function getGroup(name: string) {
  const groups = await read<GroupPage>('/asset-groups')
  const previous = groups.items.find((g) => g.name === name && !g.parent_id)
  if (previous) return previous.id
  return (
    await post<components['schemas']['CreativeLibraryResult']>('/asset-groups', {
      name,
      hierarchy_revision: groups.hierarchy_revision,
    } satisfies components['schemas']['CreativeGroupCreatePayload'])
  ).id
}
export async function target(
  title: string,
  description: string,
  groupIDs: string[],
  tags: string[],
  favorite: boolean,
): Promise<PoseAssetTarget> {
  const existing = (await read<TagPage>('/tags')).items
  const dictionary = new Map(existing.map((t) => [t.name.normalize('NFKC').toLowerCase(), t.id]))
  const unique = new Map(tags.map((t) => [t.trim().normalize('NFKC').toLowerCase(), t.trim()]))
  const tagIDs: string[] = [],
    create: NonNullable<PoseAssetTarget['new_tags']> = []
  for (const [key, name] of unique) {
    if (!key) continue
    const id = dictionary.get(key)
    if (id) tagIDs.push(id)
    else create.push({ client_tag_key: crypto.randomUUID(), color: '#549888', name })
  }
  return {
    title: title.trim(),
    description: description.trim(),
    group_ids: [...new Set(groupIDs)],
    tag_ids: tagIDs,
    new_tags: create,
    is_favorite: favorite,
  }
}
export function setFavorite(a: Asset, favorite: boolean) {
  return post('/assets/' + encodeURIComponent(a.id) + '/metadata', {
    expected_revision: a.revision,
    is_favorite: favorite,
  } satisfies components['schemas']['CreativeAssetMetadataPayload'])
}

export async function getPose(a: Asset) {
  if (a.kind !== 'pose' || a.deleted_at || a.unavailable) throw Error('当前姿态不可用')
  const inline = a.content?.payload
  const [asset, meta] = await Promise.all([
    inline && 'pose' in inline && inline.pose
      ? Promise.resolve(inline.pose)
      : readPoseRevision(a.content_revision_id),
    attachment(a),
  ])
  if (asset.rig_kind !== 'humanoid') throw Error('请在原生场景中打开非人形姿态')
  return { title: a.title, description: a.description, asset, guide: meta?.take }
}
export async function savePose(pose: PoseAsset, thumbnail: Blob, dest: PoseAssetTarget) {
  const account = currentAccount()
  if (!account) throw Error('请重新打开本机演示')
  const write = poseWriteAttempt(
    (e) =>
      createPoseAsset(account, {
        ...poseRequestFields(e),
        payload: { pose, thumbnail_upload_id: e.thumbnailUploadId!, target: dest },
      }),
    () => stagePoseThumbnail(thumbnail),
  )
  const result = await write.run()
  return { id: result.asset_id, content_revision_id: result.content_revision_id }
}
export async function savePicture(data: Blob, dest: PoseAssetTarget): Promise<Reference> {
  const upload =
    data instanceof File
      ? await uploadFile(
          data,
          { kind: 'asset', asset: dest },
          await read<MediaCapabilities>('/media-capabilities'),
          () => {},
        )
      : await uploadGenerated(
          new File([data], data.type === 'image/png' ? 'frame.png' : 'frame.jpg', { type: data.type }),
          { kind: 'image', mime: data.type === 'image/png' ? 'image/png' : 'image/jpeg' },
          { kind: 'asset', asset: dest },
        )
  if (upload.publication?.kind !== 'asset') throw Error('未能保存图片，请检查资产库')
  return read<Asset>('/assets/' + encodeURIComponent(upload.publication.id))
}

export async function fromNode(
  source: { canvas: string; id: string; revision: string },
  dest: PoseAssetTarget,
) {
  const result = await post<components['schemas']['CreativeAssetCreateResult']>('/assets/from-canvas-node', {
    canvas_id: source.canvas,
    node_id: source.id,
    expected_data_revision: source.revision,
    target: dest,
  } satisfies components['schemas']['CreativeAssetFromNodePayload'])
  const asset = await read<Asset>('/assets/' + encodeURIComponent(result.asset_id))
  if (!asset.is_favorite) await setFavorite(asset, true)
  return asset
}
