import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { resolve } from 'node:path'
import {
  act,
  createContext,
  createElement,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import ts from 'typescript'
import ReactReconciler from '@react-three/fiber/react-reconciler/index.js'
import {
  DefaultEventPriority,
  NoEventPriority,
} from '@react-three/fiber/react-reconciler/constants.js'
import { setAnonymous, setAuthenticated } from '../src/auth/session.ts'
import type { Canvas, CanvasNode, Asset } from '../src/creative-canvas/editor/api.ts'
import type { Skill } from '../src/creative-canvas/editor/agentContext.ts'
import type { AgentBlock } from '../src/creative-canvas/editor/agentBlocks.ts'
import {
  notifyCanvasInvalidate,
} from '../src/creative-canvas/editor/canvasEvents.ts'
import {
  CHARACTER_VIEW_VALUES,
  AgentTurnContext,
  agentQuickIntentPendingKey,
  cachedStepDetail,
  characterCardControls,
  characterSheetSlug,
  clearQuickIntentPending,
  decideQuickIntentAction,
  extractSelectedReadyImages,
  forgetRuns,
  freezeComposerSubmission,
  freezeQuickIntentSubmission,
  isReviseUndoExpired,
  parseCharacterToolResult,
  planSelectionAttachments,
  recoverPendingOnMount,
  resolveCharacterSheetSkill,
  selectionSignature,
  shouldRetryCatalogOnOpen,
  useAgentCatalog,
  writeQuickIntentPending,
  type AgentQuickIntent,
  type CharacterToolReceipt,
  type TurnContext,
} from '../src/creative-canvas/editor/agentRuns.ts'
import {
  advanceChain,
  agentPendingKey,
  agentReloadDraftKey,
  conversationSlot,
  conversationStep,
  messageSteps,
  ownsPendingChain,
  performAgentChain,
  replacePendingChain,
  type AgentDraft,
  type PendingAgentChain,
} from '../src/creative-canvas/editor/agentState.ts'
import { agentReferences } from '../src/creative-canvas/editor/agentReferences.ts'
import { projectCanvas } from '../src/creative-canvas/editor/outbox.ts'
import {
  characterViewerSlides,
  characterViews,
  type Character,
} from '../src/creative-canvas/assets/character.ts'
import type { useActions } from '../src/creative-canvas/assets/useActions.ts'
import type { useOrganization } from '../src/creative-canvas/assets/useOrganization.tsx'

// Compile .tsx, resolve extensionless .ts/.tsx, and stub .css under frontend/src so real React components mount under node --test.
const frontendSource = new URL('../src/', import.meta.url).href
const jsxHook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier.startsWith('.') &&
      context.parentURL?.startsWith(frontendSource) &&
      !/\.[a-z]+$/i.test(specifier)
    ) {
      for (const ext of ['.ts', '.tsx']) {
        const candidate = new URL(`${specifier}${ext}`, context.parentURL)
        if (existsSync(candidate)) {
          return { url: candidate.href, shortCircuit: true }
        }
      }
    }
    return nextResolve(specifier, context)
  },
  load(url, context, nextLoad) {
    if (url.startsWith(frontendSource) && url.endsWith('.css')) {
      return { format: 'module', source: '', shortCircuit: true }
    }
    if (!url.startsWith(frontendSource) || !url.endsWith('.tsx')) {
      return nextLoad(url, context)
    }
    const file = new URL(url)
    return {
      format: 'module',
      source: ts.transpileModule(readFileSync(file, 'utf8'), {
        fileName: file.pathname,
        compilerOptions: {
          module: ts.ModuleKind.ESNext,
          jsx: ts.JsxEmit.ReactJSX,
          target: ts.ScriptTarget.ESNext,
        },
      }).outputText,
      shortCircuit: true,
    }
  },
})
const [
  { AgentCharacterCard },
  { default: AssetViewer },
  { default: CharacterNodeViewer },
  { TileFace },
  { PhoneViews },
  { LayeredImageCard },
] = await Promise.all([
  import('../src/creative-canvas/editor/AgentCharacterCard.tsx'),
  import('../src/creative-canvas/viewer/AssetViewer.tsx'),
  import('../src/creative-canvas/editor/CharacterNodeViewer.tsx'),
  import('../src/creative-canvas/editor/LibraryTiles.tsx'),
  import('../src/creative-canvas/assets/AssetBrowser.tsx'),
  import('../src/creative-canvas/editor/LayeredImageCard.tsx'),
]).finally(() => jsxHook.deregister())

const ASSET_ID_1 = 'ccas_00000000-0000-4000-8000-000000000001'
const ASSET_ID_2 = 'ccas_00000000-0000-4000-8000-000000000002'
const REV_CHAR_1 = 'ccrv_00000000-0000-4000-8000-000000000011'
const REV_CHAR_2 = 'ccrv_00000000-0000-4000-8000-000000000012'
const REV_IMG_1 = 'ccrv_00000000-0000-4000-8000-000000000021'
const REV_IMG_2 = 'ccrv_00000000-0000-4000-8000-000000000022'
const REV_IMG_3 = 'ccrv_00000000-0000-4000-8000-000000000023'
const REV_TXT_1 = 'ccrv_00000000-0000-4000-8000-000000000031'

class TestElementNode {
  readonly kind = 'element' as const
  readonly type: string
  props: Record<string, unknown>
  children: TestTreeNode[] = []
  parent: TestElementNode | null = null
  readonly isConnected = true
  readonly offsetParent = {}
  readonly offsetHeight = 180
  readonly offsetWidth = 200
  readonly style: Record<string, string> = {}
  readonly dataset: Record<string, string> = {}

  constructor(type: string, props: Record<string, unknown>) {
    this.type = type
    this.props = { ...props }
  }

  focus() {}
  blur() {}
  contains() {
    return false
  }
  getBoundingClientRect() {
    return { left: 16, top: 40, right: 240, bottom: 72, width: 224, height: 32 }
  }
  querySelector() {
    return null
  }
  querySelectorAll() {
    return []
  }
  getAttribute(name: string): string | null {
    const value = this.props[name]
    return typeof value === 'string' ? value : null
  }
  closest(selector: string): TestElementNode | null {
    const parts = selector.split(',').map((s) => s.trim())
    const matches = (node: TestElementNode) =>
      parts.some(
        (part) =>
          (part === '[role="dialog"]' && node.props.role === 'dialog') ||
          (part === '[role="alertdialog"]' &&
            node.props.role === 'alertdialog') ||
          part === node.type,
      )
    if (matches(this)) return this
    for (let cur = this.parent; cur; cur = cur.parent) {
      if (matches(cur)) return cur
    }
    return null
  }
}
type TestTextNode = {
  kind: 'text'
  text: string
}
type TestTreeNode = TestElementNode | TestTextNode
type TestContainer = { nodeType: number; children: TestTreeNode[] }

let currentUpdatePriority = NoEventPriority
const hostTransitionContext = createContext(null)

const testReconciler = ReactReconciler({
  isPrimaryRenderer: true,
  supportsMutation: true,
  supportsPersistence: false,
  supportsHydration: false,
  createInstance(type: string, props: Record<string, unknown>): TestElementNode {
    return new TestElementNode(type, props)
  },
  createTextInstance(text: string): TestTextNode {
    return { kind: 'text', text }
  },
  appendInitialChild(parent: TestElementNode, child: TestTreeNode) {
    if (child.kind === 'element') child.parent = parent
    parent.children.push(child)
  },
  appendChild(parent: TestElementNode, child: TestTreeNode) {
    const idx = parent.children.indexOf(child)
    if (idx !== -1) parent.children.splice(idx, 1)
    if (child.kind === 'element') child.parent = parent
    parent.children.push(child)
  },
  appendChildToContainer(container: TestContainer, child: TestTreeNode) {
    const idx = container.children.indexOf(child)
    if (idx !== -1) container.children.splice(idx, 1)
    if (child.kind === 'element') child.parent = null
    container.children.push(child)
  },
  insertBefore(
    parent: TestElementNode,
    child: TestTreeNode,
    before: TestTreeNode,
  ) {
    const existing = parent.children.indexOf(child)
    if (existing !== -1) parent.children.splice(existing, 1)
    if (child.kind === 'element') child.parent = parent
    const idx = parent.children.indexOf(before)
    if (idx === -1) parent.children.push(child)
    else parent.children.splice(idx, 0, child)
  },
  insertInContainerBefore(
    container: TestContainer,
    child: TestTreeNode,
    before: TestTreeNode,
  ) {
    const existing = container.children.indexOf(child)
    if (existing !== -1) container.children.splice(existing, 1)
    if (child.kind === 'element') child.parent = null
    const idx = container.children.indexOf(before)
    if (idx === -1) container.children.push(child)
    else container.children.splice(idx, 0, child)
  },
  removeChild(parent: TestElementNode, child: TestTreeNode) {
    const idx = parent.children.indexOf(child)
    if (idx !== -1) parent.children.splice(idx, 1)
    if (child.kind === 'element' && child.parent === parent) child.parent = null
  },
  removeChildFromContainer(container: TestContainer, child: TestTreeNode) {
    const idx = container.children.indexOf(child)
    if (idx !== -1) container.children.splice(idx, 1)
  },
  commitUpdate(
    instance: TestElementNode,
    _type: string,
    _oldProps: Record<string, unknown>,
    newProps: Record<string, unknown>,
  ) {
    instance.props = { ...newProps }
  },
  commitTextUpdate(instance: TestTextNode, _oldText: string, newText: string) {
    instance.text = newText
  },
  clearContainer(container: TestContainer) {
    container.children.length = 0
  },
  finalizeInitialChildren: () => false,
  prepareForCommit: () => null,
  resetAfterCommit() {},
  getRootHostContext: () => ({}),
  getChildHostContext: () => ({}),
  getPublicInstance: (instance: TestElementNode) => instance,
  shouldSetTextContent: () => false,
  hideInstance() {},
  unhideInstance() {},
  hideTextInstance() {},
  unhideTextInstance() {},
  detachDeletedInstance() {},
  supportsMicrotasks: true,
  scheduleMicrotask: queueMicrotask,
  scheduleTimeout: setTimeout,
  cancelTimeout: clearTimeout,
  noTimeout: -1,
  getInstanceFromNode: () => null,
  beforeActiveInstanceBlur() {},
  afterActiveInstanceBlur() {},
  prepareScopeUpdate() {},
  getInstanceFromScope: () => null,
  preparePortalMount() {},
  shouldAttemptEagerTransition: () => false,
  trackSchedulerEvent() {},
  resolveEventType: () => null,
  resolveEventTimeStamp: () => -1.1,
  requestPostPaintCallback() {},
  maySuspendCommit: () => false,
  preloadInstance: () => true,
  suspendInstance() {},
  waitForCommitToBeReady: () => null,
  NotPendingTransition: null,
  HostTransitionContext: hostTransitionContext,
  setCurrentUpdatePriority(priority: number) {
    currentUpdatePriority = priority
  },
  getCurrentUpdatePriority() {
    return currentUpdatePriority
  },
  resolveUpdatePriority() {
    return currentUpdatePriority !== NoEventPriority
      ? currentUpdatePriority
      : DefaultEventPriority
  },
  resetFormInstance() {},
  applyViewTransitionName() {},
  restoreViewTransitionName() {},
  cancelViewTransitionName() {},
  cancelRootViewTransitionName() {},
  restoreRootViewTransitionName() {},
  InstanceMeasurement: null,
  measureInstance: () => null,
  wasInstanceInViewport: () => true,
  hasInstanceChanged: () => false,
  hasInstanceAffectedParent: () => false,
  suspendOnActiveViewTransition() {},
  startViewTransition(
    _s: unknown,
    _r: unknown,
    _t: unknown,
    mutationCallback: () => void,
    layoutCallback: () => void,
    _a: unknown,
    spawnedWorkCallback: () => void,
    _p: unknown,
    _e: unknown,
    _b: unknown,
    finishedAnimation?: () => void,
  ) {
    mutationCallback()
    layoutCallback()
    finishedAnimation?.()
    spawnedWorkCallback()
    return null
  },
  startGestureTransition(
    _s: unknown,
    _r: unknown,
    _t: unknown,
    _sr: unknown,
    _er: unknown,
    _tt: unknown,
    mutationCallback: () => void,
    animateCallback: () => void,
    _e: unknown,
    finishedAnimation?: () => void,
  ) {
    mutationCallback()
    animateCallback()
    finishedAnimation?.()
    return null
  },
} as Parameters<typeof ReactReconciler>[0])

function nodeText(nodes: readonly TestTreeNode[]): string {
  return nodes
    .map((node) =>
      node.kind === 'text' ? node.text : nodeText(node.children),
    )
    .join('')
}

function findElements(
  nodes: readonly TestTreeNode[],
  predicate: (el: TestElementNode) => boolean,
): TestElementNode[] {
  const result: TestElementNode[] = []
  for (const node of nodes) {
    if (node.kind !== 'element') continue
    if (predicate(node)) result.push(node)
    result.push(...findElements(node.children, predicate))
  }
  return result
}

async function flushRender(ms = 0) {
  await act(async () => {
    await new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
  })
}

async function mountComponent(element: ReactNode) {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  const container: TestContainer = { nodeType: 1, children: [] }
  const root = testReconciler.createContainer(
    container,
    1,
    null,
    false,
    null,
    '',
    () => {},
    () => {},
    () => {},
    () => {},
    null,
  )
  await act(async () => {
    testReconciler.updateContainer(element, root, null, () => {})
  })
  return {
    container,
    text: () => nodeText(container.children),
    findButton: (label: string) =>
      findElements(
        container.children,
        (el) => el.type === 'button' && nodeText(el.children).includes(label),
      )[0],
    rerender: async (next: ReactNode) => {
      await act(async () => {
        testReconciler.updateContainer(next, root, null, () => {})
      })
    },
    unmount: async () => {
      await act(async () => {
        testReconciler.updateContainer(null, root, null, () => {})
      })
    },
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function deferred<T>() {
  let resolvePromise!: (value: T | PromiseLike<T>) => void
  let rejectPromise!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolvePromise = res
    rejectPromise = rej
  })
  return { promise, resolve: resolvePromise, reject: rejectPromise }
}

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> & {
  dump: () => Record<string, string>
} {
  const map = new Map<string, string>()
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value)
    },
    removeItem: (key) => {
      map.delete(key)
    },
    dump: () => Object.fromEntries(map.entries()),
  }
}

