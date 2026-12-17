import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

type ConfigModule = typeof import('../src/config')

const ENV_NAMES = [
  'SOMARK_API_KEY',
  'SOMARK_BASE_URL',
  'SOMARK_API_BASE_URL',
  'SOMARK_TIMEOUT',
  'SOMARK_MAX_RETRIES',
  'SOMARK_PRIVATE_BASE_URL',
  'SOMARK_PRIVATE_API_KEY',
]

let home: string

/** The config module with a fresh home directory, holding this config file. */
async function load(file?: string): Promise<ConfigModule> {
  if (file !== undefined) {
    fs.mkdirSync(path.join(home, '.somark'), { recursive: true })
    fs.writeFileSync(path.join(home, '.somark', 'config.toml'), file, 'utf-8')
  }
  vi.resetModules()
  vi.doMock('os', async importOriginal => {
    const actual = await importOriginal<typeof import('os')>()
    return { ...actual, homedir: () => home, default: { ...actual, homedir: () => home } }
  })
  return import('../src/config')
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'somark-js-config-'))
  for (const name of ENV_NAMES) vi.stubEnv(name, '')
})

afterEach(() => {
  vi.doUnmock('os')
  vi.resetModules()
  vi.unstubAllEnvs()
  fs.rmSync(home, { recursive: true, force: true })
})

