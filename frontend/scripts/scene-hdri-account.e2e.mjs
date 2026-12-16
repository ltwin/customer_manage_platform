// Real scene editor + API + worker, using disposable local documents only.
// L1_QA_DOCS=firstID,secondID L1_QA_EMAIL=... L1_QA_PASSWORD=... node scripts/scene-hdri-account.e2e.mjs
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer } from 'vite'
import { chromium } from 'playwright'
import materials from '../src/creative-scene/materials.gen.json' with { type: 'json' }
import catalog from '../src/creative-scene/hdris.gen.json' with { type: 'json' }

const [doc, other] = (process.env.L1_QA_DOCS ?? '').split(',')
const { L1_QA_EMAIL: email, L1_QA_PASSWORD: password, L1_QA_FP: fingerprint } = process.env
assert.ok(doc && other && doc !== other && email && password, 'Supply temporary local credentials and two fresh scene IDs')
const outdoor = catalog.hdris.find((entry) => entry.category === 'outdoor')
const bytes = readFileSync(new URL('../../backend/var/scene-hdris/scene-hdris/' + outdoor.file.name + '/content', import.meta.url))
const server = await createServer({
  logLevel: 'error',
  server: { host: '127.0.0.1', port: 15179, strictPort: true, hmr: false, proxy: { '/api': 'http://127.0.0.1:18091' } },
  plugins: [
    {
      name: 'account-scene',
      configureServer(vite) {
        vite.middlewares.use('/__account__', async (_, res) => {
          res.setHeader('Content-Type', 'text/html')
          res.end(
            await vite.transformIndexHtml(
              '/__account__',
              `
          <div id="editor" class="cc-workspace" style="width:100vw;height:100vh"></div>
          <script type="module">
          import React from 'react'
          import {createRoot} from 'react-dom/client'
          import '/src/index.css'
          import '/src/creative-canvas/editor/workspace.css'
          import SceneEditor from '/src/creative-scene/SceneEditor.tsx'
          import {login} from '/src/api/client.ts'
          import {establishSession,authorizedFetch} from '/src/auth/session.ts'
          import {currentAccount} from '/src/creative-canvas/editor/api.ts'
          import {readScene,commandScene} from '/src/creative-scene/api.ts'
          import {invalidateReads} from '/src/creative-canvas/editor/readCache.ts'
          localStorage.setItem('creative-scene:first-run-seen','1')
          const root=createRoot(document.getElementById('editor'))
          window.verifyFile=async (key)=>{
            const response=await authorizedFetch('/api/v1/creative/'+key)
            if(!response.ok)throw Error(key+' HTTP '+response.status)
            const bytes=await response.arrayBuffer()
            const hash=await crypto.subtle.digest('SHA-256',bytes)
            return [bytes.byteLength,Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('')]
          }
          window.openDoc=documentID=>root.render(React.createElement(SceneEditor,{key:documentID,documentID,onClose:()=>{}}))
          window.readDoc=id=>{invalidateReads();return readScene(id)}
          window.begin=async ([email, password,id])=>{
            await establishSession(()=>login(email,password))
            const {unit_revs,revision}=await readScene(id)
            if(revision!=='1')throw Error('Use a fresh document')
            const objects=[]
            function add(position,props){
              const order=objects.length+1
              objects.push({id:'sobj_'+String(order).padStart(21,'0'),order,name:'L1 '+order,parent_id:null,visible:true,locked:false,
                transform:{position,scale:[1,1,1],rotation:[0,0,0,1]},...props})
            }
            add([0,1,4],{kind:'camera',camera:{focal_mm:35,sensor_mm:[36,24],aspect:'3:2',near:0.1,far:1000,label:''}})
            for(let i=-1;i<=1;i++)add([i*2,3,1],{kind:'light',light:{type:'point',color:'#ffffff',intensity:2,cast_shadow:true}})
            for(const [i,preset] of ['brushed_aluminium@1','powder_coated_steel@1'].entries()){
              add([i*1.4-.7,.5,0],{kind:'primitive',primitive:{builtin:'box@1'},material_slots:{main:{preset,params:{}}}})
            }
            await commandScene(currentAccount(),id,crypto.randomUUID(),new Date().toISOString(),{
              expected:{objects:unit_revs.objects,render:unit_revs.render},
              operations:[{op:'add_objects',objects},{op:'set_render',render:{mode:'lit',exposure_ev:1.25}}]})
            window.openDoc(id)
          }
          </script>`,
            ),
          )
        })
      },
    },
  ],
})
const browser = await chromium.launch({
  args: ['--use-angle=metal', '--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-gpu'],
})
try {
  await server.listen()
  const page = await browser.newPage({ viewport: { width: 1500, height: 980 } })
  page.setDefaultTimeout(25000)
  const errors = []
  page.on('pageerror', (e) => {
    errors.push(e.message)
    console.error(e.message)
  })
  page.on('response', async (r) => {
    if (r.status() >= 400 && r.url().includes('/api/'))
      console.error(r.status(), new URL(r.url()).pathname, (await r.text().catch(() => '')).slice(0, 300))
  })
  const read = () => page.evaluate((id) => window.readDoc(id), doc)
  const snapshot = async () => {
    const { revision, scene } = await read()
    const fp = fingerprint ? execFileSync(fingerprint, [doc], { encoding: 'utf8' }).trim() : null
    if (fp) assert.equal(fp.split(' ').length, 4)
    return { revision, scene, fp }
  }
  const saved = async (predicate) => {
    for (let i = 0; i < 80; i++) {
      const current = await read()
      if (predicate(current)) return current
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    throw Error('Save timeout: ' + (await page.locator('body').innerText()).slice(-900))
  }
  const enter = page.getByText('检查灯光', { exact: true })
  const tab = () => page.getByRole('tab', { name: '世界环境', exact: true }).click()
  const choose = async (name, value) => {
    await page.getByRole('combobox', { name, exact: true }).click()
    await page.locator('.cc-scene-select-popup [role=option][data-value="' + value + '"]').click()
  }
  await page.goto('http://127.0.0.1:15179/__account__')
  await page.waitForFunction(() => !!window.begin)
  await page.evaluate((args) => window.begin(args), [email, password, doc])
  await tab()
  await choose('天空类型', 'hdri')
  await saved((d) => d.scene.environment.sky.hdri === 'studio_softbox@1')
  await choose('HDRI 全景', 'builtin:' + outdoor.id)
  await saved((d) => d.scene.environment.sky.hdri === outdoor.id)
  await page.getByLabel('显示背景').click()
  await saved((d) => d.scene.environment.sky.background_visible === false)
  await page.getByLabel('上传时指定线性 sRGB').check()
  await page.locator('input[accept=".hdr,.exr"]').setInputFiles({ name: 'outdoor.hdr', mimeType: 'image/vnd.radiance', buffer: bytes })
  const account = await saved((d) => !!d.scene.environment.sky.content_revision_id)
  assert.equal(account.hdris[account.scene.environment.sky.content_revision_id].space_source, 'declared')
  await page.getByText(/上传时指定，优先于文件标记/).waitFor()
  if (process.env.L1_QA_EXR) {
    await page.getByLabel('上传时指定线性 sRGB').uncheck()
    await page.locator('input[accept=".hdr,.exr"]').setInputFiles(process.env.L1_QA_EXR)
    const exr = await saved((d) => d.hdris[d.scene.environment.sky.content_revision_id]?.format === 'exr')
    const facts = exr.hdris[exr.scene.environment.sky.content_revision_id]
    assert.deepEqual([facts.width, facts.height, facts.input_space, facts.space_source], [4096, 2048, 'linear_srgb', 'metadata'])
    console.log('verified EXR metadata', facts.width, facts.height)
  }
  const spaceHint = process.env.L1_QA_EXR ? /线性 sRGB · 文件标记/ : /上传时指定，优先于文件标记/
  await page.getByText(spaceHint).waitFor()
  const baseline = await snapshot()
  console.log('uploaded', baseline.revision, baseline.fp)
  for (const action of ['exit', 'cancel', 'switch']) {
    await enter.click()
    await page.getByRole('slider', { name: '检查光旋转（°）' }).fill('93')
    await page.waitForFunction(() => document.querySelector('input[aria-label="检查光旋转（°）"][type=range]')?.value === '93')
    if (action === 'exit') await page.getByText('退出检查灯光（Esc）', { exact: true }).click()
    if (action === 'cancel') await page.keyboard.press('Escape')
    if (action === 'switch') {
      await page.evaluate((id) => window.openDoc(id), other)
      await tab()
      await enter.waitFor()
      await page.evaluate((id) => window.openDoc(id), doc)
      await tab()
      await page.getByText(spaceHint).waitFor()
    }
    await enter.waitFor()
    assert.deepEqual(await snapshot(), baseline)
    console.log(action, 'unchanged')
  }
  await page.getByText('按最亮方向放置平行光', { exact: true }).click()
  const withLight = await saved((d) => d.scene.objects.length === baseline.scene.objects.length + 1)
  assert.equal(withLight.scene.objects.find((o) => o.light?.type === 'directional')?.light.cast_shadow, true)
  await page.locator('.cc-scene-editor').focus()
  await page.keyboard.press('ControlOrMeta+z')
  await saved((d) => d.scene.objects.length === baseline.scene.objects.length)
  const undo = await snapshot()
  assert.deepEqual(undo.scene, baseline.scene)
  if (undo.fp) assert.deepEqual(undo.fp.split(' ').slice(1), baseline.fp.split(' ').slice(1))
  assert.deepEqual(errors, [])
  console.log('undo passed', undo.revision)
  const maps = materials.materials.filter((m) => m.tags?.length).flatMap((m) => m.files)
  assert.equal(maps.length, 60)
  for (const { name, bytes } of maps) {
    const actual = await page.evaluate((key) => window.verifyFile(key), 'scene-textures/' + name)
    assert.deepEqual(actual, [bytes, name.split('.')[0]])
  }
  console.log('authenticated industrial textures', maps.length)
} finally {
  await browser.close()
  await server.close()
}
