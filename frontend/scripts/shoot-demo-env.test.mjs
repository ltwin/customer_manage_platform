import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Exercise the launcher itself. The gateway tests alone cannot detect a key
// lost between parsing the local file and spawning the demo binary.
test('V15 forwards both Astra credentials from the local configuration', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shoot-env-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const launcher = 'docs/prototypes/creative-workspace/v8/serve.mjs'
  mkdirSync(join(root, launcher, '..'), { recursive: true })
  mkdirSync(join(root, 'backend/bin'), { recursive: true })
  copyFileSync(new URL('../../' + launcher, import.meta.url), join(root, launcher))
  writeFileSync(join(root, '.env'), 'KRILL_AI_API_KEY=primary-stub\nAICODEWITH_API_KEY=backup-stub\n')
  writeFileSync(
    join(root, 'docker'),
    `#!/bin/sh
case "$1" in
  ps) echo 'eurika-shoot-v15-postgres' ;;
  inspect) echo '[{"State":{"Running":true},"Config":{"Labels":{"eurika.shootdemo":"v15"},"Env":["POSTGRES_PASSWORD=test"]}}]' ;;
  exec) exit 0 ;;
  port) echo '127.0.0.1:11111' ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o700 },
  )
  writeFileSync(
    join(root, 'backend/bin/shootdemo-v15'),
    `#!/bin/sh
test "$KRILL_AI_API_KEY" = primary-stub &&
test "$AICODEWITH_API_KEY" = backup-stub &&
test -z "$UNRELATED_SECRET"
`,
    { mode: 0o700 },
  )
  // No access to the real Docker CLI, provider keys or demo database.
  assert.doesNotThrow(() =>
    execFileSync(process.execPath, [launcher, '.env', 'v15'], {
      cwd: root,
      env: { PATH: root, HOME: root, UNRELATED_SECRET: 'must-not-pass' },
    }),
  )
})