async function withMockBrowserEnv(
  fetchImpl: typeof fetch,
  run: (portalBody: TestContainer) => Promise<void>,
) {
  const prevFetch = globalThis.fetch
  const prevWindow = (globalThis as { window?: unknown }).window
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevElement = (globalThis as { Element?: unknown }).Element
  const prevHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement
  const prevObserver = (globalThis as { IntersectionObserver?: unknown })
    .IntersectionObserver
  class MockIntersectionObserver {
    observe() {}
    disconnect() {}
  }
  const portalBody: TestContainer = { nodeType: 1, children: [] }
  globalThis.fetch = fetchImpl
  ;(globalThis as { Element?: unknown }).Element = TestElementNode
  ;(globalThis as { HTMLElement?: unknown }).HTMLElement = TestElementNode
  ;(globalThis as { window?: unknown }).window = {
    IntersectionObserver: MockIntersectionObserver,
    innerWidth: 1280,
    innerHeight: 800,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  }
  ;(globalThis as { document?: unknown }).document = {
    body: portalBody,
    activeElement: null,
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
  }
  ;(
    globalThis as { IntersectionObserver?: unknown }
  ).IntersectionObserver = MockIntersectionObserver
  setAuthenticated(
    {
      access_token: 'test-token',
      token_type: 'Bearer',
      expires_in: 3600,
    },
    {
      id: 'acct_test',
      email: 'creator@example.com',
      display_name: '创作者',
      avatar_url: null,
      status: 'active',
      created_at: '2026-11-26T00:00:00Z',
    },
  )
  forgetRuns()
  try {
    await run(portalBody)
  } finally {
    forgetRuns()
    setAnonymous()
    globalThis.fetch = prevFetch
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window
    } else {
      ;(globalThis as { window?: unknown }).window = prevWindow
    }
    if (prevDocument === undefined) {
      delete (globalThis as { document?: unknown }).document
    } else {
      ;(globalThis as { document?: unknown }).document = prevDocument
    }
    if (prevElement === undefined) {
      delete (globalThis as { Element?: unknown }).Element
    } else {
      ;(globalThis as { Element?: unknown }).Element = prevElement
    }
    if (prevHTMLElement === undefined) {
      delete (globalThis as { HTMLElement?: unknown }).HTMLElement
    } else {
      ;(globalThis as { HTMLElement?: unknown }).HTMLElement = prevHTMLElement
    }
    if (prevObserver === undefined) {
      delete (globalThis as { IntersectionObserver?: unknown })
        .IntersectionObserver
    } else {
      ;(
        globalThis as { IntersectionObserver?: unknown }
      ).IntersectionObserver = prevObserver
    }
  }
}

function imageNode(
  id: string,
  revisionID: string,
  title: string,
  over: {
    contentState?: CanvasNode['status']['content_state']
    kind?: 'image' | 'text'
    typeKey?: string
    omitContent?: boolean
  } = {},
): CanvasNode {
  const kind = over.kind ?? 'image'
  return {
    id,
    parent_id: null,
    metadata: {
      type_key: over.typeKey ?? (kind === 'image' ? 'core.image' : 'core.text'),
      type_version: 1,
      title,
      intent: '',
      x: 0,
      y: 0,
      width: 280,
      height: 280,
      z_order: 0,
    },
    prompt: null,
    capabilities: {
      actions: ['move', 'edit', 'rename'],
      prompt_mode: 'draft',
      disabled_reason: null,
    },
    status: {
      content_state: over.contentState ?? 'ready',
      generation_state: 'idle',
      active_execution_id: null,
      latest_execution_id: null,
      apply_state: null,
      error: null,
      status_revision: '1',
    },
    placement_revision: '1',
    data_revision: '1',
    data: {
      schema_version: 1,
      config: {},
      content_id: `ccnt_${id}`,
      content_revision_id: over.omitContent ? null : revisionID,
      selected_version_id: null,
      document_id: null,
    },
    ...(over.omitContent
      ? {}
      : {
          content: {
            id: revisionID,
            content_id: `ccnt_${id}`,
            kind,
            sequence: '1',
            truncated: false,
            payload: kind === 'image' ? {} : { body: title },
          },
        }),
  }
}

function makeCanvas(nodes: CanvasNode[], archived = false): Canvas {
  return {
    id: 'cw_1',
    project_id: 'proj_1',
    project_name: '测试项目',
    project_revision: '1',
    revision: '1',
    topology_revision: '1',
    archived,
    edges: [],
    node_inputs: [],
    changes: [],
    object_states: [],
    nodes,
  }
}

function makeAsset(over: Partial<Asset> = {}): Asset {
  return {
    id: ASSET_ID_1,
    title: '芙宁娜 · 常服',
    description: '',
    palette: [],
    rating: null,
    kind: 'character',
    revision: '1',
    content_id: 'ccnt_char',
    content_revision_id: REV_CHAR_1,
    unavailable: false,
    is_favorite: false,
    created_at: '2026-11-26T00:00:00Z',
    deleted_at: null,
    purge_after: null,
    group_ids: [],
    tag_ids: [],
    ...over,
  }
}

function makeSkill(over: Partial<Skill> = {}): Skill {
  return {
    skill_id: 'sk_sheet',
    skill_version_id: 'skv_sheet_1',
    origin: 'platform',
    slug: characterSheetSlug,
    display_name: '角色设定图',
    description: '生成三视图角色设定图',
    version_number: 1,
    digest: 'sha256:abc',
    available: true,
    ...over,
  }
}

// ---- Task 4.1: Character Card Parsing, Step Cache & Button State Machine ----

test('parseCharacterToolResult parses confirmed create/revise receipts and rejects corrupted/unknown payloads', () => {
  assert.deepEqual(
    [...CHARACTER_VIEW_VALUES],
    characterViews.map((item) => item.value),
  )
  assert.equal(CHARACTER_VIEW_VALUES.has('turnaround'), true)

  const created = parseCharacterToolResult(
    'create_character',
    JSON.stringify({
      asset_id: ASSET_ID_1,
      revision: '1',
      content_revision_id: REV_CHAR_1,
      title: '芙宁娜 · 常服',
      character: {
        name: '芙宁娜',
        variant: '常服',
        ip: { name: '原神', key: 'genshin-impact' },
        view_count: 2,
        views: [
          { content_revision_id: REV_IMG_1, view: 'turnaround' },
          { content_revision_id: REV_IMG_2, view: 'face' },
        ],
      },
    }),
  )
  assert.ok(created)
  assert.equal(created.tool, 'create_character')
  assert.equal(created.asset_id, ASSET_ID_1)
  assert.equal(created.revision, '1')
  assert.equal(created.reused, false)
  assert.equal(created.character.views[0]?.view, 'turnaround')
  assert.equal(created.character.ip?.name, '原神')

  const revised = parseCharacterToolResult(
    'revise_character',
    JSON.stringify({
      asset_id: ASSET_ID_1,
      revision: '2',
      content_revision_id: REV_CHAR_2,
      previous_content_revision_id: REV_CHAR_1,
      undo_expires_at: '2026-12-26T00:00:00Z',
      reused: false,
      title: '芙宁娜 · 常服',
      character: {
        name: '芙宁娜',
        view_count: 1,
        views: [{ content_revision_id: REV_IMG_1, view: 'front' }],
      },
    }),
  )
  assert.ok(revised)
  assert.equal(revised.previous_content_revision_id, REV_CHAR_1)
  assert.equal(revised.undo_expires_at, '2026-12-26T00:00:00Z')
  assert.equal(revised.reused, false)

  // Unknown summary or refusal must NEVER render a character card.
  assert.equal(
    parseCharacterToolResult(
      'create_character',
      JSON.stringify({
        outcome: 'unknown',
        summary: '写入结果待核实',
        asset_id: ASSET_ID_1,
        revision: '1',
        content_revision_id: REV_CHAR_1,
        character: {
          name: '芙宁娜',
          views: [{ content_revision_id: REV_IMG_1, view: 'front' }],
        },
      }),
    ),
    null,
  )
  assert.equal(
    parseCharacterToolResult(
      'create_character',
      JSON.stringify({ success: false, message: '参数不合法' }),
    ),
    null,
  )
  assert.equal(
    parseCharacterToolResult(
      'create_character',
      JSON.stringify({ asset_id: ASSET_ID_1, revision: '1' }),
    ),
    null,
  )
  assert.equal(parseCharacterToolResult('search_assets', '{}'), null)
  assert.equal(parseCharacterToolResult('create_character', 'not-json'), null)

  // Corrupted IDs, non-positive revision, invalid view, or invalid previous_content_revision_id must be rejected.
  const baseValid = {
    asset_id: ASSET_ID_1,
    revision: '2',
    content_revision_id: REV_CHAR_2,
    previous_content_revision_id: REV_CHAR_1,
    undo_expires_at: '2026-12-26T00:00:00Z',
    title: '芙宁娜 · 常服',
    character: {
      name: '芙宁娜',
      view_count: 1,
      views: [{ content_revision_id: REV_IMG_1, view: 'front' }],
    },
  }
  const corruptedPayloads = [
    { ...baseValid, asset_id: 'ccas_1' },
    { ...baseValid, asset_id: '../assets/evil' },
    { ...baseValid, content_revision_id: 'ccrv_short' },
    { ...baseValid, previous_content_revision_id: 'ccrv_bad' },
    { ...baseValid, previous_content_revision_id: 123 },
    { ...baseValid, revision: '0' },
    { ...baseValid, revision: '-1' },
    { ...baseValid, revision: '1.5' },
    { ...baseValid, revision: 'abc' },
    {
      ...baseValid,
      character: {
        name: '芙宁娜',
        views: [{ content_revision_id: 'ccrv_bad', view: 'front' }],
      },
    },
    {
      ...baseValid,
      character: {
        name: '芙宁娜',
        views: [{ content_revision_id: REV_IMG_1, view: 'invalid_view' }],
      },
    },
  ]
  for (const payload of corruptedPayloads) {
    assert.equal(
      parseCharacterToolResult('revise_character', JSON.stringify(payload)),
      null,
      `expected corrupted payload to be rejected: ${JSON.stringify(payload)}`,
    )
  }
})

test('cachedStepDetail caches per step_id/detail_ref and retries after transient failure', async () => {
  forgetRuns()
  let calls = 0
  const block = {
    id: 'ccbk_1',
    run_id: 'run_1',
    payload: { detail_ref: 'step_1' },
  }
  const reader = async <T>() => {
    calls++
    if (calls === 1) throw new Error('temporary failure')
    return {
      step_id: 'step_1',
      tool_key: 'create_character',
      arguments: {},
      result: '{}',
    } as T
  }
  await assert.rejects(() => cachedStepDetail(block, reader))
  const first = await cachedStepDetail(block, reader)
  const second = await cachedStepDetail(block, reader)
  assert.equal(calls, 2)
  assert.equal(first, second)
  forgetRuns()
})

test('characterCardControls covers full design §2 button state machine', () => {
  const createReceipt: CharacterToolReceipt = {
    tool: 'create_character',
    asset_id: ASSET_ID_1,
    revision: '1',
    content_revision_id: REV_CHAR_1,
    title: '芙宁娜',
    character: {
      name: '芙宁娜',
      view_count: 1,
      views: [{ content_revision_id: REV_IMG_1, view: 'front' }],
    },
    reused: false,
  }
  const active = { kind: 'active' as const, asset: makeAsset() }
  const now = Date.parse('2026-11-26T12:00:00Z')

  // 1. Active create card
  const normal = characterCardControls(createReceipt, active, {
    readOnly: false,
    busy: false,
    undoOutcome: 'idle',
    nowMs: now,
  })
  assert.equal(normal.canEdit, true)
  assert.equal(normal.canPlace, true)
  assert.equal(normal.undoMode, 'undo')
  assert.equal(normal.undoDisabled, false)
  assert.equal(normal.statusBadge, '')

  // 2. Create undo 409 conflict: stop undo, show notice + open edit
  const createConflict = characterCardControls(createReceipt, active, {
    readOnly: false,
    busy: false,
    undoOutcome: 'conflict_create',
    nowMs: now,
  })
  assert.equal(createConflict.conflictNotice, '角色卡已被修改，未撤回')
  assert.equal(createConflict.showOpenEditAction, true)
  assert.equal(createConflict.undoDisabled, true)
  assert.equal(createConflict.canEdit, true)
  assert.equal(createConflict.canPlace, true)

  // 3. Trashed via card undo vs trashed on refresh
  const trashedByUndo = characterCardControls(
    createReceipt,
    { kind: 'trashed', revision: '2' },
    { readOnly: false, busy: false, undoOutcome: 'undone_create', nowMs: now },
  )
  assert.equal(trashedByUndo.statusBadge, '已撤回')
  assert.equal(trashedByUndo.canEdit, false)
  assert.equal(trashedByUndo.canPlace, false)
  assert.equal(trashedByUndo.undoMode, 'restore')
  assert.equal(trashedByUndo.undoDisabled, false)

  const trashedAfterRefresh = characterCardControls(
    createReceipt,
    { kind: 'trashed', revision: '2' },
    { readOnly: false, busy: false, undoOutcome: 'idle', nowMs: now },
  )
  assert.equal(trashedAfterRefresh.statusBadge, '在回收站中')
  assert.equal(trashedAfterRefresh.undoMode, 'restore')
  assert.equal(trashedAfterRefresh.undoDisabled, false)

  // 4. Asset 404 (permanently deleted)
  const deleted = characterCardControls(
    createReceipt,
    { kind: 'deleted' },
    { readOnly: false, busy: false, undoOutcome: 'idle', nowMs: now },
  )
  assert.equal(deleted.statusBadge, '角色卡已删除')
  assert.equal(deleted.canEdit, false)
  assert.equal(deleted.canPlace, false)
  assert.equal(deleted.undoDisabled, true)

  // 5. Revise card: active, reused, 409 conflict, missing/unparseable expiry, and 30-day expiry / 404
  const reviseReceipt: CharacterToolReceipt = {
    ...createReceipt,
    tool: 'revise_character',
    revision: '2',
    content_revision_id: REV_CHAR_2,
    previous_content_revision_id: REV_CHAR_1,
    undo_expires_at: '2026-12-26T12:00:00Z',
    reused: false,
  }
  assert.equal(isReviseUndoExpired(reviseReceipt, now), false)
  assert.equal(
    isReviseUndoExpired(reviseReceipt, Date.parse('2026-12-26T12:00:00Z')),
    true,
  )
  // Missing or unparseable undo_expires_at (or malformed previous revision) MUST disable undo.
  assert.equal(
    isReviseUndoExpired({ ...reviseReceipt, undo_expires_at: undefined }, now),
    true,
  )
  assert.equal(
    isReviseUndoExpired({ ...reviseReceipt, undo_expires_at: 'not-a-date' }, now),
    true,
  )
  assert.equal(
    isReviseUndoExpired(
      { ...reviseReceipt, previous_content_revision_id: 'ccrv_bad' },
      now,
    ),
    true,
  )

  const reviseReused = characterCardControls(
    { ...reviseReceipt, reused: true },
    active,
    { readOnly: false, busy: false, undoOutcome: 'idle', nowMs: now },
  )
  assert.equal(reviseReused.undoMode, 'hidden')
  assert.equal(reviseReused.canEdit, true)

  const reviseConflict = characterCardControls(reviseReceipt, active, {
    readOnly: false,
    busy: false,
    undoOutcome: 'conflict_revise',
    nowMs: now,
  })
  assert.equal(reviseConflict.conflictNotice, '这张卡之后又改过，打开编辑')
  assert.equal(reviseConflict.showOpenEditAction, true)
  assert.equal(reviseConflict.undoDisabled, true)

  const reviseExpired = characterCardControls(reviseReceipt, active, {
    readOnly: false,
    busy: false,
    undoOutcome: 'idle',
    nowMs: Date.parse('2026-12-27T00:00:00Z'),
  })
  assert.equal(reviseExpired.undoExpired, true)
  assert.equal(reviseExpired.undoDisabled, true)
  assert.equal(reviseExpired.conflictNotice, '撤回已过期，请打开编辑')
  assert.equal(reviseExpired.showOpenEditAction, true)

  const revise404Expired = characterCardControls(reviseReceipt, active, {
    readOnly: false,
    busy: false,
    undoOutcome: 'expired_revise',
    nowMs: now,
  })
  assert.equal(revise404Expired.undoDisabled, true)
  assert.equal(revise404Expired.conflictNotice, '撤回已过期，请打开编辑')

  // 6. Archived conversation / canvas disables ALL write buttons
  const readOnlyActive = characterCardControls(createReceipt, active, {
    readOnly: true,
    busy: false,
    undoOutcome: 'idle',
    nowMs: now,
  })
  assert.equal(readOnlyActive.canEdit, false)
  assert.equal(readOnlyActive.canPlace, false)
  assert.equal(readOnlyActive.undoDisabled, true)

  const readOnlyTrashed = characterCardControls(
    createReceipt,
    { kind: 'trashed', revision: '2' },
    { readOnly: true, busy: false, undoOutcome: 'idle', nowMs: now },
  )
  assert.equal(readOnlyTrashed.undoMode, 'restore')
  assert.equal(readOnlyTrashed.undoDisabled, true)
})

