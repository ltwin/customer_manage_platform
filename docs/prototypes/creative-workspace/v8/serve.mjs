// Run from the v8 worktree. The container belongs exclusively to this local demo.
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
const root = fileURLToPath(new URL('../../../../', import.meta.url))
process.chdir(root)
const run = (program, args, opts = {}) => execFileSync(program, args, { encoding: 'utf8', ...opts })
const version = ['v9','v10','v11','v12','v13','v14','v15','v16','v17','v18','v19','v20','v21','v22','v23','v24','v25','v26','v27','v28','v29','v30','v31','v32','v33','v34','v35','v36','v37','v38','v39','v40','v41','v42'].includes(process.argv[3]) ? process.argv[3] : 'v8'
const name = 'eurika-shoot-' + version + '-postgres', db = 'eurika_' + version
if(['v19','v20','v21','v22','v23','v24','v25','v26','v27','v28','v29','v30','v31','v32','v33','v34','v35','v36','v37','v38','v39','v40','v41','v42'].includes(version)) run('node',['docs/prototypes/creative-workspace/'+version+'/pack.mjs'])
if(version==='v9') run('node',['frontend/scripts/expo-presets.mjs','var/v9/expo.json'])
const docker = (...args) => run('docker', args).trim()
if (!docker('ps', '-a', '--filter', 'name=^/' + name + '$', '--format', '{{.Names}}')) {
  const password = randomBytes(24).toString('hex')
  run(
    'docker',
    [
      'run',
      '-d',
      ...(['v40','v41','v42'].includes(version) ? ['--memory', '384m', '--cpus', '1'] : []),
      '--name',
      name,
      '--label',
      'eurika.shootdemo='+version,
      '-e',
      'POSTGRES_PASSWORD',
      '-e',
      'POSTGRES_DB=' + db,
      '-p',
      '127.0.0.1::5432',
      'postgres:17-alpine',
    ],
    { env: { ...process.env, POSTGRES_PASSWORD: password } },
  )
}
const info = JSON.parse(docker('inspect', name))[0]
if (info.Config.Labels?.['eurika.shootdemo'] !== version) throw Error('Unexpected DB container')
if (!info.State.Running) docker('start', name)
for (let i = 0; i < 60; i++) {
  try {
    docker('exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres', '-d', db)
    break
  } catch {
    await new Promise((r) => setTimeout(r, 400))
  }
}
const secret = info.Config.Env.find((s) => s.startsWith('POSTGRES_PASSWORD=')).split('=')[1]
const port = docker('port', name, '5432/tcp').split(':').at(-1)
const path = process.argv[2] || '.env'
const config = existsSync(path) ? parseEnv(readFileSync(path, 'utf8')) : {}
const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  DATABASE_URL: `postgres://postgres:${secret}@127.0.0.1:${port}/${db}?sslmode=disable`,
  EXPO_DEMO: version,
  ...(version === 'v42' ? { CREATIVE_SCENE_SHOTS_READONLY: process.env.CREATIVE_SCENE_SHOTS_READONLY || '0' } : {}),
  ...(['v40','v41','v42'].includes(version) ? { GOMAXPROCS: '2', GOMEMLIMIT: '480MiB' } : {}),
  PUBLIC_BASE_URL: 'http://127.0.0.1:'+({v8:8788,v9:8789,v10:8790,v11:8791,v12:8792,v13:8793,v14:8794,v15:8795,v16:8796,v17:8797,v18:8798,v19:8799,v20:8800,v21:8801,v22:8802,v23:8803,v24:8804,v25:8805,v26:8806,v27:8807,v28:8808,v29:8809,v30:8810,v31:8811,v32:8812,v33:8813,v34:8814,v35:8815,v36:8816,v37:8817,v38:8818,v39:8819,v40:8820,v41:8821,v42:8822}[version]),
  AVATAR_STORAGE_DRIVER: 'local',
  AVATAR_LOCAL_ROOT: resolve('var/'+version+'/avatars'),
  AVATAR_LOCAL_REQUIRE_MOUNT: 'false',
  AUTH_TOKEN_ISSUER: 'eurika-shoot-demo',
  AUTH_TOKEN_SECRET: randomBytes(32).toString('hex'),
  V8_PASSWORD: 'V8-' + secret.slice(0, 26),
  V8_TICKET_KEY: randomBytes(16).toString('hex'),
  CREATIVE_SKILL_PACKAGES_DIR: resolve('deploy/creative-skills'),
}
// Only V8 and V9 still use the original trial allowances.
if (version === 'v8' || version === 'v9') {
  env.CREATIVE_LLM_MONTHLY_LIMIT_MICROS = version === 'v8' ? '1000000' : '500000'
  env.CREATIVE_LLM_MONTHLY_TOKEN_LIMIT = '5000000'
}
for (const k of [
  ...(['v30','v31','v32','v33','v34','v35','v36','v37','v38','v39','v40','v41','v42'].includes(version)?['APIFY_API_KEY','PINTEREST_PROVIDER']:[]),
  ...(['v29','v30','v31','v32','v33','v34','v35','v36','v37','v38','v39','v40','v41','v42'].includes(version)?['SERPAPI_API_KEY']:[]),
  ...(['v27','v28','v29','v30','v31','v32','v33','v34','v35','v36','v37','v38','v39','v40','v41','v42'].includes(version)?['SOCIAL_DATAX_API_KEY']:[]),
  ...(['v26','v27','v28','v29','v30','v31','v32','v33','v34','v35','v36','v37','v38','v39','v40','v41','v42'].includes(version)?['BEATAI_API_KEY']:[]),
  ...(['v10','v11','v12','v13','v14','v15','v16','v17','v18','v19','v20','v21','v22','v23','v24','v25','v26','v27','v28','v29','v30','v31','v32','v33','v34','v35','v36','v37','v38','v39','v40','v41','v42'].includes(version) ? ['AICODEWITH_API_KEY', 'CREATIVE_GENERATION_PROTECTION_KEY'] : []),
  // Let the chat catalog resolve Astra in its normal priority order.
  ...(['v15','v16','v17','v18','v19','v20','v21','v22','v23','v24','v25','v26','v27','v28','v29','v30','v31','v32','v33','v34','v35','v36','v37','v38','v39','v40','v41','v42'].includes(version) ? ['KRILL_AI_API_KEY'] : []),
  ...(['v14','v15','v16','v17','v18','v19','v20','v21','v22','v23','v24','v25','v26','v27','v28','v29','v30','v31','v32','v33','v34','v35','v36','v37','v38','v39','v40','v41','v42'].includes(version) ? ['FIRECRAWL_API_KEY', 'FIRECRAWL_BASE_URL', 'CREATIVE_WEB_IMAGE_ALLOW_FAKE_IP'] : []),
  ...(['v16','v17','v18','v19','v20','v21','v22','v23','v24','v25','v26','v27','v28','v29','v30','v31','v32','v33','v34','v35','v36','v37','v38','v39','v40','v41','v42'].includes(version) ? ['RUNNINGHUB_API_KEY','CREATIVE_FFPROBE'] : []),
  'DEEPSEEK_API_KEY',
  'OSS_ACCESS_KEY_ID',
  'OSS_ACCESS_KEY_SECRET',
  'OSS_BUCKET',
  'OSS_REGION',
  'OSS_ENDPOINT',
  'OSS_USE_CNAME',
]) {
  if (config[k] || process.env[k]) env[k] = config[k] || process.env[k]
}
if (env.OSS_BUCKET) env.V8_USE_BUILTINS = '1'
run('backend/bin/shootdemo'+(version==='v8'?'':'-'+version), [], { env, stdio: 'inherit' })