describe('resolveConfig', () => {
  it('uses provided options as highest priority', async () => {
    const { resolveConfig } = await load()
    const cfg = resolveConfig({ apiKey: 'sk-test', baseUrl: 'https://custom', timeout: 30, maxRetries: 1 })
    expect(cfg).toMatchObject({ apiKey: 'sk-test', baseUrl: 'https://custom', timeout: 30, maxRetries: 1, activeMode: 'private' })
  })

  it('keeps an environment address outside SoMark with the environment key, as in 0.1.0', async () => {
    vi.stubEnv('SOMARK_API_KEY', 'sk-env')
    vi.stubEnv('SOMARK_BASE_URL', 'https://env-url')
    const { resolveConfig } = await load('active_mode = "auto"\n')
    expect(resolveConfig()).toMatchObject({ apiKey: 'sk-env', baseUrl: 'https://env-url', activeMode: 'private' })
  })

  it('reads SOMARK_API_BASE_URL like SOMARK_BASE_URL', async () => {
    vi.stubEnv('SOMARK_API_KEY', 'sk-env')
    vi.stubEnv('SOMARK_API_BASE_URL', 'https://somark.ai/api/v1')
    const { resolveConfig } = await load()
    expect(resolveConfig()).toMatchObject({ apiKey: 'sk-env', baseUrl: 'https://somark.ai/api/v1' })
  })

  it('starts on the auto tier, blocked until there is a login or a key', async () => {
    const { resolveConfig, DEFAULT_TIMEOUT, DEFAULT_MAX_RETRIES } = await load()
    const cfg = resolveConfig()
    expect(cfg).toMatchObject({ activeMode: 'api', apiKey: undefined, baseUrl: '', timeout: DEFAULT_TIMEOUT, maxRetries: DEFAULT_MAX_RETRIES })
    expect(cfg.requestBlocked).toBeTruthy()
  })

  it.each([
    ['explicit', { apiKey: 'sk-x' }, ''],
    ['env', {}, ''],
    ['file', {}, 'api_key = "sk-x"\n'],
  ])('sends a key without an address to the China site (%s)', async (source, opts, file) => {
    if (source === 'env') vi.stubEnv('SOMARK_API_KEY', 'sk-x')
    const { resolveConfig } = await load(file)
    expect(resolveConfig(opts)).toMatchObject({ activeMode: 'api', apiKey: 'sk-x', baseUrl: 'https://somark.cn/api/v1', requestBlocked: undefined })
  })

  it('param overrides env', async () => {
    vi.stubEnv('SOMARK_API_KEY', 'sk-env')
    const { resolveConfig } = await load()
    expect(resolveConfig({ apiKey: 'sk-param' }).apiKey).toBe('sk-param')
  })

  it('sends no key to the free tier of either site', async () => {
    vi.stubEnv('SOMARK_API_KEY', 'sk-official')
    for (const url of ['https://free-oxr.somark.cn/api/v1', 'https://free-oxr.somark.ai/api/v1/']) {
      const { resolveConfig } = await load(`base_url = "${url}"\napi_key = "sk-file"\n`)
      expect(resolveConfig()).toMatchObject({ activeMode: 'oxr', baseUrl: url.replace(/\/$/, ''), apiKey: undefined, requestBlocked: undefined })
    }
  })

  it('keeps the key of an old private deployment config', async () => {
    const { resolveConfig, OXR_DEFAULT_BASE_URL } = await load('base_url = "https://old-private.example/api/v1"\napi_key = "local-key"\n')
    const cfg = resolveConfig()
    expect(cfg).toMatchObject({ activeMode: 'private', baseUrl: 'https://old-private.example/api/v1', apiKey: 'local-key' })
    expect(cfg.baseUrl).not.toBe(OXR_DEFAULT_BASE_URL)
    // An explicit key does not change the host.
    expect(resolveConfig({ apiKey: 'sk-explicit' })).toMatchObject({ baseUrl: 'https://old-private.example/api/v1', apiKey: 'sk-explicit' })
  })

  it('sends the environment key to the private address in the config file', async () => {
    vi.stubEnv('SOMARK_API_KEY', 'local-key')
    const { resolveConfig } = await load('base_url = "https://private.example/api/v1"\n')
    expect(resolveConfig()).toMatchObject({ activeMode: 'private', apiKey: 'local-key' })
  })

  it('ignores the fields of the old tier config', async () => {
    const { resolveConfig, AUTO_LOGIN_HINT } = await load('active_mode = "private"\nprivate_api_key = "local-key"\n')
    expect(resolveConfig()).toMatchObject({ activeMode: 'api', baseUrl: '', apiKey: undefined, requestBlocked: AUTO_LOGIN_HINT })
  })

  it('gives an explicit official address the key configured without an address, or with an official one', async () => {
    vi.stubEnv('SOMARK_API_KEY', 'sk-env')
    const env = await load()
    expect(env.resolveConfig({ baseUrl: 'https://somark.ai/api/v1' })).toMatchObject({
      activeMode: 'api',
      baseUrl: 'https://somark.ai/api/v1',
      apiKey: 'sk-env',
      requestBlocked: undefined,
    })
    vi.stubEnv('SOMARK_API_KEY', '')
    const file = await load('base_url = "https://www.somark.cn/api/v1"\napi_key = "sk-file"\n')
    expect(file.resolveConfig({ baseUrl: 'https://somark.tech/api/v1' })).toMatchObject({ apiKey: 'sk-file' })
  })

  it('gives an explicit private address the key configured without an address, as in 0.1.0', async () => {
    vi.stubEnv('SOMARK_API_KEY', 'local-key')
    const env = await load()
    expect(env.resolveConfig({ baseUrl: 'http://10.0.0.5:8080/api/v1' })).toMatchObject({ activeMode: 'private', apiKey: 'local-key' })
    vi.stubEnv('SOMARK_API_KEY', '')
    const file = await load('api_key = "local-key"\n')
    expect(file.resolveConfig({ baseUrl: 'http://10.0.0.5:8080/api/v1' })).toMatchObject({ apiKey: 'local-key' })
  })

  it('lets an explicit address decide the tier, and keeps a key away from other places', async () => {
    const { resolveConfig, OXR_DEFAULT_BASE_URL } = await load('base_url = "https://private.example/api/v1"\napi_key = "local-key"\n')
    expect(resolveConfig({ baseUrl: OXR_DEFAULT_BASE_URL })).toMatchObject({ activeMode: 'oxr', apiKey: undefined })
    expect(resolveConfig({ baseUrl: 'https://private.example/api/v2/' })).toMatchObject({
      activeMode: 'private',
      baseUrl: 'https://private.example/api/v2',
      apiKey: 'local-key',
    })
    expect(resolveConfig({ baseUrl: 'https://elsewhere.example/api/v1' }).apiKey).toBeUndefined()
    expect(resolveConfig({ baseUrl: 'https://somark.ai/api/v1' }).apiKey).toBeUndefined()

    const official = await load('base_url = "https://somark.cn/api/v1"\napi_key = "sk-official"\n')
    expect(official.resolveConfig({ baseUrl: 'https://private.example/api/v1' }).apiKey).toBeUndefined()
  })

  it('refuses official hosts over plain http', async () => {
    const { classifyDestination, resolveConfig } = await load('api_key = "sk-x"\nbase_url = "http://somark.cn/api/v1"\n')
    expect(() => classifyDestination('http://somark.cn/api/v1')).toThrow('https://')
    const saved = resolveConfig()
    expect(saved).toMatchObject({ apiKey: undefined, baseUrl: '' })
    expect(saved.requestBlocked).toContain('https://')
    expect(saved.requestBlocked).not.toContain('requires an API key')
    expect(() => resolveConfig({ apiKey: 'sk-x', baseUrl: 'http://somark.cn/api/v1' })).toThrow('https://')
  })

  it('explains https for an environment address over plain http', async () => {
    vi.stubEnv('SOMARK_API_KEY', 'sk-env')
    vi.stubEnv('SOMARK_BASE_URL', 'http://somark.cn/api/v1')
    const { resolveConfig } = await load()
    const cfg = resolveConfig()
    expect(cfg.requestBlocked).toContain('https://')
    expect(cfg.apiKey).toBeUndefined()
  })

  it('uses the schema resolver for resolved config listing', async () => {
    vi.stubEnv('SOMARK_BASE_URL', 'https://env-url')
    vi.stubEnv('SOMARK_TIMEOUT', '45')
    const { listResolvedConfig, DEFAULT_MAX_RETRIES } = await load()
    const cfg = listResolvedConfig()
    expect(cfg.base_url).toEqual({ value: 'https://env-url', source: 'env' })
    expect(cfg.timeout).toEqual({ value: '45', source: 'env' })
    expect(cfg.max_retries).toEqual({ value: String(DEFAULT_MAX_RETRIES), source: 'default' })
    expect(cfg.active_mode).toBeUndefined()
  })

  it('validates env base_url through the schema resolver', async () => {
    vi.stubEnv('SOMARK_BASE_URL', 'not-a-url')
    const { resolveConfig } = await load()
    expect(() => resolveConfig()).toThrow('Invalid base_url "not-a-url"')
  })

  it('reads TOML values without treating quoted # characters as comments', async () => {
    const { resolveConfig, getConfigValue } = await load(
      'api_key = "sk#file" # inline comment\nbase_url = "https://somark.ai/api/v1"\ntimeout = 30\n',
    )
    expect(getConfigValue('api_key')).toBe('sk#file')
    expect(resolveConfig()).toMatchObject({ apiKey: 'sk#file', baseUrl: 'https://somark.ai/api/v1', timeout: 30 })
  })

  it('changes only its own keys in the file it shares with the Python CLI', async () => {
    const { saveConfig, clearConfig, getConfigValue, writePair, CONFIG_FILE } = await load()
    clearConfig('api_key')
    expect(fs.existsSync(CONFIG_FILE)).toBe(false)

    fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true })
    fs.writeFileSync(CONFIG_FILE, '# mine\nsession_site = "cn"\napi_key = "sk-old" # note\nprivate_base_url = "http://10.0.0.1"\n')
    saveConfig({ api_key: 'sk-"new"', base_url: 'https://somark.cn/api/v1' })
    expect(fs.readFileSync(CONFIG_FILE, 'utf-8')).toBe(
      '# mine\nsession_site = "cn"\napi_key = "sk-\\"new\\""\nprivate_base_url = "http://10.0.0.1"\nbase_url = "https://somark.cn/api/v1"\n',
    )
    expect(getConfigValue('api_key')).toBe('sk-"new"')

    clearConfig('api_key', 'base_url')
    expect(fs.readFileSync(CONFIG_FILE, 'utf-8')).toBe('# mine\nsession_site = "cn"\nprivate_base_url = "http://10.0.0.1"\n')
    // Switching removes the fields of the old tier config too.
    writePair(undefined)
    expect(fs.readFileSync(CONFIG_FILE, 'utf-8')).toBe('# mine\nsession_site = "cn"\n')
    expect(() => saveConfig({ active_mode: 'auto' })).toThrow('Unknown config key "active_mode"')

    writePair('https://new.example/api/v1', 'local-key')
    expect(fs.readFileSync(CONFIG_FILE, 'utf-8')).toBe('# mine\nsession_site = "cn"\napi_key = "local-key"\nbase_url = "https://new.example/api/v1"\n')
    writePair(undefined)
    expect(fs.readFileSync(CONFIG_FILE, 'utf-8')).toBe('# mine\nsession_site = "cn"\n')
  })

  it('masks api keys for display', async () => {
    const { maskConfigValue } = await load()
    expect(maskConfigValue('api_key', 'sk-1234567890')).toBe('sk-1...7890')
    expect(maskConfigValue('api_key', 'sk-test')).toBe('***')
    expect(maskConfigValue('base_url', 'https://somark.cn')).toBe('https://somark.cn')
  })
})

