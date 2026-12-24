import { UserRoundPlus } from 'lucide-react'
import CharacterDialog from './CharacterDialog.tsx'
import { useAssetImport } from './AssetImport.tsx'
import TrashControls from './TrashControls.tsx'
import AssetViewer from '../viewer/AssetViewer.tsx'
import BuiltinViewer, { BuiltinModelViewer, BuiltinPoseViewer } from '../viewer/BuiltinViewer.tsx'
import BuiltinBrowser, { BuiltinModelBrowser, BuiltinPoseBrowser, BuiltinTags } from './BuiltinBrowser.tsx'
import { browseBuiltinPoses, type BuiltinMaterial } from './builtin.ts'
import type { BuiltinPose } from '../../creative-scene/pose/builtin.ts'
import type { BuiltinModel } from '../../creative-scene/models/catalog.ts'
import { useOrganization } from './useOrganization.tsx'
import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import * as api from '../editor/api.ts'
import CanvasContextMenu, {
  type CanvasMenuItem,
} from '../editor/CanvasContextMenu.tsx'
import '../editor/workspace.css'
import '../editor/library.css'
import { useCreativeShell, useSidebarRefresh } from '../home/creativeShell.ts'
import AssetBrowser from './AssetBrowser.tsx'
import AssetInspector from './AssetInspector.tsx'
import LibraryTree from './LibraryTree.tsx'
import BatchBar, { type Action } from './BatchBar.tsx'
import type { Point } from './popover.ts'
import { assetMenuItems } from './assetMenu.tsx'
import { useTreeCommands } from './useTreeCommands.ts'
import { useActions } from './useActions.ts'
import { clickSelection, type Modifiers, type Selection } from './selection.ts'
import {
  blank,
  enter,
  readPrefs,
  readQuery,
  writePrefs,
  writeQuery,
  type LibraryQuery,
} from './query.ts'
import { useAssetList, useCatalog } from './useLibrary.ts'
import './assets.css'
import './organize.css'

type Menu = { at: Point; items: CanvasMenuItem[]; label: string }
const newer = (a: api.Asset, b?: api.Asset) =>
  !b || BigInt(a.revision) >= BigInt(b.revision)
