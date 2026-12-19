import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseEnv } from 'node:util'

const settings = ['CREATIVE_LLM_CATALOG', 'CREATIVE_LLM_MONTHLY_LIMIT_MICROS', 'CREATIVE_LLM_MONTHLY_TOKEN_LIMIT']

// Server only. Ask the actual catalog which credential names it uses. Never
// forward the full .env to the compiler, agent process, or the browser.
export async function modelEnvironment(
  root: string,
  credentialNames: (options: NodeJS.ProcessEnv) => Promise<string[]>,
  env: NodeJS.ProcessEnv = process.env,
) {
  let file: NodeJS.ProcessEnv = {}
  try {
    file = parseEnv(await readFile(join(root, '.env'), 'utf8'))
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw Error('无法读取合成助手的本地环境配置，请检查主仓库的 .env。')
    }
  }
  const value = (key: string) => (env[key] ?? file[key] ?? '').trim()
  const options: NodeJS.ProcessEnv = {}
  for (const name of settings) {
    const v = value(name)
    if (v) options[name] = name === 'CREATIVE_LLM_CATALOG' ? resolve(root, v) : v
  }
  let names: string[]
  try {
    names = await credentialNames({ ...options })
    if (
      !Array.isArray(names) ||
      !names.every((name) => typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name))
    )
      throw Error()
  } catch {
    throw Error('无法加载助手模型目录，请检查 CREATIVE_LLM_CATALOG 和月度额度设置。手动编辑不受影响。')
  }
  for (const name of names) {
    const key = value(name)
    if (key && !settings.includes(name)) options[name] = key
  }
  return options
}