describe('readiness of the tiers', () => {
  it('counts an official key only with an official or unset saved address', async () => {
    vi.stubEnv('SOMARK_API_KEY', 'sk-env')
    const unset = await load()
    expect(unset.hasOfficialCredentials()).toBe(true)
    const official = await load('base_url = "https://somark.ai/api/v1"\n')
    expect(official.hasOfficialCredentials()).toBe(true)
    const elsewhere = await load('base_url = "https://private.example/api/v1"\n')
    expect(elsewhere.hasOfficialCredentials()).toBe(false)
  })

})

it.each(['SOMARK_BASE_URL', 'SOMARK_API_BASE_URL'])('respects the saved key origin when %s overrides the address', async name => {
  const saved = 'https://private.example/api/v1'
  const other = 'https://other.example/api/v1'
  const { resolveConfig, hasOfficialCredentials } = await load(`base_url = "${saved}"\napi_key = "local-key"\n`)
  vi.stubEnv(name, other)
  expect(resolveConfig()).toMatchObject({ baseUrl: other, apiKey: undefined, apiKeySource: undefined })
  expect(resolveConfig({ baseUrl: other }).apiKey).toBeUndefined()
  expect(resolveConfig({ apiKey: 'explicit' }).apiKey).toBe('explicit')
  expect(resolveConfig({ baseUrl: saved }).apiKey).toBe('local-key')
  vi.stubEnv(name, 'https://somark.cn/api/v1')
  expect(resolveConfig().apiKey).toBeUndefined()
  expect(hasOfficialCredentials()).toBe(false)
  vi.stubEnv(name, 'https://private.example/api/v2')
  expect(resolveConfig().apiKey).toBe('local-key')
  vi.stubEnv(name, other)
  vi.stubEnv('SOMARK_API_KEY', 'new-key')
  expect(resolveConfig()).toMatchObject({ apiKey: 'new-key', apiKeySource: 'env' })
})