// ---- Task 4.2: Multi-Select Canvas Images & Frozen Submission Snapshot ----

test('multi-select image extraction, dedupe, mixed selection, caps, and signature reset', () => {
  const nodes = [
    imageNode('n1', 'ccrv_1', '正面'),
    imageNode('n2', 'ccrv_2', '侧面'),
    imageNode('n3', 'ccrv_3', '背面'),
    imageNode('n4', 'ccrv_1', '正面副本'),
    imageNode('n_txt', 'ccrv_txt', '文字说明', { kind: 'text' }),
    imageNode('n_pending', 'ccrv_p', '处理中', { contentState: 'uploading' }),
    imageNode('n_local', 'local_1', '未落盘'),
    imageNode('n_empty', '', '空节点', { omitContent: true }),
  ]
  const canvas = makeCanvas(nodes)

  // Single selection must NEVER trigger multi-select attachment bar.
  assert.deepEqual(extractSelectedReadyImages(canvas, ['n1']), [])
  assert.equal(
    planSelectionAttachments({
      canvas,
      selection: ['n1'],
      existingReferenced: [],
      dismissed: false,
      suppressed: false,
    }).mode,
    'none',
  )

  // Multi-selection of 3 ready images.
  const three = planSelectionAttachments({
    canvas,
    selection: ['n1', 'n2', 'n3'],
    existingReferenced: [],
    dismissed: false,
    suppressed: false,
  })
  assert.equal(three.mode, 'attached')
  assert.deepEqual(
    three.attached.map((item) => item.id),
    ['ccrv_1', 'ccrv_2', 'ccrv_3'],
  )

  // Mixed selection with only 1 ready ccrv_ image + text/uploading/local/empty.
  const mixed = planSelectionAttachments({
    canvas,
    selection: ['n1', 'n_txt', 'n_pending', 'n_local', 'n_empty'],
    existingReferenced: [],
    dismissed: false,
    suppressed: false,
  })
  assert.equal(mixed.mode, 'attached')
  assert.deepEqual(
    mixed.attached.map((item) => item.id),
    ['ccrv_1'],
  )

  // Duplicate revision across 2 selected nodes dedupes to 1.
  const dup = planSelectionAttachments({
    canvas,
    selection: ['n1', 'n4'],
    existingReferenced: [],
    dismissed: false,
    suppressed: false,
  })
  assert.equal(dup.mode, 'attached')
  assert.deepEqual(
    dup.attached.map((item) => item.id),
    ['ccrv_1'],
  )

  // All selected already referenced in composer -> already_referenced, no double count.
  const already = planSelectionAttachments({
    canvas,
    selection: ['n1', 'n2'],
    existingReferenced: [
      { id: 'ccrv_1', title: '正面', kind: 'image' },
      { id: 'ccrv_2', title: '侧面', kind: 'image' },
    ],
    dismissed: false,
    suppressed: false,
  })
  assert.equal(already.mode, 'already_referenced')
  assert.equal(already.attached.length, 0)

  // Dismissed via × -> attaches nothing.
  const dismissed = planSelectionAttachments({
    canvas,
    selection: ['n1', 'n2'],
    existingReferenced: [],
    dismissed: true,
    suppressed: false,
  })
  assert.equal(dismissed.mode, 'dismissed')
  assert.equal(dismissed.attached.length, 0)

  // Selection signature changes when a selected node regenerates to a new content_revision_id.
  const sigBefore = selectionSignature(canvas, ['n1', 'n2'])
  const updatedCanvas = makeCanvas([
    imageNode('n1', 'ccrv_1_v2', '正面'),
    imageNode('n2', 'ccrv_2', '侧面'),
  ])
  const sigAfter = selectionSignature(updatedCanvas, ['n1', 'n2'])
  assert.notEqual(sigBefore, sigAfter)

  // Over image_preview_count cap -> explicit warning, NO silent truncation.
  const nineNodes = Array.from({ length: 9 }, (_, i) =>
    imageNode(`img_${i}`, `ccrv_${i}`, `图 ${i}`),
  )
  const overCap = planSelectionAttachments({
    canvas: makeCanvas(nineNodes),
    selection: nineNodes.map((n) => n.id),
    existingReferenced: [],
    dismissed: false,
    suppressed: false,
    imageCap: 8,
  })
  assert.equal(overCap.mode, 'over_selection_limit')
  assert.equal(overCap.attached.length, 0)
  assert.match(overCap.message, /超过 8 张/)

  // Merged cap check: 7 uploaded + 2 selected = 9 > 8 imageCap -> over_merged_limit, no truncation.
  const overMergedImage = planSelectionAttachments({
    canvas,
    selection: ['n1', 'n2'],
    existingReferenced: Array.from({ length: 7 }, (_, i) => ({
      id: `ccrv_up_${i}`,
      title: `上传 ${i}`,
      kind: 'image' as const,
    })),
    dismissed: false,
    suppressed: false,
    imageCap: 8,
    totalCap: 10,
  })
  assert.equal(overMergedImage.mode, 'over_merged_limit')
  assert.equal(overMergedImage.attached.length, 0)

  // Merged total attachments cap: 9 text mentions + 2 selected images = 11 > 10 totalCap.
  const overMergedTotal = planSelectionAttachments({
    canvas,
    selection: ['n1', 'n2'],
    existingReferenced: Array.from({ length: 9 }, (_, i) => ({
      id: `ccrv_txt_${i}`,
      title: `文本 ${i}`,
      kind: 'text' as const,
    })),
    dismissed: false,
    suppressed: false,
    imageCap: 8,
    totalCap: 10,
  })
  assert.equal(overMergedTotal.mode, 'over_merged_limit')
  assert.equal(overMergedTotal.attached.length, 0)
})

test('freezeComposerSubmission produces an immutable deduped snapshot unaffected by later selection changes', () => {
  const n1 = imageNode('n1', 'ccrv_1', '正面')
  const n2 = imageNode('n2', 'ccrv_2', '侧面')
  const n3 = imageNode('n3', 'ccrv_3', '背面')
  const canvas = makeCanvas([n1, n2, n3])
  const references = agentReferences(canvas, [])
  const selectionAttached = [
    { id: 'ccrv_1', title: '正面', kind: 'image' as const },
    { id: 'ccrv_2', title: '侧面', kind: 'image' as const },
    { id: 'ccrv_3', title: '背面', kind: 'image' as const },
  ]
  const frozen = freezeComposerSubmission({
    draft: '参考 @[ccrv_1] 帮我创建角色卡',
    references,
    mentioned: [{ id: 'ccrv_1', title: '正面', kind: 'image' }],
    uploaded: [],
    selectionAttached,
    scenesUsed: {},
    sceneRefs: {},
    conversation: 'conv_1',
    model: 'vision-model',
    skill: '',
    openScene: null,
    titleOf: () => undefined,
  })
  // Mutating input array after freezing must not change frozen snapshot.
  selectionAttached.pop()
  assert.equal(frozen.hasImage, true)
  const contentRefs = frozen.send.segments
    .filter((s) => s.type === 'content_ref')
    .map((s) => s.content_revision_id)
  assert.deepEqual(contentRefs, ['ccrv_1', 'ccrv_2', 'ccrv_3'])
  assert.deepEqual(
    frozen.saved.materials?.map((m) => m.id),
    ['ccrv_1', 'ccrv_2', 'ccrv_3'],
  )
  // After dismissing multi-select images with no other images, hasImage is false (pure text send allowed on non-vision model).
  const textOnly = freezeComposerSubmission({
    draft: '用画布上名为「正面」的图建卡',
    references,
    mentioned: [],
    uploaded: [],
    selectionAttached: [],
    scenesUsed: {},
    sceneRefs: {},
    conversation: 'conv_1',
    model: 'text-only-model',
    skill: '',
    openScene: null,
    titleOf: () => undefined,
  })
  assert.equal(textOnly.hasImage, false)
  assert.deepEqual(textOnly.send.segments, [
    { type: 'text', text: '用画布上名为「正面」的图建卡' },
  ])
})

// ---- Task 5.1: Skill Catalog Resolution, Frozen Quick Intent & Skill Package ----

test('resolveCharacterSheetSkill checks builtinSkills first and falls back to paginated ListSkills query', async () => {
  // Direct hit in catalog -> 0 ListSkills calls.
  let listCalls = 0
  const direct = await resolveCharacterSheetSkill(
    [makeSkill()],
    async () => {
      listCalls++
      return { items: [], next_cursor: '' }
    },
  )
  assert.equal(direct?.skill_version_id, 'skv_sheet_1')
  assert.equal(listCalls, 0)

  // Unavailable platform skill in catalog -> returns null with 0 extra queries.
  const disabled = await resolveCharacterSheetSkill(
    [makeSkill({ available: false })],
    async () => {
      listCalls++
      return { items: [makeSkill()], next_cursor: '' }
    },
  )
  assert.equal(disabled, null)
  assert.equal(listCalls, 0)

  // Account skill with same slug is ignored; queries ListSkills and follows empty cursor page.
  const queries: Array<{ q: string; cursor?: string }> = []
  const paged = await resolveCharacterSheetSkill(
    [makeSkill({ origin: 'account', skill_id: 'sk_acct', skill_version_id: 'skv_acct' })],
    async (q, cursor) => {
      queries.push({ q, cursor })
      if (!cursor) return { items: [], next_cursor: 'cur_2' }
      return { items: [makeSkill({ skill_version_id: 'skv_sheet_2' })], next_cursor: '' }
    },
  )
  assert.equal(paged?.skill_version_id, 'skv_sheet_2')
  assert.deepEqual(queries, [
    { q: 'character-sheet', cursor: '' },
    { q: 'character-sheet', cursor: 'cur_2' },
  ])
})

test('freezeQuickIntentSubmission and decideQuickIntentAction cover Priority Experiment 5 states', () => {
  const intent: AgentQuickIntent = {
    id: 'intent_1',
    canvasID: 'cw_1',
    skillID: 'sk_sheet',
    skillVersionID: 'skv_sheet_1',
    skillDisplayName: '角色设定图',
    skillVersionNumber: 1,
    contentRevisionID: 'ccrv_ref_1',
    contentTitle: '参考立绘',
    text: '生成角色设定图',
  }
  const frozen = freezeQuickIntentSubmission(intent, 'conv_1', 'vision-1', null)
  assert.equal(frozen.hasImage, true)
  assert.equal(frozen.steer, null)
  assert.deepEqual(frozen.send.segments, [
    { type: 'skill_ref', skill_id: 'sk_sheet', skill_version_id: 'skv_sheet_1' },
    { type: 'content_ref', content_revision_id: 'ccrv_ref_1' },
    { type: 'text', text: '生成角色设定图' },
  ])

  const vision = { available: true, capability: { image_input: true } }
  const nonVision = { available: true, capability: { image_input: false } }

  // Cold open still loading -> wait.
  assert.equal(
    decideQuickIntentAction({
      canvasArchived: false,
      panelReady: false,
      archivedView: false,
      conversationArchived: false,
      hasWaitingRun: false,
      hasActiveRun: false,
      chosenModel: vision,
    }).action,
    'wait',
  )

  // Archived canvas -> blocked.
  assert.equal(
    decideQuickIntentAction({
      canvasArchived: true,
      panelReady: true,
      archivedView: false,
      conversationArchived: false,
      hasWaitingRun: false,
      hasActiveRun: false,
      chosenModel: vision,
    }).action,
    'canvas_archived',
  )

  // Waiting for supplement -> keep supplement input untouched and prompt.
  assert.equal(
    decideQuickIntentAction({
      canvasArchived: false,
      panelReady: true,
      archivedView: false,
      conversationArchived: false,
      hasWaitingRun: true,
      hasActiveRun: false,
      chosenModel: vision,
    }).action,
    'waiting_input',
  )

  // Running -> enqueue full frozen intent.
  assert.equal(
    decideQuickIntentAction({
      canvasArchived: false,
      panelReady: true,
      archivedView: false,
      conversationArchived: false,
      hasWaitingRun: false,
      hasActiveRun: true,
      chosenModel: vision,
    }).action,
    'enqueue',
  )

  // Archived conversation -> switch to fresh chat and send.
  assert.deepEqual(
    decideQuickIntentAction({
      canvasArchived: false,
      panelReady: true,
      archivedView: true,
      conversationArchived: true,
      hasWaitingRun: false,
      hasActiveRun: false,
      chosenModel: vision,
    }),
    { action: 'send', switchToFreshChat: true },
  )

  // Non-vision model -> unsupportedImage prompt (and switchToFreshChat if in archived view).
  const nonVisionDecision = decideQuickIntentAction({
    canvasArchived: false,
    panelReady: true,
    archivedView: true,
    conversationArchived: true,
    hasWaitingRun: false,
    hasActiveRun: false,
    chosenModel: nonVision,
  })
  assert.equal(nonVisionDecision.action, 'unsupported_image')
  assert.equal(nonVisionDecision.switchToFreshChat, true)
})