export default function AssetsPage() {
  const account = api.currentAccount()
  return account ? (
    <Assets key={account} account={account} />
  ) : (
    <main>请先登录</main>
  )
}
function Assets({ account }: { account: string }) {
  const [params, setParams] = useSearchParams()
  const incoming = readQuery(params)
  // 内置的品类和标签只在本地使用，不把它们当作账号的分组和标签传给上传、查询。
  const builtinMaterialsView = params.get('source') === 'builtin'
  const builtinModelsView = params.get('source') === 'builtin-models'
  const builtinPosesView = incoming.kind === 'pose' && params.get('source') === 'builtin-poses'
  const builtin = builtinMaterialsView || builtinModelsView || builtinPosesView
  const query = builtin ? blank() : incoming
  const mine = useRef<Partial<Record<'pose' | 'model', LibraryQuery>>>({})
  const [poseFilter, setPoseFilter] = useState(() => builtinPosesView ? incoming : blank())
  const presets = builtinPosesView ? browseBuiltinPoses(poseFilter) : null
  const switchingToBuiltin = useRef(false)
  switchingToBuiltin.current = builtin
  const [builtinPoseViewer, setBuiltinPoseViewer] = useState<{
    items: BuiltinPose[]
    initialID: string
  } | null>(null)
  const [builtinViewer, setBuiltinViewer] = useState<{
    items: BuiltinMaterial[]
    initialID: string
  } | null>(null)
  const [characterDialog, setCharacterDialog] = useState<{ views?: string[]; asset?: api.Asset } | null>(null)
  const [builtinModelViewer, setBuiltinModelViewer] = useState<{
    items: BuiltinModel[]
    initialID: string
  } | null>(null)
  const [refresh, setRefresh] = useState(0)
  const reload = () => setRefresh((n) => n + 1)
  const [prefs, setPrefs] = useState(readPrefs)
  const [selection, setSelection] = useState<Selection>({
    ids: [],
    anchor: null,
  })
  const [viewer, setViewer] = useState<{
    items: api.Asset[]
    initialID: string
  } | null>(null)
  const returnFocus = useRef<string | null>(null)
  const [menu, setMenu] = useState<Menu | null>(null)
  const { catalog, error: catalogError } = useCatalog(refresh)
  const rawList = useAssetList(query, refresh, !builtin)
  const actions = useActions(account, reload)
  useEffect(() => {
    if (viewer || !returnFocus.current || rawList.refreshing) return
    const frame = requestAnimationFrame(() => {
      const id = returnFocus.current
      if (!id) return
      const card =
        document.querySelector<HTMLElement>(
          `[data-asset="${CSS.escape(id)}"]`,
        ) ?? document.querySelector<HTMLElement>('.al-tile, .al-board')
      card?.focus({ preventScroll: true })
      returnFocus.current = null
    })
    return () => cancelAnimationFrame(frame)
  }, [viewer, rawList.page, rawList.refreshing])

  const known = useRef(new Map<string, api.Asset>())
  for (const a of rawList.page?.items ?? [])
    if (newer(a, known.current.get(a.id))) known.current.set(a.id, a)
  const actual = (a: api.Asset) => {
    const patch = actions.overrides.get(a.id)
    return patch && newer(patch, a) ? patch : a
  }
  const list = {
    ...rawList,
    page: rawList.page
      ? {
          ...rawList.page,
          items: rawList.page.items
            .map(actual)
            .filter((a) =>
              query.view === 'trash' ? !!a.deleted_at : !a.deleted_at,
            ),
        }
      : null,
  }
  const selected = selection.ids.flatMap((id) => {
    const a = known.current.get(id)
    return a ? [actual(a)] : []
  })
  const clear = () => setSelection({ ids: [], anchor: null })
  const organization = useOrganization({
    account,
    catalog,
    actions,
    actual: (a) =>
      actual(newer(a, known.current.get(a.id)) ? a : known.current.get(a.id)!),
    onTrash: clear,
    onPurge: () => setViewer(null),
  })
  const { metadata, organize, popup, confirm, setPopup } = organization
  const action = (kind: Action, at: Point, assets = selected) =>
    organization.action(kind, at, assets)
  const importer = useAssetImport({
    account,
    group: query.group,
    actions,
    blocked:
      actions.blocked ||
      !!viewer ||
      !!characterDialog ||
      !!builtinViewer ||
      !!builtinModelViewer ||
      !!builtinPoseViewer ||
      !!popup ||
      !!confirm ||
      !!menu,
    onDone: reload,
    onStart: () => {
      if (
        builtin ||
        (!query.group && query.view !== 'all' && query.view !== 'recent')
      )
        go(enter(query, 'all'), true)
    },
  })
  const blocked = actions.blocked || selected.length > 100
  useSidebarRefresh(refresh)
  const navigationBlocked = actions.blocked || importer.busy || !!characterDialog
  const { setNavigationBlocked, assetAction, builtinAction, builtinPosePreview } = useCreativeShell()
  useEffect(() => {
    setNavigationBlocked(navigationBlocked)
    return () => setNavigationBlocked(false)
  }, [navigationBlocked, setNavigationBlocked])
  function pick(id: string | null, keys: Modifiers = {}) {
    if (!id) return clear()
    setSelection((s) =>
      clickSelection(s, id, list.page?.items.map((a) => a.id) ?? [], keys),
    )
  }
  function go(next: LibraryQuery, push = false) {
    clear()
    setPopup(null)
    setParams(writeQuery(next), { replace: !push })
  }
  function openBuiltin(source: 'builtin' | 'builtin-models' | 'builtin-poses') {
    if (query.kind === 'pose' || query.kind === 'model') mine.current[query.kind] = query
    switchingToBuiltin.current = true
    clear()
    setPopup(null)
    setParams(source === 'builtin-poses' ? { kind: 'pose', source } : { source })
  }
  const openPoses = () => openBuiltin('builtin-poses')
  const openModels = () => openBuiltin('builtin-models')
  const openMine = (kind: 'pose' | 'model') => go(mine.current[kind] ?? { ...blank(), kind }, true)
  const queryKey = writeQuery(query).toString()
  useEffect(() => {
    clear()
    setPopup(null)
  }, [queryKey, setPopup])
  useEffect(() => {
    const old = document.title
    document.title = '资产库 · 创意空间'
    return () => {
      document.title = old
    }
  }, [])
  useEffect(() => {
    const visible = () => {
      if (document.visibilityState === 'visible') reload()
    }
    document.addEventListener('visibilitychange', visible)
    return () => document.removeEventListener('visibilitychange', visible)
  }, [])

  function canCreateCharacter(assets: api.Asset[]) {
    return !actions.blocked && assets.length >= 1 && assets.length <= 4 &&
      assets.every((item) => item.kind === 'image' && !item.deleted_at && !item.unavailable)
  }
  function createCharacter(assets: api.Asset[] = []) {
    setCharacterDialog({ views: [...new Set(assets.map((item) => item.content_revision_id))] })
  }

  const createCharacterAction = canCreateCharacter(selected) ? (
    <button type="button" className="btn" onClick={() => createCharacter(selected)}>
      <UserRoundPlus size={14} /> 创建角色卡
    </button>
  ) : null
  const additional = assetAction && selected.length === 1 && !navigationBlocked &&
    !selected[0].deleted_at && !selected[0].unavailable ? assetAction(selected[0]) : null
  const selectionAction = additional ? <>{additional}{createCharacterAction}</> : createCharacterAction
  function assetMenu(asset: api.Asset, at: Point) {
    const assets = selection.ids.includes(asset.id) ? selected : [asset]
    if (!selection.ids.includes(asset.id)) pick(asset.id)
    const menu = assetMenuItems({
      assets,
      blocked: actions.blocked,
      group: query.group,
      onAction: (kind) => action(kind, at, assets),
      onRemoveFromGroup: () => organize(assets, 'group', query.group, false),
    })
    if (menu) {
      if (canCreateCharacter(assets))
        menu.items.unshift({
          label: '创建角色卡',
          icon: <UserRoundPlus size={14} />,
          action: () => createCharacter(assets),
        })
      setMenu({ at, ...menu })
    }
  }
  const tree = useTreeCommands({
    account,
    catalog,
    actions,
    organization,
    query,
    go,
    resolve: (ids) =>
      ids.flatMap((id) => {
        const a = known.current.get(id)
        return a ? [actual(a)] : []
      }),
  })
  // 按键只作用于素材选择；输入框、弹层和菜单有各自的键盘行为。
  const keyboard = useRef<(e: KeyboardEvent) => void>(() => {})
  keyboard.current = (e) => {
    const target = e.target instanceof Element ? e.target : null
    if (
      e.isComposing ||
      target?.closest(
        'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="alertdialog"], [role="menu"]',
      ) ||
      importer.open ||
      builtin ||
      viewer ||
      popup ||
      confirm ||
      menu
    )
      return
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault()
      setSelection({
        ids: list.page?.items.map((a) => a.id) ?? [],
        anchor: selection.anchor,
      })
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      clear()
      return
    }
    if (
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      /^[0-5]$/.test(e.key) &&
      selected.length &&
      !blocked
    ) {
      e.preventDefault()
      actions.rate(selected, Number(e.key) || null)
    }
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => keyboard.current(e)
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [])
  return (
    <>
      <main
        aria-busy={actions.busy}
        className={`cs-main al-page${prefs.inspector && !builtin ? '' : ' no-inspector'}`}
      >
        <LibraryTree
          importButton={importer.button()}
          query={query}
          catalog={catalog}
          error={catalogError}
          facets={list.facets}
          onView={(v) => go(enter(query, v), true)}
          onGroup={(id) => go(enter(query, 'all', id), true)}
          onTag={(id) =>
            go({
              ...query,
              tags: query.tags.includes(id)
                ? query.tags.filter((t) => t !== id)
                : [...query.tags, id],
            })
          }
          {...tree}
          blocked={actions.blocked}
          builtin={builtinMaterialsView}
          onBuiltin={() => openBuiltin('builtin')}
          builtinFilters={
            presets ? (
              <BuiltinTags list={presets} filter={poseFilter} change={setPoseFilter} />
            ) : builtinModelsView ? (
              <section className="al-sec">
                <header>使用模型</header>
                <p className="al-sec-empty">
                  {builtinAction
                    ? '打开武器或手持道具，选择左手或右手试用。场景道具可以直接放入分镜预演。'
                    : '打开模型查看尺寸、材质和定位。内置原件只读，可在 3D 场景中调整实例。'}
                </p>
              </section>
            ) : undefined
          }
          builtinPoses={builtinPosesView}
          onBuiltinPoses={openPoses}
          builtinModels={builtinModelsView}
          onBuiltinModels={openModels}
        />
        {presets ? (
          <BuiltinPoseBrowser
            size={prefs.size}
            list={presets}
            filter={poseFilter}
            change={setPoseFilter}
            onMine={() => openMine('pose')}
            onOpen={(items, initialID) => setBuiltinPoseViewer({ items, initialID })}
          />
        ) : builtinModelsView ? (
          <BuiltinModelBrowser
            size={prefs.size}
            onMine={() => openMine('model')}
            onOpen={(items, initialID) =>
              setBuiltinModelViewer({ items, initialID })
            }
          />
        ) : builtin ? (
          <BuiltinBrowser
            size={prefs.size}
            onOpen={(items, initialID) =>
              setBuiltinViewer({ items, initialID })
            }
          />
        ) : (
        <AssetBrowser
          importButton={importer.button('al-phone-import')}
          characterAction={
            query.view !== 'trash' ? (
              <button
                type="button"
                className={
                  query.kind === 'character'
                    ? 'al-character-cta'
                    : 'al-chip al-character-new'
                }
                disabled={actions.blocked || importer.busy}
                onClick={() => createCharacter()}
              >
                <UserRoundPlus size={14} /> 新建角色卡
              </button>
            ) : null
          }
          onImportFiles={importer.files}
          importBlocked={
            actions.blocked ||
            importer.open ||
            !!viewer ||
            !!characterDialog ||
            !!confirm ||
            !!popup ||
            !!menu
          }
          notice={
            query.view === 'trash' ? (
              <TrashControls
                account={account}
                refresh={refresh}
                actions={actions}
                onDone={() => {
                  clear()
                  reload()
                }}
              />
            ) : null
          }
          query={query}
          catalog={catalog}
          list={list}
          prefs={prefs}
          selected={selection.ids}
          onQuery={(q) => {
            if (!switchingToBuiltin.current) go(q)
          }}
          onBuiltinPoses={openPoses}
          onBuiltinModels={openModels}
          onView={(v) => go(enter(query, v), true)}
          onGroup={(id) => go(enter(query, 'all', id), true)}
          onPrefs={(p) => {
            setPrefs(p)
            writePrefs(p)
          }}
          onSelect={pick}
          onBox={(ids) => setSelection({ ids, anchor: ids[0] ?? null })}
          onMenu={assetMenu}
          onOpen={(asset) => {
            setViewer({
              items: list.page?.items ?? [asset],
              initialID: asset.id,
            })
          }}
          onRetry={reload}
          toolbar={
            <BatchBar
              assets={selected}
              blocked={blocked}
              onAction={action}
              onClear={clear}
              extra={selectionAction}
            />
          }
        />
        )}
        {prefs.inspector && !builtin && (
          <AssetInspector
            extra={selectionAction}
            onColor={(color) => go({ ...query, color })}
            assets={selected}
            catalog={catalog}
            blocked={blocked}
            onAction={action}
            onRate={(rating) => actions.rate(selected, rating)}
            onMetadata={metadata}
            onOrganize={(kind, id, add) => organize(selected, kind, id, add)}
          />
        )}
      </main>
      {importer.overlays}
      {menu && (
        <CanvasContextMenu
          x={menu.at.x}
          y={menu.at.y}
          label={menu.label}
          items={menu.items}
          onClose={() => setMenu(null)}
        />
      )}

      {builtinPoseViewer && (
        <BuiltinPoseViewer
          {...builtinPoseViewer}
          preview={builtinPosePreview}
          foot={builtinAction && !navigationBlocked ? (pose) => builtinAction('pose', pose.id) : undefined}
          onClose={() => {
            const id = builtinPoseViewer.initialID
            setBuiltinPoseViewer(null)
            requestAnimationFrame(() =>
              document.querySelector<HTMLElement>(`[data-builtin="${CSS.escape(id)}"]`)?.focus({ preventScroll: true }),
            )
          }}
        />
      )}
      {builtinModelViewer && (
        <BuiltinModelViewer
          {...builtinModelViewer}
          foot={builtinAction && !navigationBlocked ? (model) => builtinAction('model', model.id) : undefined}
          onClose={() => {
            const id = builtinModelViewer.initialID
            setBuiltinModelViewer(null)
            requestAnimationFrame(() =>
              document
                .querySelector<HTMLElement>(
                  `[data-builtin="${CSS.escape(id)}"]`,
                )
                ?.focus({ preventScroll: true }),
            )
          }}
        />
      )}
      {builtinViewer && (
        <BuiltinViewer
          {...builtinViewer}
          onClose={() => {
            const id = builtinViewer.initialID
            setBuiltinViewer(null)
            requestAnimationFrame(() =>
              document
                .querySelector<HTMLElement>(
                  `[data-builtin="${CSS.escape(id)}"]`,
                )
                ?.focus({ preventScroll: true }),
            )
          }}
        />
      )}
      {viewer && !characterDialog?.asset ? (
        <AssetViewer
          {...viewer}
          catalog={catalog}
          actions={actions}
          organization={organization}
          refresh={refresh}
          onEditCharacter={(asset) => {
            setViewer({ ...viewer, initialID: asset.id })
            setCharacterDialog({ asset })
          }}
          onClose={() => {
            returnFocus.current = viewer.initialID
            setViewer(null)
          }}
        />
      ) : (
        organization.overlays
      )}
      {characterDialog && (
        <CharacterDialog
          account={account}
          catalog={catalog}
          group={query.group}
          {...characterDialog}
          onSaved={() => {
            if (!characterDialog.asset) go({ ...enter(query, 'all'), kind: 'character' }, true)
            setCharacterDialog(null)
            reload()
          }}
          onClose={() => setCharacterDialog(null)}
        />
      )}
    </>
  )
}
