// The Go verifier and the browser worker share these byte-for-byte fixtures.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { crc32, inflateSync } from 'node:zlib'

const vectors = JSON.parse(readFileSync(new URL(
  '../../backend/internal/creativeimagedoc/testdata/lti1_vectors.json', import.meta.url,
), 'utf8'))

for (const vector of vectors) {
  test(`LTI1 round trip for ${vector.format}`, () => {
    const wire = Buffer.from(vector.wire_hex, 'hex')
    assert.equal(wire.toString('ascii', 0, 4), 'LTI1')
    assert.deepEqual([...wire.subarray(4, 8)], [1, vector.format === 'rgba8' ? 1 : 2, 1, 0])
    assert.equal(wire.readUInt16LE(8), vector.width)
    assert.equal(wire.readUInt16LE(10), vector.height)
    assert.equal(wire.readUInt32LE(16), wire.length - 24)
    assert.equal(wire.readUInt32LE(20), crc32(wire.subarray(0, 20)))
    const pixels = inflateSync(wire.subarray(24))
    assert.equal(wire.readUInt32LE(12), pixels.length)
    assert.equal(pixels.toString('hex'), vector.raw_hex)
    assert.equal(createHash('sha256').update(pixels).digest('hex'), vector.sha256)
  })
}