test('deploy/creative-skills character-sheet.v1 and character-card.v1 satisfy v2 contract and wording rules', () => {
  const skillsRoot = resolve(import.meta.dirname, '../../deploy/creative-skills')
  type SkillManifest = {
    manifest_schema_version: number
    display_name: string
    required_tools: string[]
    required_model_capabilities: string[]
    output_guidance: string
  }
  const readPackage = (slug: string) => {
    const dir = resolve(skillsRoot, `${slug}.v1`)
    const manifestRaw = readFileSync(resolve(dir, 'manifest.json'), 'utf8')
    const skillRaw = readFileSync(resolve(dir, 'SKILL.md'), 'utf8')
    const manifest = JSON.parse(manifestRaw) as SkillManifest
    assert.equal(manifest.manifest_schema_version, 2)
    assert.ok(manifest.output_guidance.trim().length > 0)
    assert.deepEqual(manifest.required_model_capabilities, ['tool_calling'])
    assert.match(skillRaw, new RegExp(`^---\\nname: ${slug}\\ndescription: .+\\n---\\n`))
    assert.match(skillRaw, /## 不确定必问原则（信息确定性红线）/)
    assert.match(
      skillRaw,
      /## 不确定必问原则（信息确定性红线）[\s\S]{0,180}头身比与体型比例/,
    )
    assert.match(skillRaw, /## 对话表达原则（通俗友好、禁止暴露内部术语）/)
    assert.match(skillRaw, /严禁向创作者暴露内部术语/)
    assert.match(skillRaw, /`variant`\s*\|\s*造型\/服装版本/)
    assert.match(
      skillRaw,
      /`quality`\s*\/\s*`xhigh`\s*\/\s*`resolution`\s*\|\s*画质\s*\/\s*超高画质\s*\/\s*分辨率（如 4K）/,
    )
    assert.match(manifest.output_guidance, /禁止暴露内部字段名/)
    // Default generation model & quality/resolution spec: newest gpt-image sunburst + xhigh (fallback high) + 4K.
    assert.match(skillRaw, /`gpt-image` 系列最新(?:版本的)? `sunburst` 模型/)
    assert.match(skillRaw, /`gpt-image-2\.6-sunburst`/)
    assert.match(
      skillRaw,
      /`quality(?:: "xhigh"|` 优先显式传 `"xhigh"`)[\s\S]{0,90}`"high"`/,
    )
    assert.match(skillRaw, /`resolution(?:: "4K"|` 显式传 `"4K"`)/)
    assert.match(
      manifest.output_guidance,
      /默认优先(?:选用|使用) gpt-image (?:系列)?最新 sunburst 模型[\s\S]{0,36}超高画质[\s\S]{0,28}4K/,
    )
    assert.match(manifest.output_guidance, /同模型锚定生成/)
    // Head-to-body ratio anchoring: state & apply when determinable from verified full-body refs; otherwise stop with plain-Chinese options (never default to 7-head).
    assert.match(
      skillRaw,
      /通过[\s\S]{0,12}验真的全身官设图[\s\S]{0,40}头身比与体型比例/,
    )
    assert.match(skillRaw, /绝不(?:自行脑补成)?默认(?:按)?七头身/)
    assert.match(
      skillRaw,
      /8\.5–9 头身[\s\S]{0,20}7\.5–8 头身[\s\S]{0,20}6\.5–7 头身[\s\S]{0,20}5–6 头身/,
    )
    assert.match(
      manifest.output_guidance,
      /可从可靠全身图确定(?:头身比)?则[\s\S]{0,8}说明并沿用，无法确认必先询问/,
    )
    // Multi-angle web search (never stop after front views only).
    assert.match(skillRaw, /绝不能只搜到几张正面图就收工/)
    assert.match(skillRaw, /背面、侧面、三视图/)
    assert.match(manifest.output_guidance, /多视角搜图.*不只搜正面/)
    // Pre-generation 4-point visual verification & majority-consensus outlier rejection + unseen web images guard.
    assert.match(skillRaw, /入炉生图前逐张验真/)
    assert.match(skillRaw, /多数共识原则/)
    assert.match(skillRaw, /混入 1 张[\s\S]{0,20}二创对生图的破坏力/)
    assert.match(skillRaw, /未看过的网图严禁直接连入生图/)
    assert.match(manifest.output_guidance, /逐张验真.*多数共识/)
    // Rejected web images stay in canvas 「网页参考图」 group, never wired to generation or written into sources/source_urls.
    assert.match(skillRaw, /保留在画布的?「网页参考图」分组里不删除/)
    assert.match(skillRaw, /严禁连线给生图节点/)
    assert.match(
      skillRaw,
      /严禁写入[\s\S]{0,16}(?:sources|原始素材)[\s\S]{0,16}(?:source_urls|来源链接)/,
    )
    assert.match(
      manifest.output_guidance,
      /严禁连生图也严禁写入 sources\/source_urls/,
    )
    for (const forbidden of ['用户', '摄影师']) {
      assert.equal(
        manifestRaw.includes(forbidden),
        false,
        `${slug}.v1/manifest.json must not contain forbidden word ${forbidden}`,
      )
      assert.equal(
        skillRaw.includes(forbidden),
        false,
        `${slug}.v1/SKILL.md must not contain forbidden word ${forbidden}`,
      )
    }
    return { manifest, skillRaw }
  }

  // 1. character-sheet.v1
  const sheet = readPackage('character-sheet')
  assert.equal(sheet.manifest.display_name, '角色设定图')
  assert.deepEqual(sheet.manifest.required_tools, [
    'read_canvas@1',
    'read_asset@1',
    'edit_canvas@1',
    'set_node_prompt@1',
    'generate_node@1',
  ])
  assert.ok(
    !sheet.manifest.required_tools.some((tool) =>
      tool.startsWith('create_character'),
    ),
  )
  assert.match(sheet.skillRaw, /步骤 1/)
  assert.match(sheet.skillRaw, /路径 A/)
  assert.match(sheet.skillRaw, /用它建卡/)
  assert.match(sheet.skillRaw, /turnaround/)
  assert.match(sheet.skillRaw, /sources/)
  assert.match(sheet.skillRaw, /路径 B/)
  assert.match(sheet.skillRaw, /apply_state = applied/)
  assert.match(sheet.skillRaw, /content_revision_id/)
  assert.match(sheet.skillRaw, /考据与生图垫图/)
  assert.match(sheet.skillRaw, /面部与饰品细节设定图/)
  assert.match(sheet.skillRaw, /等待主三视图设定图达到 `apply_state = applied`/)
  assert.doesNotMatch(
    sheet.skillRaw,
    /将原参考图与本轮导入的补充考据图节点都以参考连线/,
  )
  assert.match(
    sheet.skillRaw,
    /只\*\*将创作者提供的有效原参考图与\*\*通过逐张验真筛选出的合格官方考据图/,
  )
  // Head-to-body ratio anchoring in turnaround prompt (anti-oversized-head) and post-generation proportion self-check.
  assert.match(
    sheet.skillRaw,
    /必须显式写入确定的头身比、头肩比、腰线位置与腿长比例/,
  )
  assert.match(
    sheet.skillRaw,
    /严禁为了放大五官细节而把头部画大或导致头重脚轻/,
  )
  assert.match(
    sheet.skillRaw,
    /一致性与头身比自检[\s\S]{0,120}专门核查头身比与全身比例是否还原/,
  )
  assert.match(
    sheet.manifest.output_guidance,
    /提示词显式锚定头身比防头重脚轻[\s\S]{0,40}专门核查头身比与一致性/,
  )
  assert.match(
    sheet.skillRaw,
    /gpt-image-2\.6-flare[\s\S]{0,8}gpt-image-2\.5-sunburst[\s\S]{0,8}gpt-image-2\.5-flare[\s\S]{0,8}gpt-image-2/,
  )
  assert.match(
    sheet.skillRaw,
    /同一张角色卡的主三视图与加配细节图保持同一模型[\s\S]{0,20}不静默换模型重试/,
  )
  assert.match(
    sheet.manifest.output_guidance,
    /超高画质（xhigh，不支持时回退 high）与 4K 分辨率/,
  )

  // 2. character-card.v1
  const card = readPackage('character-card')
  assert.equal(card.manifest.display_name, '制作角色卡')
  assert.deepEqual(card.manifest.required_tools, [
    'create_character@1',
    'revise_character@1',
    'search_assets@2',
    'read_canvas@1',
    'read_asset@1',
  ])
  assert.match(card.skillRaw, /阶段 1/)
  assert.match(card.skillRaw, /search_assets/)
  assert.match(card.skillRaw, /create_character/)
  assert.match(card.skillRaw, /revise_character/)
  assert.match(card.skillRaw, /clear_ip: true/)
  assert.match(card.skillRaw, /apply_state = applied/)
  assert.match(card.skillRaw, /逐张视觉质检清单/)
  assert.match(card.skillRaw, /考据与生图垫图（最终归入原始素材）/)
  assert.match(card.skillRaw, /三视图最低完备基线/)
  assert.match(card.skillRaw, /绝不得.*拼凑成「正面 \+ 侧面 \+ 背面」/)
  assert.match(card.skillRaw, /锚定生成顺序铁律/)
  assert.match(card.skillRaw, /所有联网搜来的考据图片与未经规范化的杂乱原图，一律归入 `sources`/)
  // Persist head-to-body ratio at the start of structured appearance and mirror in manifest guidance.
  assert.match(
    card.skillRaw,
    /按固定结构撰写 `appearance`（开头持久化锚定头身比）/,
  )
  assert.match(card.skillRaw, /按「\*\*体型与头身比[\s\S]{0,40}→ 发型与发色/)
  assert.match(card.skillRaw, /用通俗中文告知默认模型与超高画质 4K 规格/)
  assert.match(card.manifest.output_guidance, /不默认按七头身盲画盲写/)
  assert.match(
    card.manifest.output_guidance,
    /从体型与头身比写起按固定视觉结构撰写外貌/,
  )
})

// ---- Code Review Hardening: Mounted React Component & Regression Tests ----

function succeededToolBlock(
  id: string,
  toolKey: 'create_character' | 'revise_character',
): AgentBlock {
  return {
    id,
    run_id: 'run_card_test',
    ordinal: '1',
    type: 'tool',
    state: 'succeeded',
    revision: '1',
    payload_version: 1,
    hidden: false,
    payload: { tool_key: toolKey, detail_ref: `step_${id}` },
    started_at: '2026-11-26T00:00:00Z',
    finished_at: '2026-11-26T00:00:01Z',
  }
}

test('mounted AgentCharacterCard drops stale out-of-order refresh GETs and ignores callbacks after unmount (P2-1)', async () => {
  const detailPayload = JSON.stringify({
    asset_id: ASSET_ID_1,
    revision: '1',
    content_revision_id: REV_CHAR_1,
    title: '芙宁娜 · 常服',
    character: {
      name: '芙宁娜',
      view_count: 1,
      views: [{ content_revision_id: REV_IMG_1, view: 'turnaround' }],
    },
  })
  const assetRequests: Array<{
    gate: ReturnType<typeof deferred<Response>>
    signal?: AbortSignal | null
  }> = []
  let editCalls = 0

  await withMockBrowserEnv(
    (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/blocks/ccbk_race/detail')) {
        return Promise.resolve(
          jsonResponse({
            step_id: 'step_ccbk_race',
            tool_key: 'create_character',
            arguments: {},
            result: detailPayload,
          }),
        )
      }
      if (url.includes(`/assets/${ASSET_ID_1}`)) {
        const gate = deferred<Response>()
        assetRequests.push({ gate, signal: init?.signal })
        return gate.promise
      }
      throw new Error(`unexpected fetch: ${url}`)
    },
    async () => {
      const turn: TurnContext = {
        account: 'acct_test',
        canvas: makeCanvas([]),
        onEditCharacter: () => {
          editCalls++
        },
        onPlaceCharacter: () => Promise.resolve(true),
      }
      const view = await mountComponent(
        createElement(
          AgentTurnContext.Provider,
          { value: turn },
          createElement(AgentCharacterCard, {
            block: succeededToolBlock('ccbk_race', 'create_character'),
          }),
        ),
      )
      await flushRender()
      assert.equal(assetRequests.length, 1, 'initial mount triggers GET #1')
      assert.equal(assetRequests[0]!.signal?.aborted, false)

      // Trigger a newer refresh while GET #1 is still in flight.
      await act(async () => {
        notifyCanvasInvalidate()
      })
      await flushRender()
      assert.equal(assetRequests.length, 2, 'invalidation triggers GET #2')
      assert.equal(
        assetRequests[0]!.signal?.aborted,
        true,
        'GET #2 aborts prior in-flight GET #1',
      )

      // Resolve GET #2 FIRST with a trashed asset.
      await act(async () => {
        assetRequests[1]!.gate.resolve(
          jsonResponse(
            makeAsset({
              revision: '2',
              deleted_at: '2026-11-26T12:00:00Z',
            }),
          ),
        )
      })
      await flushRender()
      assert.match(view.text(), /在回收站中/)
      assert.ok(view.findButton('恢复'))

      // Now resolve older GET #1 LATE with an active asset (simulating a response bypassing abort).
      await act(async () => {
        assetRequests[0]!.gate.resolve(
          jsonResponse(makeAsset({ revision: '1', deleted_at: null })),
        )
      })
      await flushRender()
      assert.match(
        view.text(),
        /在回收站中/,
        'late older GET #1 must NOT overwrite newer trashed state',
      )
      assert.ok(view.findButton('恢复'))

      // Transition back to active, start 「编辑」 refresh GET #4, unmount before it resolves.
      await act(async () => {
        notifyCanvasInvalidate()
      })
      await flushRender()
      assert.equal(assetRequests.length, 3)
      await act(async () => {
        assetRequests[2]!.gate.resolve(jsonResponse(makeAsset({ revision: '3' })))
      })
      await flushRender()
      const editBtn = view.findButton('编辑')
      assert.ok(editBtn)
      assert.equal(editBtn.props.disabled, false)

      await act(async () => {
        ;(editBtn.props.onClick as (() => void) | undefined)?.()
      })
      await flushRender()
      assert.equal(assetRequests.length, 4)

      await view.unmount()
      assert.equal(assetRequests[3]!.signal?.aborted, true)
      await act(async () => {
        assetRequests[3]!.gate.resolve(jsonResponse(makeAsset({ revision: '3' })))
      })
      await flushRender()
      assert.equal(
        editCalls,
        0,
        'onEditCharacter must NOT run after component unmounts',
      )
    },
  )
})

