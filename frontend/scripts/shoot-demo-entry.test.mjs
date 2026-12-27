import test from 'node:test'
import assert from 'node:assert/strict'
import { demoPage, demoRedirect, demoURL } from '../src/shootdemo/entry.ts'

test('each demo serves only its own page, including when another version already has a session', () => {
  const versions = [
    'v8',
    'v9',
    'v10',
    'v11',
    'v12',
    'v13',
    'v14',
    'v15',
    'v16',
    'v17',
    'v18',
    'v19',
    'v20',
    'v21',
    'v22',
    'v23',
    'v24',
    'v25',
    'v26',
  ]
  for (const server of versions) {
    assert.equal(demoRedirect(server, '/'), '/' + server + '.html')
    for (const [i, page] of versions.entries()) {
      const url = 'http://127.0.0.1:' + (8788 + i) + '/' + page + '.html'
      assert.equal(demoURL(page), url)
      const q = '?asset=pose_cosplay_breakthrough%401&source=a?b'
      assert.equal(demoRedirect(server, '/' + page + '.html' + q), server === page ? undefined : url + q)
      assert.equal(demoRedirect(server, '/' + page), server === page ? '/' + page + '.html' : url)
    }
  }
})

test('extensionless aliases and case variants keep the right mode and cannot choose a redirect host', () => {
  assert.equal(demoPage('/v12'), 'v12')
  assert.equal(demoPage('/V12.HTML'), 'v12')
  assert.equal(demoRedirect('v11', '/V12.HTML/'), 'http://127.0.0.1:8792/v12.html')
  for (const path of [
    '/api/v12/session',
    '/api/v11/attachment/abc',
    '/src/v12.html',
    '/v8-tide.png',
    '/@vite/client',
    '/v99.html',
    '//example.com/v12.html',
    '/v12.html.evil',
    '/index.html',
  ])
    assert.equal(demoRedirect('v11', path), undefined)
})
