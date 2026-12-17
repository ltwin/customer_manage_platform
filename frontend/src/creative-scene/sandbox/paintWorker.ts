import { parse } from 'acorn'
import { seeded } from './compile.ts'
import { isRecord } from './protocol.ts'
import { PaintFailure, validatePaintInput, validatePaintOutput, type PaintInput } from './paintProtocol.ts'

// Keep the native module parser and CSP. Limit the ambient names visible to
// painting programs to deterministic ECMAScript built-ins. Inspect parsed
// identifiers (including escapes and shorthand), not substrings of the code.
const standard = new Set((
  'undefined NaN Infinity isFinite isNaN parseInt parseFloat Math Number BigInt Boolean String ' +
  'Object Array ArrayBuffer DataView Map Set WeakMap WeakSet Symbol RegExp JSON Reflect Error TypeError RangeError ' +
  'Uint8Array Uint8ClampedArray Uint16Array Uint32Array Int8Array Int16Array Int32Array Float32Array Float64Array'
).split(' '))

function checkProgram(code: string) {
  const ambient = new Set<string>()
  for (let obj: object | null = globalThis; obj; obj = Object.getPrototypeOf(obj)) {
    for (const key of Object.getOwnPropertyNames(obj)) if (!standard.has(key)) ambient.add(key)
  }
  const banned = new Set(['ImportDeclaration', 'ImportExpression', 'MetaProperty', 'ExportAllDeclaration',
    'AwaitExpression', 'ThisExpression', 'WithStatement'])
  function visit(node: unknown) {
    if (Array.isArray(node)) return node.forEach(visit)
    if (!isRecord(node) || typeof node.type !== 'string') return
    if (banned.has(node.type) || (node.type === 'ExportNamedDeclaration' && node.source) ||
        (node.type === 'Identifier' && ambient.has(String(node.name)))) throw new PaintFailure('syntax')
    for (const [key, child] of Object.entries(node)) {
      if (!node.computed && ((key === 'property' && node.type === 'MemberExpression') ||
          (key === 'key' && node.type === 'Property'))) continue
      visit(child)
    }
  }
  visit(parse(code, { ecmaVersion: 'latest', sourceType: 'module' }))
}

const scope = globalThis as unknown as {
  onmessage: ((e: MessageEvent<unknown>) => void) | null
  postMessage(data: unknown): void
}
const post = scope.postMessage.bind(scope)
const clone = structuredClone

async function compile(input: PaintInput) {
  try { checkProgram(input.code) } catch { return post('syntax') }
  const url = URL.createObjectURL(new Blob([input.code], { type: 'text/javascript' }))
  const { width, height, params, seed } = input
  try {
    Object.defineProperty(Math, 'random', { value: undefined, writable: false, configurable: false })
    Object.freeze(Math)
    const args = Object.freeze({ width, height, params: Object.freeze(params), random: seeded(seed) })
    const { default: draw } = await import(/* @vite-ignore */ url)
    if (typeof draw !== 'function') return post('invalid')
    // Never await a thenable or JSON-encode an arbitrary return value. The
    // bridge repeats validation on a fresh clone in its own clean realm.
    const output: unknown = clone(draw(args))
    validatePaintOutput(output, input)
    post(output)
  } catch (error) {
    post(error instanceof PaintFailure ? error.diagnostic() : 'runtime')
  } finally {
    URL.revokeObjectURL(url)
  }
}

scope.onmessage = ({ data }) => {
  scope.onmessage = null
  validatePaintInput(data)
  void compile(data)
}