test('mounted AgentCharacterCard does NOT show 「已放到画布」 when placement returns false (P2-1)', async () => {
  const detailPayload = JSON.stringify({
    asset_id: ASSET_ID_1,
    revision: '1',
    content_revision_id: REV_CHAR_1,
    title: '芙宁娜 · 常服',
    character: {
      name: '芙宁娜',
      view_count: 1,
      views: [{ content_revision_id: REV_IMG_1, view: 'front' }],
    },
  })
  let shouldSucceed = false
  let placeCalls = 0

  await withMockBrowserEnv(
    (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/blocks/ccbk_place/detail')) {
        return Promise.resolve(
          jsonResponse({
            step_id: 'step_ccbk_place',
            tool_key: 'create_character',
            arguments: {},
            result: detailPayload,
          }),
        )
      }
      if (url.includes(`/assets/${ASSET_ID_1}`)) {
        return Promise.resolve(jsonResponse(makeAsset()))
      }
      throw new Error(`unexpected fetch: ${url}`)
    },
    async () => {
      const turn: TurnContext = {
        account: 'acct_test',
        canvas: makeCanvas([]),
        onEditCharacter: () => {},
        onPlaceCharacter: async () => {
          placeCalls++
          return shouldSucceed
        },
      }
      const view = await mountComponent(
        createElement(
          AgentTurnContext.Provider,
          { value: turn },
          createElement(AgentCharacterCard, {
            block: succeededToolBlock('ccbk_place', 'create_character'),
          }),
        ),
      )
      await flushRender()

      const placeBtn = view.findButton('放到画布')
      assert.ok(placeBtn)
      assert.equal(placeBtn.props.disabled, false)

      await act(async () => {
        ;(placeBtn.props.onClick as (() => void) | undefined)?.()
      })
      await flushRender()
      assert.equal(placeCalls, 1)
      assert.equal(
        view.text().includes('已放到画布'),
        false,
        'rejected placement must NOT display 「已放到画布」',
      )
      assert.match(view.text(), /未能放到画布/)
      assert.equal(
        view.findButton('放到画布')?.props.disabled,
        false,
        'button remains actionable after rejected placement',
      )

      // Retrying once placement succeeds shows 「已放到画布」.
      shouldSucceed = true
      await act(async () => {
        ;(view.findButton('放到画布')?.props.onClick as (() => void) | undefined)?.()
      })
      await flushRender()
      assert.equal(placeCalls, 2)
      assert.match(view.text(), /已放到画布/)
      await view.unmount()
    },
  )
})

test('mounted AgentCharacterCard rejects corrupted receipts without fetching assets and disables undo on missing/invalid expiry (P2-4)', async () => {
  let assetFetchCount = 0

  await withMockBrowserEnv(
    (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/blocks/ccbk_bad/detail')) {
        return Promise.resolve(
          jsonResponse({
            step_id: 'step_ccbk_bad',
            tool_key: 'create_character',
            arguments: {},
            result: JSON.stringify({
              asset_id: 'ccas_malformed',
              revision: '1',
              content_revision_id: REV_CHAR_1,
              character: {
                name: '坏数据',
                views: [{ content_revision_id: REV_IMG_1, view: 'front' }],
              },
            }),
          }),
        )
      }
      if (url.includes('/blocks/ccbk_no_exp/detail')) {
        return Promise.resolve(
          jsonResponse({
            step_id: 'step_ccbk_no_exp',
            tool_key: 'revise_character',
            arguments: {},
            result: JSON.stringify({
              asset_id: ASSET_ID_1,
              revision: '2',
              content_revision_id: REV_CHAR_2,
              previous_content_revision_id: REV_CHAR_1,
              reused: false,
              title: '芙宁娜 · 常服',
              character: {
                name: '芙宁娜',
                view_count: 1,
                views: [{ content_revision_id: REV_IMG_1, view: 'front' }],
              },
            }),
          }),
        )
      }
      if (url.includes('/blocks/ccbk_bad_exp/detail')) {
        return Promise.resolve(
          jsonResponse({
            step_id: 'step_ccbk_bad_exp',
            tool_key: 'revise_character',
            arguments: {},
            result: JSON.stringify({
              asset_id: ASSET_ID_1,
              revision: '2',
              content_revision_id: REV_CHAR_2,
              previous_content_revision_id: REV_CHAR_1,
              undo_expires_at: 'not-a-timestamp',
              reused: false,
              title: '芙宁娜 · 常服',
              character: {
                name: '芙宁娜',
                view_count: 1,
                views: [{ content_revision_id: REV_IMG_1, view: 'front' }],
              },
            }),
          }),
        )
      }
      if (url.includes('/assets/')) {
        assetFetchCount++
        return Promise.resolve(jsonResponse(makeAsset({ revision: '2' })))
      }
      throw new Error(`unexpected fetch: ${url}`)
    },
    async () => {
      const turn: TurnContext = {
        account: 'acct_test',
        canvas: makeCanvas([]),
        onEditCharacter: () => {},
        onPlaceCharacter: () => Promise.resolve(true),
      }
      // 1. Corrupted receipt renders nothing and triggers 0 asset GETs.
      const badView = await mountComponent(
        createElement(
          AgentTurnContext.Provider,
          { value: turn },
          createElement(AgentCharacterCard, {
            block: succeededToolBlock('ccbk_bad', 'create_character'),
          }),
        ),
      )
      await flushRender()
      assert.equal(badView.text(), '')
      assert.equal(assetFetchCount, 0)
      await badView.unmount()

      // 2. Revise receipt without undo_expires_at disables 「撤回」.
      const missingExpiryView = await mountComponent(
        createElement(
          AgentTurnContext.Provider,
          { value: turn },
          createElement(AgentCharacterCard, {
            block: succeededToolBlock('ccbk_no_exp', 'revise_character'),
          }),
        ),
      )
      await flushRender()
      assert.equal(missingExpiryView.findButton('撤回')?.props.disabled, true)
      assert.match(missingExpiryView.text(), /撤回已过期，请打开编辑/)
      await missingExpiryView.unmount()

      // 3. Revise receipt with unparseable undo_expires_at disables 「撤回」.
      const badExpiryView = await mountComponent(
        createElement(
          AgentTurnContext.Provider,
          { value: turn },
          createElement(AgentCharacterCard, {
            block: succeededToolBlock('ccbk_bad_exp', 'revise_character'),
          }),
        ),
      )
      await flushRender()
      assert.equal(badExpiryView.findButton('撤回')?.props.disabled, true)
      assert.match(badExpiryView.text(), /撤回已过期，请打开编辑/)
      await badExpiryView.unmount()
    },
  )
})

test('useAgentCatalog issues strictly bounded requests under continuous /agent/catalog failures (P1-8)', async () => {
  assert.equal(
    shouldRetryCatalogOnOpen({
      wasOpen: false,
      isOpen: true,
      canvasID: 'cw_1',
      hasCatalog: false,
      failed: true,
    }),
    true,
  )
  assert.equal(
    shouldRetryCatalogOnOpen({
      wasOpen: true,
      isOpen: true,
      canvasID: 'cw_1',
      hasCatalog: false,
      failed: true,
    }),
    false,
  )

  let catalogRequests = 0
  let latestReload: (() => void) | null = null

  function CatalogHarness({
    canvasID,
    agentOpen,
  }: {
    canvasID: string
    agentOpen: boolean
  }) {
    const state = useAgentCatalog('acct_test', canvasID, agentOpen)
    latestReload = state.reload
    return createElement(
      'div',
      null,
      state.failed ? 'failed' : state.catalog ? 'loaded' : 'loading',
    )
  }

  await withMockBrowserEnv(
    (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.endsWith('/agent/catalog')) {
        catalogRequests++
        return Promise.resolve(
          jsonResponse(
            { error: { code: 'internal', message: '服务暂不可用' } },
            500,
          ),
        )
      }
      throw new Error(`unexpected fetch: ${url}`)
    },
    async () => {
      const view = await mountComponent(
        createElement(CatalogHarness, { canvasID: 'cw_1', agentOpen: false }),
      )
      await flushRender(15)
      assert.equal(view.text(), 'failed')
      assert.equal(catalogRequests, 1, 'initial mount fetches catalog once')

      // Closed -> open transition retries at most once, even though /agent/catalog still fails.
      await view.rerender(
        createElement(CatalogHarness, { canvasID: 'cw_1', agentOpen: true }),
      )
      await flushRender(25)
      assert.equal(view.text(), 'failed')
      assert.equal(
        catalogRequests,
        2,
        'opening panel retries once and MUST NOT enter an infinite retry loop',
      )

      // Staying open never triggers additional retries.
      await view.rerender(
        createElement(CatalogHarness, { canvasID: 'cw_1', agentOpen: true }),
      )
      await flushRender(25)
      assert.equal(catalogRequests, 2)

      // Closing and reopening retries once more and stops again.
      await view.rerender(
        createElement(CatalogHarness, { canvasID: 'cw_1', agentOpen: false }),
      )
      await flushRender(10)
      assert.equal(catalogRequests, 2)

      await view.rerender(
        createElement(CatalogHarness, { canvasID: 'cw_1', agentOpen: true }),
      )
      await flushRender(25)
      assert.equal(catalogRequests, 3)

      // Explicit retry triggers exactly one more attempt.
      await act(async () => {
        latestReload?.()
      })
      await flushRender(25)
      assert.equal(catalogRequests, 4)
      await view.unmount()
    },
  )
})

test('quick-intent pending persistence and mounted reload recovery preserve original unsent composer draft (P1-7)', async () => {
  const storage = memoryStorage()
  const pendingKey = agentPendingKey('acct_test', 'cw_1')
  const reloadKey = agentReloadDraftKey('acct_test', 'cw_1')
  const quickIntentKey = agentQuickIntentPendingKey('acct_test', 'cw_1')

  const originalDraft: AgentDraft = {
    conversation: 'conv_1',
    selectionRequired: true, resolutionRequired: true, reasoningEffort: 'high',
    model: 'vision-1',
    skill: '',
    text: '请保留这段还没发出去的草稿',
    materials: [{ id: REV_CHAR_1, title: '芙宁娜 · 常服', kind: 'character' }],
  }
  const intent: AgentQuickIntent = {
    id: 'intent_reload_1',
    canvasID: 'cw_1',
    skillID: 'sk_sheet',
    skillVersionID: 'skv_sheet_1',
    skillDisplayName: '角色设定图',
    skillVersionNumber: 1,
    contentRevisionID: REV_IMG_1,
    contentTitle: '立绘原图',
    text: '生成角色设定图',
  }

  // 1. Multi-step chain (fresh chat): step 1 advances to step 2, then reloads while pending.
  const frozenFresh = freezeQuickIntentSubmission(intent, '', 'vision-1', null)
  const freshChain: PendingAgentChain = {
    steps: [
      conversationStep('cw_1'),
      ...messageSteps(conversationSlot, frozenFresh.send),
    ],
  }
  writeQuickIntentPending(storage, quickIntentKey, freshChain, {
    ...originalDraft,
    conversation: '',
  })
  const advanced = advanceChain(freshChain, { id: 'conv_fresh_99' })
  assert.ok(advanced)
  assert.equal(advanced.draft, undefined, 'quick-intent chain omits draft')
  storage.setItem(pendingKey, JSON.stringify(advanced))

  const recoveredFresh = recoverPendingOnMount(storage, {
    pendingKey,
    reloadKey,
    quickIntentKey,
  })
  assert.equal(recoveredFresh.isQuickIntent, true)
  assert.equal(recoveredFresh.draftToRestore?.selectionRequired, true)
  assert.equal(recoveredFresh.draftToRestore?.resolutionRequired, true)
  assert.equal(recoveredFresh.draftToRestore?.reasoningEffort, 'high')
  assert.equal(recoveredFresh.pending?.steps[0]?.path, '/conversations/conv_fresh_99/runs')
  assert.equal(recoveredFresh.draftToRestore?.text, '请保留这段还没发出去的草稿')
  assert.equal(recoveredFresh.draftToRestore?.materials?.[0]?.kind, 'character')
  assert.notEqual(recoveredFresh.draftToRestore?.text, frozenFresh.saved.text)

  // 2. Empty composer before quick intent -> reload keeps composer empty (never fills 「生成角色设定图」).
  storage.removeItem(pendingKey)
  clearQuickIntentPending(storage, quickIntentKey)
  const singleChain: PendingAgentChain = {
    steps: messageSteps('conv_1', frozenFresh.send),
  }
  storage.setItem(pendingKey, JSON.stringify(singleChain))
  writeQuickIntentPending(storage, quickIntentKey, singleChain, undefined)
  const recoveredEmpty = recoverPendingOnMount(storage, {
    pendingKey,
    reloadKey,
    quickIntentKey,
  })
  assert.equal(recoveredEmpty.isQuickIntent, true)
  assert.equal(recoveredEmpty.draftToRestore, null)

  // 3. Queued quick intent (draft.queueItem set) -> reload never overwrites composer with queued command.
  clearQuickIntentPending(storage, quickIntentKey)
  const queuedChain: PendingAgentChain = {
    steps: messageSteps('conv_1', frozenFresh.send),
    draft: { ...frozenFresh.saved, conversation: 'conv_1', queueItem: 'q_1' },
  }
  storage.setItem(pendingKey, JSON.stringify(queuedChain))
  const recoveredQueued = recoverPendingOnMount(storage, {
    pendingKey,
    reloadKey,
    quickIntentKey,
  })
  assert.equal(recoveredQueued.isQuickIntent, false)
  assert.equal(recoveredQueued.draftToRestore, null)
  assert.equal(recoveredQueued.pending?.draft?.queueItem, 'q_1')

  // 4. Mounted lifecycle test: send quick intent -> 503 unknown -> unmount/remount -> resend replays same operation while keeping composer draft untouched.
  const reloadStorage = memoryStorage()
  const sentOperations: string[] = []
  let failOnce = true

  function QuickIntentReloadHarness({ initialDraft }: { initialDraft?: AgentDraft }) {
    const [composerDraft, setComposerDraft] = useState<AgentDraft | undefined>(
      initialDraft,
    )
    const [pending, setPending] = useState<PendingAgentChain | null>(null)
    const pendingRef = useRef<PendingAgentChain | null>(null)
    const isQuickRef = useRef(false)
    const composerRef = useRef(composerDraft)
    composerRef.current = composerDraft

    useEffect(() => {
      const recovered = recoverPendingOnMount(reloadStorage, {
        pendingKey,
        reloadKey,
        quickIntentKey,
      })
      pendingRef.current = recovered.pending
      setPending(recovered.pending)
      isQuickRef.current = recovered.isQuickIntent
      if (recovered.draftToRestore) setComposerDraft(recovered.draftToRestore)
    }, [])

    async function runChain(chain: PendingAgentChain, keepDraft: boolean) {
      const save = (
        expected: PendingAgentChain | null,
        next: PendingAgentChain | null,
      ) => {
        if (!replacePendingChain(reloadStorage, pendingKey, expected, next))
          return false
        pendingRef.current = next
        setPending(next)
        if (!next) {
          isQuickRef.current = false
          clearQuickIntentPending(reloadStorage, quickIntentKey)
        }
        return true
      }
      if (!save(pendingRef.current, chain)) return
      if (keepDraft) {
        isQuickRef.current = true
        writeQuickIntentPending(
          reloadStorage,
          quickIntentKey,
          chain,
          composerRef.current,
        )
      }
      const outcome = await performAgentChain(
        chain,
        {
          owns: (expected) =>
            ownsPendingChain(reloadStorage, pendingKey, expected),
          save,
        },
        async (_path, _body, op) => {
          sentOperations.push(op)
          if (failOnce) {
            failOnce = false
            throw new Error('503 temporary outage')
          }
          return { id: 'run_ok', conversation_id: 'conv_1' }
        },
      )
      if (outcome.kind === 'done' && !keepDraft) {
        setComposerDraft(undefined)
      }
    }

    return createElement(
      'div',
      null,
      createElement('span', { 'data-role': 'draft' }, composerDraft?.text ?? ''),
      createElement(
        'button',
        {
          type: 'button',
          onClick: () => {
            const frozen = freezeQuickIntentSubmission(
              intent,
              'conv_1',
              'vision-1',
              null,
            )
            void runChain(
              { steps: messageSteps('conv_1', frozen.send) },
              true,
            )
          },
        },
        '触发设定图',
      ),
      pending
        ? createElement(
            'button',
            {
              type: 'button',
              onClick: () => {
                const saved = pendingRef.current
                if (!saved) return
                const keepDraft = isQuickRef.current || !saved.draft
                void runChain(saved, keepDraft)
              },
            },
            '重新发送',
          )
        : null,
    )
  }

  // Session 1: creator has unsent draft, fires quick intent, hits unknown 503.
  const firstMount = await mountComponent(
    createElement(QuickIntentReloadHarness, { initialDraft: originalDraft }),
  )
  await flushRender()
  await act(async () => {
    ;(firstMount.findButton('触发设定图')?.props.onClick as (() => void) | undefined)?.()
  })
  await flushRender()
  assert.equal(sentOperations.length, 1)
  assert.ok(firstMount.findButton('重新发送'))
  assert.match(firstMount.text(), /请保留这段还没发出去的草稿/)
  assert.equal(firstMount.text().includes('生成角色设定图'), false)
  await firstMount.unmount()

  // Session 2 (simulated page reload): mounts fresh with empty initial state, recovers from storage.
  const reloadedMount = await mountComponent(
    createElement(QuickIntentReloadHarness, {}),
  )
  await flushRender()
  assert.match(
    reloadedMount.text(),
    /请保留这段还没发出去的草稿/,
    'reload MUST restore original unsent composer draft',
  )
  assert.equal(
    reloadedMount.text().includes('生成角色设定图'),
    false,
    'reload MUST NOT overwrite composer with quick-intent command text',
  )
  const resendBtn = reloadedMount.findButton('重新发送')
  assert.ok(resendBtn)

  // Clicking 「重新发送」 replays the exact same operation_id and keeps composer draft untouched!
  await act(async () => {
    ;(resendBtn.props.onClick as (() => void) | undefined)?.()
  })
  await flushRender()
  assert.equal(sentOperations.length, 2)
  assert.equal(
    sentOperations[0],
    sentOperations[1],
    'resend replays original quick-intent operation id',
  )
  assert.equal(reloadedMount.findButton('重新发送'), undefined)
  assert.match(
    reloadedMount.text(),
    /请保留这段还没发出去的草稿/,
    'completing quick-intent resend MUST NOT clear original unsent composer draft',
  )
  assert.equal(reloadStorage.getItem(pendingKey), null)
  assert.equal(reloadStorage.getItem(quickIntentKey), null)
  await reloadedMount.unmount()
})

