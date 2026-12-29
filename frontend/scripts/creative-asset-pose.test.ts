import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import ts from 'typescript'
import type { Asset } from '../src/creative-canvas/editor/api.ts'
import { isCanvasAsset, posePlacementNotice } from '../src/creative-canvas/editor/assetPlacement.ts'
import { placementBatch } from '../src/creative-canvas/assets/placement.ts'
import { assetPoseRows, builtinPoseRows } from '../src/creative-canvas/viewer/poseInfo.ts'
import { builtinPose } from '../src/creative-scene/pose/builtin.ts'

const pose: Asset = {
  id: 'pose', kind: 'pose', title: '站姿', description: '', rating: null, revision: '1',
  content_id: 'content', content_revision_id: 'revision', palette: [], is_favorite: false,
  unavailable: false, created_at: '2026-11-27T00:00:00Z', deleted_at: null, purge_after: null,
  group_ids: [], tag_ids: [],
}

test('a pose cannot generate canvas nodes by itself or in a batch', () => {
  const image: Asset = { ...pose, id: 'image', kind: 'image' }
  const notice = '姿态只能用到 3D 场景里的带骨骼角色上'
  assert.equal(posePlacementNotice, notice)
  assert.equal(isCanvasAsset(pose), false)
  for (const selection of [[pose], [image, pose]]) {
    assert.throws(() => placementBatch(selection, [], '1', ['node'], 'change'), { message: notice })
  }
  const batch = placementBatch([image], [], '1', ['node'], 'change')
  assert.equal(batch.actions[0].type, 'add_node')
})

test('account and built-in pose information includes coverage and attribution', () => {
  const rows = Object.fromEntries(assetPoseRows({
    ...pose,
    pose: {
      rig_kind: 'skeleton', skeleton_fingerprint: 's1-0123456789abcdef', bone_count: 3,
      regions: [], has_hips_position: false, has_fingers: false,
      source: { model_name: '机器人', document_id: 'scene', frame: 0 },
    },
  }))
  assert.equal(rows['骨架种类'], '非人形骨架')
  assert.equal(rows['骨架指纹'], 's1-0123456789abcdef')
  assert.equal(rows['收录骨骼'], 3)
  assert.equal(rows['骨盆位移'], '未收录')
  assert.equal(rows['来源模型'], '机器人')
  assert.equal(rows['来源场景'], 'scene')
  assert.equal(rows['分镜帧'], 0)
  const builtin = Object.fromEntries(builtinPoseRows(builtinPose('fist_right@1')!))
  assert.equal(builtin['涉及部位'], '手指')
  assert.equal(builtin['骨架种类'], '标准人形')
  assert.equal(builtin['许可'], 'CC0')
  assert.ok(builtin['说明'])
})

const canvas = fileURLToPath(new URL('../src/creative-canvas/', import.meta.url))
const source = (at: string) => ts.createSourceFile(at, readFileSync(at, 'utf8'), ts.ScriptTarget.Latest, true)

test('asset routes and pose viewers have no eager 3D dependencies, and pose rendering never enters the lazy 3D stages', () => {
  const visited = new Set<string>()
  function visit(path: string) {
    if (visited.has(path)) return
    visited.add(path)
    const ast = source(path)
    for (const stmt of ast.statements) {
      if (!(ts.isImportDeclaration(stmt) || ts.isExportDeclaration(stmt))) continue
      if (ts.isImportDeclaration(stmt) && stmt.importClause?.isTypeOnly) continue
      if (ts.isExportDeclaration(stmt) && stmt.isTypeOnly) continue
      if (!stmt.moduleSpecifier || !ts.isStringLiteral(stmt.moduleSpecifier)) continue
      const name = stmt.moduleSpecifier.text
      assert.doesNotMatch(name, /^(?:three(?:\/|$)|@react-three\/|three-)/, `${path}: ${name}`)
      if (!name.startsWith('.')) continue
      const resolved = resolve(dirname(path), name)
      const file = [resolved, `${resolved}.ts`, `${resolved}.tsx`, resolve(resolved, 'index.ts')].find((at) => /\.tsx?$/.test(at) && existsSync(at))
      if (file) visit(file)
    }
  }
  for (const entry of [
    'assets/AssetsPage.tsx',
    'viewer/AssetInfoPanel.tsx',
    'viewer/MediaViewer.tsx',
    'viewer/assemblyInfo.ts',
    'editor/SaveModelDialog.tsx',
  ]) visit(resolve(canvas, entry))
  visit(resolve(canvas, '../creative-scene/assembly/plan.ts'))
  visit(resolve(canvas, '../creative-scene/saveModel.ts'))

  const viewer = readFileSync(resolve(canvas, 'viewer/MediaViewer.tsx'), 'utf8')
  assert.match(viewer, /item\.kind === 'pose' \? \(\s*<PoseStage/)
  const stage = viewer.slice(viewer.indexOf('function PoseStage'), viewer.indexOf('function CharacterStage'))
  assert.match(stage, /useMediaURL\(item\.content\?\.id, item\.content\?\.media, 'thumbnail'/)
  assert.match(stage, /item\.builtinPoseThumbnail \?\? ticket\.url/)
  assert.doesNotMatch(stage, /import\(|ModelPreview|MaterialPreview|WebGPU/)
})
