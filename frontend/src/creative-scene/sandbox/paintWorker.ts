import { parse, type AnyNode, type Pattern } from 'acorn'
import { paintPath } from './paintPath.ts'
import { seeded } from './compile.ts'
import { isRecord } from './protocol.ts'
import { PaintFailure, validatePaintWork, validatePaintOutput, type PaintInput, type PaintVersion } from './paintProtocol.ts'

// Keep the native module parser and CSP. Limit the ambient names visible to
// painting programs to deterministic ECMAScript built-ins. Inspect parsed
// identifiers (including escapes and shorthand), not substrings of the code.
const standard = new Set((
  'undefined NaN Infinity isFinite isNaN parseInt parseFloat Math Number BigInt Boolean String ' +
  'Object Array ArrayBuffer DataView Map Set WeakMap WeakSet Symbol RegExp JSON Reflect Error TypeError RangeError ' +
  'Uint8Array Uint8ClampedArray Uint16Array Uint32Array Int8Array Int16Array Int32Array Float32Array Float64Array'
).split(' '))

type Scope = { parent?: Scope; names: Set<string> }
const childScope = (parent?: Scope): Scope => ({ parent, names: new Set() })

function bind(scope: Scope, pattern: Pattern | null | undefined) {
  if (!pattern) return
  switch (pattern.type) {
    case 'Identifier': scope.names.add(pattern.name); break
    case 'AssignmentPattern': bind(scope, pattern.left); break
    case 'RestElement': bind(scope, pattern.argument); break
    case 'ArrayPattern': for (const item of pattern.elements) bind(scope, item); break
    case 'ObjectPattern':
      for (const item of pattern.properties) bind(scope, item.type === 'RestElement' ? item.argument : item.value)
  }
}

function bound(scope: Scope | undefined, name: string) {
  for (let at = scope; at; at = at.parent) if (at.names.has(name)) return true
  return false
}

function checkProgram(code: string) {
  const ambient = new Set<string>()
  for (let obj: object | null = globalThis; obj; obj = Object.getPrototypeOf(obj)) {
    for (const key of Object.getOwnPropertyNames(obj)) if (!standard.has(key)) ambient.add(key)
  }
  const banned = new Set(['ImportDeclaration', 'ImportExpression', 'MetaProperty', 'ExportAllDeclaration',
    'AwaitExpression', 'ThisExpression', 'WithStatement'])
  // Resolve after collecting declarations, including references in closures
  // before a declaration. Never leak body bindings into parameter defaults.
  const references: { scope: Scope; name: string; start: number }[] = []
  const restricted = (start: number) => {
    const lines = code.slice(0, start).split(/\r\n?|\n|\u2028|\u2029/)
    return new PaintFailure('restricted', 'code:' + lines.length + ':' + (lines.at(-1)!.length + 1))
  }
  function visit(value: unknown, scope: Scope, vars: Scope): void {
    if (Array.isArray(value)) {
      for (const item of value) visit(item, scope, vars)
      return
    }
    if (!isRecord(value) || typeof value.type !== 'string') return
    const node = value as unknown as AnyNode
    if (banned.has(node.type) || (node.type === 'ExportNamedDeclaration' && node.source))
      throw restricted(node.start)
    switch (node.type) {
      case 'Identifier':
        if (ambient.has(node.name)) references.push({ scope, name: node.name, start: node.start })
        return
      case 'FunctionDeclaration': case 'FunctionExpression': case 'ArrowFunctionExpression': {
        if (node.type === 'FunctionDeclaration') bind(scope, node.id)
        const params = childScope(scope)
        if (node.type === 'FunctionExpression') bind(params, node.id)
        for (const param of node.params) bind(params, param)
        visit(node.params, params, params)
        const body = childScope(params)
        visit(node.body, body, body)
        return
      }
      case 'VariableDeclaration':
        for (const item of node.declarations) bind(node.kind === 'var' ? vars : scope, item.id)
        break
      case 'CatchClause':
        scope = childScope(scope)
        bind(scope, node.param)
        break
      case 'ClassDeclaration': bind(scope, node.id); break
      case 'ClassExpression':
        scope = childScope(scope)
        bind(scope, node.id)
        break
      case 'StaticBlock':
        scope = vars = childScope(scope)
        break
      case 'SwitchStatement':
        visit(node.discriminant, scope, vars)
        visit(node.cases, childScope(scope), vars)
        return
      case 'BlockStatement': case 'ForStatement': case 'ForInStatement': case 'ForOfStatement':
        scope = childScope(scope)
    }
    for (const [key, child] of Object.entries(value)) {
      // Noncomputed keys are data. Shorthand values and computed keys
      // are expressions, so their free ambient references still fail.
      if (!value.computed && ((key === 'property' && node.type === 'MemberExpression') ||
          (key === 'key' && ['Property', 'MethodDefinition', 'PropertyDefinition'].includes(node.type)))) continue
      visit(child, scope, vars)
    }
  }
  const module = childScope()
  visit(parse(code, { ecmaVersion: 'latest', sourceType: 'module' }), module, module)
  const external = references.find(ref => !bound(ref.scope, ref.name))
  if (external) throw restricted(external.start)
}