// ---- Character Card Lightbox Viewer Gallery Navigation ----

function makeCharacterAsset(
  id: string,
  character: Character,
  title = `${character.name}${character.variant ? ` · ${character.variant}` : ''}`,
): Asset {
  return makeAsset({
    id,
    title,
    kind: 'character',
    content_revision_id: REV_CHAR_1,
    character: {
      name: character.name,
      variant: character.variant,
      ip: character.ip,
      work: character.work,
      view_count: character.views.length,
    },
    content: {
      id: REV_CHAR_1,
      content_id: `ccnt_${id}`,
      kind: 'character',
      sequence: '1',
      truncated: false,
      payload: { character },
    },
  })
}

function makeViewerStubs() {
  const actions = {
    overrides: new Map<string, Asset>(),
    blocked: false,
    isBlocked: () => false,
    rate: () => {},
  } as unknown as ReturnType<typeof useActions>
  const organization = {
    overlays: null,
    metadata: () => {},
    organize: () => {},
    action: () => {},
    restore: () => {},
  } as unknown as ReturnType<typeof useOrganization>
  return { actions, organization }
}

test('characterViewerSlides orders views (with cover suffix) followed by sources', () => {
  assert.deepEqual(characterViewerSlides(undefined), [])
  const slides = characterViewerSlides({
    name: '芙宁娜',
    variant: '常服',
    appearance: '白蓝礼服，异色双瞳',
    views: [
      { content_revision_id: REV_IMG_1, view: 'turnaround', note: '三视图' },
      { content_revision_id: REV_IMG_2, view: 'front' },
    ],
    sources: [{ content_revision_id: REV_IMG_3 }],
  })
  assert.deepEqual(slides, [
    {
      key: `view:0:${REV_IMG_1}`,
      content_revision_id: REV_IMG_1,
      label: '设定图 · 封面',
      note: '三视图',
      kind: 'view',
    },
    {
      key: `view:1:${REV_IMG_2}`,
      content_revision_id: REV_IMG_2,
      label: '正面',
      kind: 'view',
    },
    {
      key: `source:0:${REV_IMG_3}`,
      content_revision_id: REV_IMG_3,
      label: '原始素材 1',
      kind: 'source',
    },
  ])
})

test('mounted AssetViewer steps through character views & sources via arrows, keyboard, swipe, and right-panel thumbnails', async () => {
  const characterCard = makeCharacterAsset(ASSET_ID_1, {
    name: '芙宁娜',
    variant: '常服',
    appearance: '白蓝礼服，异色双瞳',
    views: [
      { content_revision_id: REV_IMG_1, view: 'turnaround' },
      { content_revision_id: REV_IMG_2, view: 'front' },
    ],
    sources: [{ content_revision_id: REV_IMG_3 }],
  })
  const { actions, organization } = makeViewerStubs()

  await withMockBrowserEnv(
    (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes(`/assets/${ASSET_ID_1}`)) {
        return Promise.resolve(jsonResponse(characterCard))
      }
      throw new Error(`unexpected fetch: ${url}`)
    },
    async (portalBody) => {
      const view = await mountComponent(
        createElement(AssetViewer, {
          items: [characterCard],
          initialID: ASSET_ID_1,
          catalog: null,
          actions,
          organization,
          refresh: 0,
          onClose: () => {},
        }),
      )
      await flushRender()

      const findByClass = (cls: string) =>
        findElements(
          portalBody.children,
          (el) =>
            typeof el.props.className === 'string' &&
            el.props.className.split(/\s+/).includes(cls),
        )
      const countText = () => {
        const el = findByClass('v-count')[0]
        assert.ok(el, 'expected .v-count element')
        return nodeText(el.children)
      }
      const stageRevision = () => {
        const el = findByClass('v-character-stage')[0]
        assert.ok(el, 'expected .v-character-stage element')
        return el.props['data-revision-id']
      }
      const prevBtn = () => findByClass('prev')[0]!
      const nextBtn = () => findByClass('next')[0]!
      const thumbs = () => findByClass('v-character-thumb')

      // Initial state: 1 / 3 · 设定图 · 封面; next enabled, prev disabled.
      assert.equal(countText(), '1 / 3 · 设定图 · 封面')
      assert.equal(stageRevision(), REV_IMG_1)
      assert.equal(prevBtn().props.disabled, true)
      assert.equal(nextBtn().props.disabled, false)
      assert.equal(thumbs().length, 3)
      assert.deepEqual(
        thumbs().map((btn) => btn.props['aria-pressed']),
        [true, false, false],
      )

      // Click > to step 1 -> 2 -> 3.
      await act(async () => {
        ;(nextBtn().props.onClick as () => void)()
      })
      assert.equal(countText(), '2 / 3 · 正面')
      assert.equal(stageRevision(), REV_IMG_2)
      assert.equal(prevBtn().props.disabled, false)
      assert.equal(nextBtn().props.disabled, false)
      assert.deepEqual(
        thumbs().map((btn) => btn.props['aria-pressed']),
        [false, true, false],
      )

      await act(async () => {
        ;(nextBtn().props.onClick as () => void)()
      })
      assert.equal(countText(), '3 / 3 · 原始素材 1')
      assert.equal(stageRevision(), REV_IMG_3)
      assert.equal(prevBtn().props.disabled, false)
      assert.equal(nextBtn().props.disabled, true)
      assert.deepEqual(
        thumbs().map((btn) => btn.props['aria-pressed']),
        [false, false, true],
      )

      // Click < to step back 3 -> 2.
      await act(async () => {
        ;(prevBtn().props.onClick as () => void)()
      })
      assert.equal(countText(), '2 / 3 · 正面')
      assert.equal(stageRevision(), REV_IMG_2)

      // ArrowLeft / ArrowRight keyboard navigation on dialog.
      const dialog = findByClass('viewer')[0]!
      const pressKey = async (key: 'ArrowLeft' | 'ArrowRight') => {
        await act(async () => {
          ;(dialog.props.onKeyDown as (e: unknown) => void)({
            key,
            target: dialog,
            nativeEvent: { isComposing: false },
            preventDefault() {},
            stopPropagation() {},
          })
        })
      }
      await pressKey('ArrowLeft')
      assert.equal(countText(), '1 / 3 · 设定图 · 封面')
      assert.equal(stageRevision(), REV_IMG_1)
      await pressKey('ArrowRight')
      assert.equal(countText(), '2 / 3 · 正面')
      assert.equal(stageRevision(), REV_IMG_2)

      // Horizontal touch swipe left advances 2 -> 3.
      const stage = findByClass('v-character-stage')[0]!
      await act(async () => {
        ;(stage.props.onPointerDown as (e: unknown) => void)({
          pointerId: 1,
          pointerType: 'touch',
          clientX: 300,
          clientY: 200,
        })
        ;(stage.props.onPointerUp as (e: unknown) => void)({
          pointerId: 1,
          pointerType: 'touch',
          clientX: 180,
          clientY: 205,
        })
      })
      assert.equal(countText(), '3 / 3 · 原始素材 1')
      assert.equal(stageRevision(), REV_IMG_3)

      // Clicking thumbnails in AssetInfoPanel jumps directly to chosen slide.
      await act(async () => {
        ;(thumbs()[0]!.props.onClick as () => void)()
      })
      assert.equal(countText(), '1 / 3 · 设定图 · 封面')
      assert.equal(stageRevision(), REV_IMG_1)
      assert.equal(thumbs()[0]!.props['aria-pressed'], true)

      await act(async () => {
        ;(thumbs()[2]!.props.onClick as () => void)()
      })
      assert.equal(countText(), '3 / 3 · 原始素材 1')
      assert.equal(stageRevision(), REV_IMG_3)
      assert.equal(thumbs()[2]!.props['aria-pressed'], true)

      await view.unmount()
    },
  )
})

test('mounted AssetViewer seamlessly steps across character slides into the next asset when items.length > 1', async () => {
  const characterCard = makeCharacterAsset(ASSET_ID_1, {
    name: '芙宁娜',
    variant: '常服',
    appearance: '白蓝礼服',
    views: [
      { content_revision_id: REV_IMG_1, view: 'turnaround' },
      { content_revision_id: REV_IMG_2, view: 'front' },
    ],
    sources: [],
  })
  const textAsset = makeAsset({
    id: ASSET_ID_2,
    title: '拍摄笔记',
    kind: 'text',
    content_revision_id: REV_TXT_1,
    character: undefined,
    content: {
      id: REV_TXT_1,
      content_id: `ccnt_${ASSET_ID_2}`,
      kind: 'text',
      sequence: '1',
      truncated: false,
      payload: { body: '棚拍柔和浅灰背景' },
    },
  })
  const { actions, organization } = makeViewerStubs()

  await withMockBrowserEnv(
    (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes(`/assets/${ASSET_ID_1}`)) {
        return Promise.resolve(jsonResponse(characterCard))
      }
      if (url.includes(`/assets/${ASSET_ID_2}`)) {
        return Promise.resolve(jsonResponse(textAsset))
      }
      throw new Error(`unexpected fetch: ${url}`)
    },
    async (portalBody) => {
      const view = await mountComponent(
        createElement(AssetViewer, {
          items: [characterCard, textAsset],
          initialID: ASSET_ID_1,
          catalog: null,
          actions,
          organization,
          refresh: 0,
          onClose: () => {},
        }),
      )
      await flushRender()

      const findByClass = (cls: string) =>
        findElements(
          portalBody.children,
          (el) =>
            typeof el.props.className === 'string' &&
            el.props.className.split(/\s+/).includes(cls),
        )
      const countText = () => nodeText(findByClass('v-count')[0]!.children)
      const prevBtn = () => findByClass('prev')[0]!
      const nextBtn = () => findByClass('next')[0]!

      // Asset 1, slide 1 / 2
      assert.equal(countText(), '1 / 2 · 图 1 / 2（设定图 · 封面）')
      assert.equal(
        findByClass('v-character-stage')[0]?.props['data-revision-id'],
        REV_IMG_1,
      )
      assert.equal(prevBtn().props.disabled, true)
      assert.equal(nextBtn().props.disabled, false)

      // Click > -> Asset 1, slide 2 / 2
      await act(async () => {
        ;(nextBtn().props.onClick as () => void)()
      })
      assert.equal(countText(), '1 / 2 · 图 2 / 2（正面）')
      assert.equal(
        findByClass('v-character-stage')[0]?.props['data-revision-id'],
        REV_IMG_2,
      )
      assert.equal(nextBtn().props.disabled, false)

      // Click > past last slide -> advances to Asset 2
      await act(async () => {
        ;(nextBtn().props.onClick as () => void)()
      })
      await flushRender()
      assert.equal(countText(), '2 / 2')
      assert.match(nodeText(portalBody.children), /棚拍柔和浅灰背景/)
      assert.equal(prevBtn().props.disabled, false)
      assert.equal(nextBtn().props.disabled, true)

      // Click < -> returns to Asset 1 reset to slide 0
      await act(async () => {
        ;(prevBtn().props.onClick as () => void)()
      })
      await flushRender()
      assert.equal(countText(), '1 / 2 · 图 1 / 2（设定图 · 封面）')
      assert.equal(
        findByClass('v-character-stage')[0]?.props['data-revision-id'],
        REV_IMG_1,
      )

      await view.unmount()
    },
  )
})

// ---- Canvas Character Node Inspection (CharacterNodeViewer, outbox, CanvasView) ----

