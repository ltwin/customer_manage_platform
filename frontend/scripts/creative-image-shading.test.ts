import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

// Independent AST static guard for the 2D native WebGPU WGSL image engine
// (patterns: 图像编辑器分块着色). Keeps creative-scene-shading.test.ts untouched.

const src = fileURLToPath(new URL('../src/', import.meta.url))

const inImage = /^creative-image\//
const inEngine = /^creative-image\/engine\//
const inEngineOrWorkers = /^creative-image\/(engine|workers)\//
const webgl2PreviewModule = 'creative-image/engine/webgl2Preview.ts'

const webglIdentifiers = new Set([
  'WebGLRenderer',
  'WebGLRenderTarget',
  'WebGLRenderingContext',
  'WebGL2RenderingContext',
])
const webglContexts = new Set(['webgl', 'webgl2', 'experimental-webgl'])
const canvas2dIdentifiers = new Set([
  'CanvasRenderingContext2D',
  'OffscreenCanvasRenderingContext2D',
])

function isThreeImport(specifier: string): boolean {
  return (
    specifier === 'three' ||
    specifier.startsWith('three/') ||
    specifier === '@react-three/fiber' ||
    specifier === '@react-three/drei' ||
    specifier.startsWith('@react-three/')
  )
}

function isReactImport(specifier: string): boolean {
  return (
    specifier === 'react' ||
    specifier.startsWith('react/') ||
    specifier === 'react-dom' ||
    specifier.startsWith('react-dom/')
  )
}

function isWgslSpecifier(specifier: string): boolean {
  const clean = specifier.split(/[?#]/, 1)[0] ?? specifier
  return clean.endsWith('.wgsl')
}

function isStringNode(node: ts.Node): node is ts.StringLiteral | ts.NoSubstitutionTemplateLiteral {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
}

export type ImageGuardHit = { line: number; rule: string; text: string }

export function checkImageGuard(fileName: string, source: string): ImageGuardHit[] {
  const file = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith('x') ? ts.ScriptKind.TSX : undefined,
  )
  const hits: ImageGuardHit[] = []
  const hit = (node: ts.Node, rule: string, text: string) =>
    hits.push({
      line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
      rule,
      text,
    })

  const checkSpecifier = (node: ts.Node, specifier: string) => {
    if (isWgslSpecifier(specifier) && !inEngine.test(fileName)) {
      hit(node, 'WGSL outside creative-image/engine', specifier)
    }
    if (inImage.test(fileName) && isThreeImport(specifier)) {
      hit(node, 'three import in creative-image', specifier)
    }
    if (inEngineOrWorkers.test(fileName) && isReactImport(specifier)) {
      hit(node, 'react import in engine/workers', specifier)
    }
  }

  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node)) {
      if (node.text === 'createShaderModule' && !inEngine.test(fileName)) {
        hit(node, 'createShaderModule outside creative-image/engine', node.text)
      }
      if (
        inImage.test(fileName) &&
        fileName !== webgl2PreviewModule &&
        webglIdentifiers.has(node.text)
      ) {
        hit(node, 'WebGL identifier in creative-image', node.text)
      }
      if (inEngineOrWorkers.test(fileName) && canvas2dIdentifiers.has(node.text)) {
        hit(node, 'Canvas2D identifier in engine/workers', node.text)
      }
    }

    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      checkSpecifier(node, node.moduleSpecifier.text)
    }

    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      isStringNode(node.arguments[0])
    ) {
      checkSpecifier(node, node.arguments[0].text)
    }

    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'URL' &&
      node.arguments?.[0] &&
      isStringNode(node.arguments[0]) &&
      isWgslSpecifier(node.arguments[0].text) &&
      !inEngine.test(fileName)
    ) {
      hit(node, 'WGSL outside creative-image/engine', node.arguments[0].text)
    }

    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'getContext' &&
      node.arguments[0] &&
      isStringNode(node.arguments[0])
    ) {
      const ctx = node.arguments[0].text
      if (
        inImage.test(fileName) &&
        fileName !== webgl2PreviewModule &&
        webglContexts.has(ctx)
      ) {
        hit(node, 'WebGL context in creative-image', ctx)
      }
      if (inEngineOrWorkers.test(fileName) && ctx === '2d') {
        hit(node, 'Canvas2D context in engine/workers', ctx)
      }
    }

    if (inEngineOrWorkers.test(fileName)) {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) &&
        node.expression.expression.text === 'Date' &&
        node.expression.name.text === 'now'
      ) {
        hit(node, 'wall clock in engine/workers', 'Date.now()')
      }
      if (
        ts.isNewExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'Date' &&
        (node.arguments ?? []).length === 0
      ) {
        hit(node, 'wall clock in engine/workers', 'new Date()')
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(file)
  return hits
}

function collectSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) return collectSources(full)
    return /\.(ts|tsx|js|mjs)$/.test(entry.name) && !entry.name.endsWith('.d.ts')
      ? [full]
      : []
  })
}

function collectWgsl(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) return collectWgsl(full)
    return entry.name.endsWith('.wgsl') ? [full] : []
  })
}

test('creative-image obeys native WGSL, zero-three, WebGL2 preview allowlist, and engine/worker boundaries', () => {
  const found: string[] = []
  for (const path of collectSources(src)) {
    const name = relative(src, path).split('\\').join('/')
    for (const h of checkImageGuard(name, readFileSync(path, 'utf8'))) {
      found.push(`${name}:${h.line} ${h.rule}: ${h.text}`)
    }
  }
  for (const path of collectWgsl(src)) {
    const name = relative(src, path).split('\\').join('/')
    if (!inEngine.test(name)) {
      found.push(`${name}:1 WGSL file outside creative-image/engine`)
    }
  }
  assert.deepEqual(found, [])
})

test('2D image guard catches every breach category and ignores comments or allowed scopes', () => {
  const rules = (source: string, name: string) =>
    checkImageGuard(name, source).map((h) => h.rule)

  assert.deepEqual(
    rules(`device.createShaderModule({ code: '' })`, 'creative-image/ui/Bad.tsx'),
    ['createShaderModule outside creative-image/engine'],
  )
  assert.deepEqual(
    rules(`import wgsl from './shaders/composite.wgsl?raw'`, 'creative-image/state/bad.ts'),
    ['WGSL outside creative-image/engine'],
  )
  assert.deepEqual(
    rules(`const u = new URL('./composite.wgsl', import.meta.url)`, 'creative-canvas/bad.ts'),
    ['WGSL outside creative-image/engine'],
  )
  assert.deepEqual(
    rules(`import * as THREE from 'three'\nconst r = await import('@react-three/fiber')`, 'creative-image/ui/Bad.tsx'),
    ['three import in creative-image', 'three import in creative-image'],
  )
  assert.deepEqual(
    rules(`const gl = canvas.getContext('webgl2')\ntype G = WebGL2RenderingContext`, 'creative-image/engine/compositor.ts'),
    ['WebGL context in creative-image', 'WebGL identifier in creative-image'],
  )
  assert.deepEqual(
    rules(`import { useState } from 'react'\nconst ctx = c.getContext('2d')\nconst t = Date.now()\nconst d = new Date()`, 'creative-image/engine/bad.ts'),
    [
      'react import in engine/workers',
      'Canvas2D context in engine/workers',
      'wall clock in engine/workers',
      'wall clock in engine/workers',
    ],
  )
  assert.deepEqual(
    rules(`const r = await import('react-dom')\nlet x: OffscreenCanvasRenderingContext2D\nconst t = Date.now()`, 'creative-image/workers/tileWorker.ts'),
    [
      'react import in engine/workers',
      'Canvas2D identifier in engine/workers',
      'wall clock in engine/workers',
    ],
  )

  // Allowed scopes and comments must pass cleanly.
  assert.deepEqual(
    rules(`import wgsl from './shaders/composite.wgsl?raw'\ndevice.createShaderModule({ code: wgsl })`, 'creative-image/engine/compositor.ts'),
    [],
  )
  assert.deepEqual(
    rules(`const gl: WebGL2RenderingContext | null = canvas.getContext('webgl2')`, 'creative-image/engine/webgl2Preview.ts'),
    [],
  )
  assert.deepEqual(
    rules(`// createShaderModule, three, webgl2, Date.now(), getContext('2d') in comments\nconst t = performance.now()`, 'creative-image/engine/profile.ts'),
    [],
  )
  assert.deepEqual(
    rules(`import { useState } from 'react'\nconst t = Date.now()`, 'creative-image/ui/Toolbar.tsx'),
    [],
  )
})