const scope = globalThis as unknown as {
  onmessage: ((e: MessageEvent<unknown>) => void) | null
  postMessage(data: unknown): void
}
const post = scope.postMessage.bind(scope)
const clone = structuredClone

async function compile(input: PaintInput, version: PaintVersion) {
  try { checkProgram(input.code) } catch (err) {
    if (!input.brush_features) return post('syntax')
    if (err instanceof PaintFailure) return post(err.diagnostic())
    if (err instanceof SyntaxError && 'loc' in err && isRecord(err.loc)) {
      const { line, column } = err.loc
      if (typeof line === 'number' && typeof column === 'number')
        return post({ error:'parse', field:'code:' + line + ':' + (column + 1) })
    }
    return post('syntax')
  }
  const url = URL.createObjectURL(new Blob([input.code], { type: 'text/javascript' }))
  const { width, height, params, seed } = input
  try {
    Object.defineProperty(Math, 'random', { value: undefined, writable: false, configurable: false })
    Object.freeze(Math)
    const anchors = Object.create(null)
    for (const { name, x, y } of input.layout?.anchors ?? []) anchors[name] = Object.freeze({ x, y })
    const args = Object.freeze({ width, height, params: Object.freeze(params), random: seeded(seed),
      ...(input.brush_features && { path: paintPath(input.layout,input.brush_features[2] === 'contour-v1') }),
      ...(input.layout && { anchors: Object.freeze(anchors), referenceRect: Object.freeze(input.layout.reference_rect) }),
    })
    const { default: draw } = await import(/* @vite-ignore */ url)
    if (typeof draw !== 'function') return post(input.brush_features ? { error: 'module' } : 'invalid')
    // Never await a thenable or JSON-encode an arbitrary return value. The
    // bridge repeats validation on a fresh clone in its own clean realm.
    const output: unknown = clone(draw(args))
    // Default only absent presentation fields on new layers. Explicit null,
    // bad blend names, unknown keys and incomplete strokes are still errors.
    if (input.brush_features?.[2] && isRecord(output) && Array.isArray(output.layers) && output.layers.length<=16) {
      for (const layer of output.layers) if (isRecord(layer)) {
        if (!Object.hasOwn(layer,'opacity')) layer.opacity=1
        if (!Object.hasOwn(layer,'blend')) layer.blend='normal'
      }
    }
    validatePaintOutput(output, input, version)
    post(output)
  } catch (error) {
    if (error instanceof PaintFailure) post(error.diagnostic())
    else if (input.brush_features && error instanceof ReferenceError) post({ error: 'reference' })
    else if (input.brush_features && error instanceof TypeError) post({ error: 'type' })
    else if (input.brush_features && error instanceof RangeError) post({ error: 'range' })
    else post('runtime')
  } finally {
    URL.revokeObjectURL(url)
  }
}

scope.onmessage = ({ data }) => {
  scope.onmessage = null
  validatePaintWork(data)
  void compile(data.input, data.version)
}