function makeCharacterNode(
  character: Character,
  over: {
    id?: string
    title?: string
    revisionID?: string
    contentState?: CanvasNode['status']['content_state']
    assetID?: string
    latestRevisionID?: string
    actions?: string[]
  } = {},
): CanvasNode {
  const id = over.id ?? 'cwnode_char_1'
  const revisionID = over.revisionID ?? REV_CHAR_1
  return {
    id,
    parent_id: null,
    metadata: {
      type_key: 'core.character',
      type_version: 1,
      title: over.title ?? character.name,
      intent: '',
      x: 120,
      y: 80,
      width: 300,
      height: 220,
      z_order: 0,
    },
    prompt: null,
    capabilities: {
      actions: over.actions ?? [
        'move',
        'resize',
        'rename',
        'duplicate',
        'remove',
        'reference',
        'update_character',
        'maximize',
      ],
      prompt_mode: 'unavailable',
      disabled_reason: null,
    },
    status: {
      content_state: over.contentState ?? 'ready',
      generation_state: 'idle',
      active_execution_id: null,
      latest_execution_id: null,
      apply_state: null,
      error: null,
      status_revision: '1',
    },
    placement_revision: '1',
    data_revision: '1',
    data: {
      schema_version: 1,
      config: {},
      content_id: `ccnt_${id}`,
      content_revision_id: revisionID,
      selected_version_id: null,
      document_id: null,
    },
    content: {
      id: revisionID,
      content_id: `ccnt_${id}`,
      kind: 'character',
      sequence: '1',
      truncated: false,
      payload: { character },
    },
    character: {
      name: character.name,
      cover_revision_id: character.views[0]?.content_revision_id ?? REV_IMG_1,
      view_count: character.views.length,
      ...(over.assetID ? { asset_id: over.assetID } : {}),
      ...(over.latestRevisionID
        ? { latest_revision_id: over.latestRevisionID }
        : {}),
    },
  }
}

test('mounted CharacterNodeViewer supports gallery carousel, thumbnails, keyboard, metadata, and safe URLs', async () => {
  const node = makeCharacterNode(
    {
      name: '芙宁娜',
      variant: '常服',
      ip: { name: '原神', key: 'genshin-impact' },
      work: '枫丹篇',
      aliases: ['水神', '芙芙'],
      appearance: '白蓝礼服，异色双瞳，礼帽配水滴饰件',
      origin: 'ip',
      attribution: '官方角色设定集',
      source_urls: [
        'https://example.com/furina',
        'javascript:alert(1)',
        'https://alice:secret@example.com/private',
      ],
      views: [
        { content_revision_id: REV_IMG_1, view: 'turnaround', note: '三视图' },
        { content_revision_id: REV_IMG_2, view: 'front' },
      ],
      sources: [{ content_revision_id: REV_IMG_3 }],
    },
    { title: '画布上的芙宁娜', assetID: ASSET_ID_1 },
  )

  await withMockBrowserEnv(
    (input) => {
      throw new Error(`unexpected fetch: ${String(input)}`)
    },
    async (portalBody) => {
      const view = await mountComponent(
        createElement(CharacterNodeViewer, {
          node,
          disabled: false,
          onEditCharacter: () => {},
          onClose: () => {},
        }),
      )
      await flushRender()

      const findByClass = (cls: string) =>
        findElements(
          portalBody.children,
          (el) =>
            typeof el.props.className === 'string' &&
            el.props.className.split(/\s+/).includes(cls),
        )
      const countText = () => nodeText(findByClass('v-count')[0]!.children)
      const stageRevision = () =>
        findByClass('v-character-stage')[0]?.props['data-revision-id']
      const prevBtn = () => findByClass('prev')[0]!
      const nextBtn = () => findByClass('next')[0]!
      const thumbs = () => findByClass('v-character-thumb')
      const allText = () => nodeText(portalBody.children)

      // Metadata, identity, aliases, appearance, distinct node title, safe URL filtering.
      assert.match(allText(), /角色卡 · 共 2 张参考图/)
      assert.match(allText(), /节点名称/)
      assert.match(allText(), /画布上的芙宁娜/)
      assert.match(allText(), /白蓝礼服，异色双瞳，礼帽配水滴饰件/)
      assert.match(allText(), /原神 · 枫丹篇 · 常服/)
      assert.match(allText(), /别名 · 水神、芙芙/)
      assert.match(allText(), /作品衍生/)
      assert.match(allText(), /官方角色设定集/)
      assert.match(allText(), /三视图/)

      const links = findElements(portalBody.children, (el) => el.type === 'a')
      assert.equal(links.length, 1, 'only safe http/https URL without credentials becomes a link')
      assert.equal(links[0]!.props.href, 'https://example.com/furina')
      assert.equal(links[0]!.props.target, '_blank')
      assert.equal(links[0]!.props.rel, 'noreferrer')

      // Initial carousel slide + arrows + thumbnails.
      assert.equal(countText(), '1 / 3 · 设定图 · 封面')
      assert.equal(stageRevision(), REV_IMG_1)
      assert.equal(prevBtn().props.disabled, true)
      assert.equal(nextBtn().props.disabled, false)
      assert.equal(thumbs().length, 3)
      assert.deepEqual(
        thumbs().map((btn) => btn.props['aria-pressed']),
        [true, false, false],
      )

      // Step via > button: 1 -> 2 -> 3.
      await act(async () => {
        ;(nextBtn().props.onClick as () => void)()
      })
      assert.equal(countText(), '2 / 3 · 正面')
      assert.equal(stageRevision(), REV_IMG_2)

      await act(async () => {
        ;(nextBtn().props.onClick as () => void)()
      })
      assert.equal(countText(), '3 / 3 · 原始素材 1')
      assert.equal(stageRevision(), REV_IMG_3)
      assert.equal(nextBtn().props.disabled, true)

      // Keyboard ArrowLeft / ArrowRight on dialog.
      const dialog = findByClass('viewer')[0]!
      const pressKey = async (key: 'ArrowLeft' | 'ArrowRight') => {
        await act(async () => {
          ;(dialog.props.onKeyDown as (e: unknown) => void)({
            key,
            target: dialog,
            nativeEvent: { isComposing: false },
            preventDefault() {},
            stopPropagation() {},
          })
        })
      }
      await pressKey('ArrowLeft')
      assert.equal(countText(), '2 / 3 · 正面')
      assert.equal(stageRevision(), REV_IMG_2)
      await pressKey('ArrowRight')
      assert.equal(countText(), '3 / 3 · 原始素材 1')
      assert.equal(stageRevision(), REV_IMG_3)

      // Click thumbnail to jump directly back to slide 0.
      await act(async () => {
        ;(thumbs()[0]!.props.onClick as () => void)()
      })
      assert.equal(countText(), '1 / 3 · 设定图 · 封面')
      assert.equal(stageRevision(), REV_IMG_1)
      assert.equal(thumbs()[0]!.props['aria-pressed'], true)

      await view.unmount()
    },
  )
})

test('mounted CharacterNodeViewer shows historical notice, triggers update, and resets slide index on revision change', async () => {
  const oldNode = makeCharacterNode(
    {
      name: '芙宁娜',
      appearance: '旧版本外貌',
      views: [
        { content_revision_id: REV_IMG_1, view: 'turnaround' },
        { content_revision_id: REV_IMG_2, view: 'front' },
      ],
      sources: [],
    },
    {
      revisionID: REV_CHAR_1,
      assetID: ASSET_ID_1,
      latestRevisionID: REV_CHAR_2,
    },
  )
  const updatedNode = makeCharacterNode(
    {
      name: '芙宁娜',
      appearance: '新版本外貌',
      views: [
        { content_revision_id: REV_IMG_3, view: 'turnaround' },
        { content_revision_id: REV_IMG_1, view: 'back' },
      ],
      sources: [],
    },
    {
      revisionID: REV_CHAR_2,
      assetID: ASSET_ID_1,
    },
  )
  const updateCalls: Array<{ nodeID: string; revisionID: string }> = []

  await withMockBrowserEnv(
    (input) => {
      throw new Error(`unexpected fetch: ${String(input)}`)
    },
    async (portalBody) => {
      const view = await mountComponent(
        createElement(CharacterNodeViewer, {
          node: oldNode,
          disabled: false,
          onUpdateVersion: (nodeID, revisionID) => {
            updateCalls.push({ nodeID, revisionID })
          },
          onEditCharacter: () => {},
          onClose: () => {},
        }),
      )
      await flushRender()

      const findByClass = (cls: string) =>
        findElements(
          portalBody.children,
          (el) =>
            typeof el.props.className === 'string' &&
            el.props.className.split(/\s+/).includes(cls),
        )
      const findButton = (label: string) =>
        findElements(
          portalBody.children,
          (el) => el.type === 'button' && nodeText(el.children).includes(label),
        )[0]

      assert.match(
        nodeText(portalBody.children),
        /当前画布节点停留在历史版本，资产库已有更新版本。/,
      )
      // Step to slide 1 before updating revision.
      await act(async () => {
        ;(findByClass('next')[0]!.props.onClick as () => void)()
      })
      assert.equal(
        findByClass('v-character-stage')[0]?.props['data-revision-id'],
        REV_IMG_2,
      )

      const updateBtn = findButton('更新角色卡版本')
      assert.ok(updateBtn)
      await act(async () => {
        ;(updateBtn.props.onClick as () => void)()
      })
      assert.deepEqual(updateCalls, [
        { nodeID: oldNode.id, revisionID: REV_CHAR_2 },
      ])

      // Rerender with updated revision: slide index resets cleanly to 0 and historical notice disappears.
      await view.rerender(
        createElement(CharacterNodeViewer, {
          node: updatedNode,
          disabled: false,
          onUpdateVersion: (nodeID, revisionID) => {
            updateCalls.push({ nodeID, revisionID })
          },
          onEditCharacter: () => {},
          onClose: () => {},
        }),
      )
      await flushRender()
      assert.equal(
        nodeText(findByClass('v-count')[0]!.children),
        '1 / 2 · 设定图 · 封面',
      )
      assert.equal(
        findByClass('v-character-stage')[0]?.props['data-revision-id'],
        REV_IMG_3,
      )
      assert.equal(findButton('更新角色卡版本'), undefined)
      assert.equal(
        nodeText(portalBody.children).includes('停留在历史版本'),
        false,
      )

      await view.unmount()
    },
  )
})

test('mounted CharacterNodeViewer handles edit asset fetch (truncated hydration, trashed/404 error, unmount abort)', async () => {
  const node = makeCharacterNode(
    {
      name: '芙宁娜',
      appearance: '白蓝礼服',
      views: [{ content_revision_id: REV_IMG_1, view: 'turnaround' }],
      sources: [],
    },
    { assetID: ASSET_ID_1 },
  )

  // 1. Success path with truncated content hydration.
  const editedAssets: Asset[] = []
  await withMockBrowserEnv(
    (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes(`/assets/${ASSET_ID_1}`)) {
        return Promise.resolve(
          jsonResponse(
            makeAsset({
              id: ASSET_ID_1,
              content_revision_id: REV_CHAR_2,
              content: {
                id: REV_CHAR_2,
                content_id: 'ccnt_char',
                kind: 'character',
                sequence: '2',
                truncated: true,
                payload: {},
              },
            }),
          ),
        )
      }
      if (url.includes(`/content-revisions/${REV_CHAR_2}`)) {
        return Promise.resolve(
          jsonResponse({
            id: REV_CHAR_2,
            content_id: 'ccnt_char',
            kind: 'character',
            sequence: '2',
            truncated: false,
            payload: {
              character: {
                name: '芙宁娜',
                appearance: '完整未截断外貌',
                views: [{ content_revision_id: REV_IMG_1, view: 'turnaround' }],
                sources: [],
              },
            },
          }),
        )
      }
      throw new Error(`unexpected fetch: ${url}`)
    },
    async (portalBody) => {
      const view = await mountComponent(
        createElement(CharacterNodeViewer, {
          node,
          disabled: false,
          onEditCharacter: (asset) => {
            editedAssets.push(asset)
          },
          onClose: () => {},
        }),
      )
      await flushRender()
      const editBtn = findElements(
        portalBody.children,
        (el) => el.type === 'button' && nodeText(el.children).includes('编辑角色卡'),
      )[0]!
      await act(async () => {
        ;(editBtn.props.onClick as () => void)()
      })
      await flushRender()
      assert.equal(editedAssets.length, 1)
      assert.equal(editedAssets[0]!.content?.truncated, false)
      await view.unmount()
    },
  )

  // 2. Trashed backing asset shows Chinese alert instead of calling onEditCharacter.
  let trashedEditCalls = 0
  await withMockBrowserEnv(
    (input) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes(`/assets/${ASSET_ID_1}`)) {
        return Promise.resolve(
          jsonResponse(
            makeAsset({
              id: ASSET_ID_1,
              deleted_at: '2026-11-27T00:00:00Z',
            }),
          ),
        )
      }
      throw new Error(`unexpected fetch: ${url}`)
    },
    async (portalBody) => {
      const view = await mountComponent(
        createElement(CharacterNodeViewer, {
          node,
          disabled: false,
          onEditCharacter: () => {
            trashedEditCalls++
          },
          onClose: () => {},
        }),
      )
      await flushRender()
      const editBtn = findElements(
        portalBody.children,
        (el) => el.type === 'button' && nodeText(el.children).includes('编辑角色卡'),
      )[0]!
      await act(async () => {
        ;(editBtn.props.onClick as () => void)()
      })
      await flushRender()
      assert.equal(trashedEditCalls, 0)
      const alertEl = findElements(
        portalBody.children,
        (el) => el.props.role === 'alert',
      )[0]
      assert.ok(alertEl)
      assert.match(nodeText(alertEl.children), /回收站/)
      await view.unmount()
    },
  )

  // 3. Unmount aborts in-flight edit fetch and never calls onEditCharacter.
  const gate = deferred<Response>()
  let capturedSignal: AbortSignal | null | undefined
  let abortedEditCalls = 0
  await withMockBrowserEnv(
    (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes(`/assets/${ASSET_ID_1}`)) {
        capturedSignal = init?.signal
        return gate.promise
      }
      throw new Error(`unexpected fetch: ${url}`)
    },
    async (portalBody) => {
      const view = await mountComponent(
        createElement(CharacterNodeViewer, {
          node,
          disabled: false,
          onEditCharacter: () => {
            abortedEditCalls++
          },
          onClose: () => {},
        }),
      )
      await flushRender()
      const editBtn = findElements(
        portalBody.children,
        (el) => el.type === 'button' && nodeText(el.children).includes('编辑角色卡'),
      )[0]!
      await act(async () => {
        ;(editBtn.props.onClick as () => void)()
      })
      await flushRender()
      assert.equal(capturedSignal?.aborted, false)
      assert.match(nodeText(portalBody.children), /正在读取…/)

      await view.unmount()
      assert.equal(capturedSignal?.aborted, true)
      await act(async () => {
        gate.resolve(jsonResponse(makeAsset({ id: ASSET_ID_1 })))
      })
      await flushRender()
      assert.equal(abortedEditCalls, 0)
    },
  )
})

test('mounted CharacterNodeViewer supports archived disabled mode and removed-asset snapshot mode', async () => {
  const archivedNode = makeCharacterNode(
    {
      name: '芙宁娜',
      appearance: '白蓝礼服',
      views: [
        { content_revision_id: REV_IMG_1, view: 'turnaround' },
        { content_revision_id: REV_IMG_2, view: 'front' },
      ],
      sources: [],
    },
    { assetID: ASSET_ID_1, latestRevisionID: REV_CHAR_2 },
  )
  const snapshotOnlyNode = makeCharacterNode({
    name: '已移除资产的角色',
    appearance: '画布快照依然可读',
    views: [{ content_revision_id: REV_IMG_1, view: 'front' }],
    sources: [],
  })

  await withMockBrowserEnv(
    (input) => {
      throw new Error(`unexpected fetch: ${String(input)}`)
    },
    async (portalBody) => {
      // 1. Archived/disabled hides write actions while keeping carousel browsing active.
      const archivedView = await mountComponent(
        createElement(CharacterNodeViewer, {
          node: archivedNode,
          disabled: true,
          onUpdateVersion: () => {},
          onEditCharacter: () => {},
          onClose: () => {},
        }),
      )
      await flushRender()
      const findFoot = () =>
        findElements(
          portalBody.children,
          (el) =>
            typeof el.props.className === 'string' &&
            el.props.className.split(/\s+/).includes('v-foot'),
        )
      const findNext = () =>
        findElements(
          portalBody.children,
          (el) =>
            typeof el.props.className === 'string' &&
            el.props.className.split(/\s+/).includes('next'),
        )[0]!
      assert.equal(findFoot().length, 0, 'disabled mode hides write footer')
      assert.equal(findNext().props.disabled, false, 'carousel stays browsable when archived')
      await act(async () => {
        ;(findNext().props.onClick as () => void)()
      })
      assert.match(nodeText(portalBody.children), /2 \/ 2 · 正面/)
      await archivedView.unmount()

      // 2. Removed-asset snapshot (server-populated node.character without asset_id) shows snapshot notice and omits edit button.
      assert.ok(snapshotOnlyNode.character && !snapshotOnlyNode.character.asset_id)
      const snapshotView = await mountComponent(
        createElement(CharacterNodeViewer, {
          node: snapshotOnlyNode,
          disabled: false,
          onEditCharacter: () => {},
          onClose: () => {},
        }),
      )
      await flushRender()
      assert.match(
        nodeText(portalBody.children),
        /当前仅展示画布上保留的角色卡快照，原资产已移入回收站或移除。/,
      )
      assert.equal(findFoot().length, 0)
      await snapshotView.unmount()

      // 3. Optimistic newly-dropped node (node.character === undefined) must NOT flash the removed-asset notice.
      const optimisticNode: CanvasNode = {
        ...snapshotOnlyNode,
        character: undefined,
      }
      const optimisticView = await mountComponent(
        createElement(CharacterNodeViewer, {
          node: optimisticNode,
          disabled: false,
          onEditCharacter: () => {},
          onClose: () => {},
        }),
      )
      await flushRender()
      assert.equal(
        nodeText(portalBody.children).includes('原资产已移入回收站或移除'),
        false,
      )
      assert.equal(findFoot().length, 0)
      await optimisticView.unmount()
    },
  )
})

test('outbox optimistic core.character node sets prompt_mode unavailable and maximize capability, and CanvasView wires all character preview triggers', () => {
  const projected = projectCanvas(makeCanvas([]), [
    {
      id: 'intent_char_1',
      canvasID: 'cw_1',
      state: 'pending',
      kind: 'actions',
      actions: [
        {
          type: 'add_node',
          node_id: 'cwnode_opt_char',
          type_key: 'core.character',
          title: '芙宁娜 · 常服',
          x: 100,
          y: 120,
          asset: {
            asset_id: ASSET_ID_1,
            expected_asset_revision: '1',
            content_revision_id: REV_CHAR_1,
          },
        },
        {
          type: 'add_node',
          node_id: 'cwnode_opt_img',
          type_key: 'core.image',
          title: '立绘',
          x: 420,
          y: 120,
        },
        {
          type: 'add_node',
          node_id: 'cwnode_opt_group',
          type_key: 'core.group',
          title: '分组',
          x: 740,
          y: 120,
        },
      ],
    },
  ])
  const node = projected.nodes.find((n) => n.id === 'cwnode_opt_char')
  assert.ok(node, 'optimistic character node should be projected')
  assert.equal(node.capabilities.prompt_mode, 'unavailable')
  assert.equal(node.capabilities.actions.includes('maximize'), true)
  assert.equal(node.capabilities.actions.includes('update_character'), true)

  const imgNode = projected.nodes.find((n) => n.id === 'cwnode_opt_img')
  assert.equal(imgNode?.capabilities.prompt_mode, 'draft')

  const groupNode = projected.nodes.find((n) => n.id === 'cwnode_opt_group')
  assert.equal(groupNode?.capabilities.prompt_mode, 'unavailable')

  // Verify CanvasView wiring for toolbar, double-click, context menu, Space, and Enter.
  const canvasViewSrc = readFileSync(
    resolve(import.meta.dirname, '../src/creative-canvas/editor/CanvasView.tsx'),
    'utf8',
  )
  assert.match(canvasViewSrc, /function canPreviewCharacter\(n: CanvasNode\)/)
  assert.match(canvasViewSrc, /icon\('查看角色卡', <Maximize2 size=\{16\} \/>, \(\) => onPreview\(one\.id\), '查看角色卡 · Space'\)/)
  assert.match(canvasViewSrc, /label: '查看角色卡'[\s\S]*?shortcut: 'Space'[\s\S]*?action: \(\) => onPreview\(target\.id\)/)
  assert.match(canvasViewSrc, /canPreviewCharacter\(only\)/)
  assert.match(canvasViewSrc, /else if \(active && canPreviewCharacter\(active\.data\.item\)\)\s+onPreview\(selected\)/)
  assert.match(canvasViewSrc, /canPreviewCharacter\(item\)/)

  // Verify e2e mock aligns with server maximize capability.
  const e2eSrc = readFileSync(
    resolve(import.meta.dirname, './creative-character-cards.e2e.mjs'),
    'utf8',
  )
  assert.match(e2eSrc, /\['update_character', 'maximize'\]/)
})

test('mounted TileFace renders character card badge for single/multi-view, trashed, and unavailable cards', async () => {
  const singleView = makeCharacterAsset(ASSET_ID_1, {
    name: '芙宁娜',
    appearance: '白蓝礼服',
    views: [{ content_revision_id: REV_IMG_1, view: 'turnaround' }],
    sources: [],
  })
  const multiView = makeCharacterAsset(ASSET_ID_1, {
    name: '芙宁娜',
    appearance: '白蓝礼服',
    views: [
      { content_revision_id: REV_IMG_1, view: 'turnaround' },
      { content_revision_id: REV_IMG_2, view: 'front' },
      { content_revision_id: REV_IMG_3, view: 'back' },
    ],
    sources: [],
  })
  const trashedMultiView: Asset = {
    ...multiView,
    deleted_at: '2026-11-27T00:00:00Z',
  }
  const unavailableCard: Asset = {
    ...singleView,
    unavailable: true,
  }

  await withMockBrowserEnv(
    (input) => {
      throw new Error(`unexpected fetch: ${String(input)}`)
    },
    async () => {
      const findBadge = (nodes: readonly TestTreeNode[]) =>
        findElements(
          nodes,
          (el) =>
            typeof el.props.className === 'string' &&
            el.props.className.split(/\s+/).includes('cl-video-badge') &&
            el.props.className.split(/\s+/).includes('cl-character-badge'),
        )[0]

      // 1. Single-view character card -> 「角色卡」 + Contact SVG icon.
      const v1 = await mountComponent(
        createElement(TileFace, { asset: singleView }),
      )
      await flushRender()
      const badge1 = findBadge(v1.container.children)
      assert.ok(badge1, 'single-view card renders .cl-video-badge.cl-character-badge')
      assert.equal(nodeText(badge1.children), '角色卡')
      assert.equal(
        findElements(badge1.children, (el) => el.type === 'svg').length,
        1,
        'badge includes Contact SVG icon',
      )
      await v1.unmount()

      // 2. Active multi-view (3 views) character card -> 「角色卡 · 3图」.
      const v2 = await mountComponent(
        createElement(TileFace, { asset: multiView }),
      )
      await flushRender()
      const badge2 = findBadge(v2.container.children)
      assert.ok(badge2)
      assert.equal(nodeText(badge2.children), '角色卡 · 3图')
      await v2.unmount()

      // 3. Trashed multi-view character card -> compact 「角色卡」 (avoids overlapping .al-trash-left).
      const v3 = await mountComponent(
        createElement(TileFace, { asset: trashedMultiView }),
      )
      await flushRender()
      const badge3 = findBadge(v3.container.children)
      assert.ok(badge3)
      assert.equal(nodeText(badge3.children), '角色卡')
      await v3.unmount()

      // 4. Unavailable character card -> renders 「参考图当前不可用」 AND keeps 「角色卡」 badge.
      const v4 = await mountComponent(
        createElement(TileFace, { asset: unavailableCard }),
      )
      await flushRender()
      assert.match(v4.text(), /参考图当前不可用/)
      const badge4 = findBadge(v4.container.children)
      assert.ok(badge4)
      assert.equal(nodeText(badge4.children), '角色卡')
      await v4.unmount()
    },
  )

  // Verify cards.css resets stroke-based Contact SVG fill to none.
  const cardsCSS = readFileSync(
    resolve(import.meta.dirname, '../src/creative-canvas/editor/cards.css'),
    'utf8',
  )
  assert.match(cardsCSS, /\.cl-character-badge\s+svg\s*\{[^}]*fill:\s*none/)
})

test('mounted PhoneViews renders dark studio Picker (no native select) with view icons, indented groups, and callbacks', async () => {
  const groups = [
    { id: 'g-wed', name: '婚礼', parent_id: null, asset_count: 5, sort_order: 0 },
    { id: 'g-out', name: '外景', parent_id: 'g-wed', asset_count: 3, sort_order: 1 },
    { id: 'g-brand', name: '品牌', parent_id: null, asset_count: 2, sort_order: 2 },
  ]
  const baseQuery = {
    view: 'all' as const,
    group: null as string | null,
    tag: null,
    kind: null,
    rating: null,
    shape: null,
    color: null,
    q: '',
    sort: 'newest' as const,
    tags: [],
    tagMode: 'any' as const,
    ip: null,
    work: null,
  }
  const viewCalls: string[] = []
  const groupCalls: string[] = []

  await withMockBrowserEnv(
    (input) => {
      throw new Error(`unexpected fetch: ${String(input)}`)
    },
    async (portalBody) => {
      const view = await mountComponent(
        createElement(PhoneViews, {
          query: baseQuery,
          groups,
          onView: (v) => viewCalls.push(v),
          onGroup: (g) => groupCalls.push(g),
        }),
      )
      await flushRender()

      // Must render studio Picker combobox, NEVER a native <select>.
      assert.equal(
        findElements(view.container.children, (el) => el.type === 'select')
          .length,
        0,
        'PhoneViews must not render native <select>',
      )
      const trigger = findElements(
        view.container.children,
        (el) => el.props.role === 'combobox' && el.props['aria-label'] === '视图',
      )[0]
      assert.ok(trigger, 'Picker combobox trigger for 视图 exists')
      assert.match(nodeText(trigger.children), /全部/)

      // Open listbox and verify 5 fixed views + 分组 heading + indented nested group options.
      await act(async () => {
        ;(trigger.props.onClick as () => void)()
      })
      await flushRender()
      const listbox = findElements(
        portalBody.children,
        (el) => el.props.role === 'listbox' && el.props['aria-label'] === '视图',
      )[0]
      assert.ok(listbox, 'Picker listbox renders in portal')
      assert.match(nodeText(listbox.children), /分组/)

      const optionEls = findElements(
        listbox.children,
        (el) => el.props.role === 'option',
      )
      assert.deepEqual(
        optionEls.map((el) => nodeText(el.children)),
        ['全部', '未归类', '最爱', '最近添加', '回收站', '婚礼', '外景', '品牌'],
      )
      const subgroupOpt = optionEls.find((el) => nodeText(el.children) === '外景')
      assert.ok(subgroupOpt)
      assert.equal(
        (subgroupOpt.props.style as { paddingLeft?: number } | undefined)
          ?.paddingLeft,
        23,
        'nested subgroup indents via Picker depth styling (5 + 1 * 18)',
      )
      assert.equal(
        optionEls.every(
          (el) => findElements(el.children, (c) => c.type === 'svg').length >= 1,
        ),
        true,
        'every view & group option renders an icon',
      )

      // Click a view option -> invokes onView('recent') only.
      const recentOpt = optionEls.find((el) => nodeText(el.children) === '最近添加')!
      await act(async () => {
        ;(recentOpt.props.onClick as () => void)()
      })
      assert.deepEqual(viewCalls, ['recent'])
      assert.deepEqual(groupCalls, [])

      // Reopen and click nested group option -> invokes onGroup('g-out').
      await act(async () => {
        ;(trigger.props.onClick as () => void)()
      })
      await flushRender()
      const reopenedListbox = findElements(
        portalBody.children,
        (el) => el.props.role === 'listbox' && el.props['aria-label'] === '视图',
      )[0]!
      const outOpt = findElements(
        reopenedListbox.children,
        (el) => el.props.role === 'option' && nodeText(el.children) === '外景',
      )[0]!
      await act(async () => {
        ;(outOpt.props.onClick as () => void)()
      })
      assert.deepEqual(groupCalls, ['g-out'])

      // Rerender with query.group = 'g-out' -> trigger summarizes '外景'.
      await view.rerender(
        createElement(PhoneViews, {
          query: { ...baseQuery, group: 'g-out' },
          groups,
          onView: (v) => viewCalls.push(v),
          onGroup: (g) => groupCalls.push(g),
        }),
      )
      const updatedTrigger = findElements(
        view.container.children,
        (el) => el.props.role === 'combobox' && el.props['aria-label'] === '视图',
      )[0]!
      assert.match(nodeText(updatedTrigger.children), /外景/)

      await view.unmount()
    },
  )
})

test('图像预览摘要异常时仍可显示卡片，合法版本按整数精度比较', async () => {
  const card = (target: string, current?: string) => createElement(LayeredImageCard, {
    node: {
      status: { content_state: 'available' }, data: { document_id: 'doc' },
      document_summary: { image: { width: 800, height: 600, preview_failed: true,
        preview_target_revision: target, preview_revision: current } },
    } as unknown as CanvasNode,
  })
  const view = await mountComponent(card('not-a-version'))
  assert.match(view.text(), /800 × 600/)
  assert.equal(view.findButton('重试更新预览'), undefined)
  await view.rerender(card('8', 'bad'))
  assert.equal(view.findButton('重试更新预览'), undefined)
  await view.rerender(card('9007199254740993', '9007199254740992'))
  assert.ok(view.findButton('重试更新预览'))
  await view.unmount()
})
