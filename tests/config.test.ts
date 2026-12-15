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

  it('keeps an environment address outside SoMark with the environment key, until a tier is chosen', async () => {
    vi.stubEnv('SOMARK_API_KEY', 'sk-env')
    vi.stubEnv('SOMARK_BASE_URL', 'https://env-url')
    const { resolveConfig } = await load()
    expect(resolveConfig()).toMatchObject({ apiKey: 'sk-env', baseUrl: 'https://env-url', activeMode: 'auto' })

    const chosen = await load('active_mode = "auto"\n')
    expect(chosen.resolveConfig()).toMatchObject({ apiKey: undefined, baseUrl: '', requestBlocked: chosen.AUTO_LOGIN_HINT })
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
    expect(cfg).toMatchObject({ activeMode: 'auto', apiKey: undefined, baseUrl: '', timeout: DEFAULT_TIMEOUT, maxRetries: DEFAULT_MAX_RETRIES })
    expect(cfg.requestBlocked).toBeTruthy()
  })

  it.each([
    ['explicit', { apiKey: 'sk-x' }, ''],
    ['env', {}, ''],
    ['file', {}, 'api_key = "sk-x"\n'],
  ])('sends a key without an address to the China site (%s)', async (source, opts, file) => {
    if (source === 'env') vi.stubEnv('SOMARK_API_KEY', 'sk-x')
    const { resolveConfig } = await load(file)
    expect(resolveConfig(opts)).toMatchObject({ activeMode: 'auto', apiKey: 'sk-x', baseUrl: 'https://somark.cn/api/v1', requestBlocked: undefined })
  })

  it('param overrides env', async () => {
    vi.stubEnv('SOMARK_API_KEY', 'sk-env')
    const { resolveConfig } = await load()
    expect(resolveConfig({ apiKey: 'sk-param' }).apiKey).toBe('sk-param')
  })

  it('sends nothing official to the free tier', async () => {
    vi.stubEnv('SOMARK_API_KEY', 'sk-official')
    const { resolveConfig, OXR_DEFAULT_BASE_URL } = await load('active_mode = "oxr"\napi_key = "sk-file"\n')
    expect(resolveConfig()).toMatchObject({ activeMode: 'oxr', baseUrl: OXR_DEFAULT_BASE_URL, apiKey: undefined, requestBlocked: undefined })
  })

  it('gives a private deployment only its own key', async () => {
    vi.stubEnv('SOMARK_API_KEY', 'sk-official')
    const { resolveConfig } = await load(
      'active_mode = "private"\nprivate_base_url = "https://private.example/api/v1"\nprivate_api_key = "local-key"\n',
    )
    expect(resolveConfig()).toMatchObject({ activeMode: 'private', baseUrl: 'https://private.example/api/v1', apiKey: 'local-key' })
    // An explicit key does not change the host.
    expect(resolveConfig({ apiKey: 'sk-explicit' })).toMatchObject({ baseUrl: 'https://private.example/api/v1', apiKey: 'sk-explicit' })
  })

  it('never sends a private tier without an address to the official API', async () => {
    const { resolveConfig } = await load('active_mode = "private"\nprivate_api_key = "local-key"\n')
    const cfg = resolveConfig()
    expect(cfg).toMatchObject({ baseUrl: '', apiKey: undefined })
    expect(cfg.requestBlocked).toContain('private_base_url')
  })

  it('keeps a cleared private key cleared, whatever the environment says', async () => {
    vi.stubEnv('SOMARK_PRIVATE_API_KEY', 'old-key')
    const { resolveConfig } = await load(
      'active_mode = "private"\nprivate_base_url = "https://private.example/api/v1"\nprivate_api_key = ""\n',
    )
    expect(resolveConfig()).toMatchObject({ baseUrl: 'https://private.example/api/v1', apiKey: undefined })
  })

  it('treats a saved address outside SoMark without a tier as a private deployment', async () => {
    const { resolveConfig, OXR_DEFAULT_BASE_URL } = await load('base_url = "https://old-private.example/api/v1"\napi_key = "sk-x"\n')
    const cfg = resolveConfig()
    expect(cfg).toMatchObject({ activeMode: 'private', baseUrl: 'https://old-private.example/api/v1', apiKey: undefined })
    expect(cfg.baseUrl).not.toBe(OXR_DEFAULT_BASE_URL)
  })

  it('lets an explicit address decide the tier', async () => {
    vi.stubEnv('SOMARK_API_KEY', 'sk-env')
    const { resolveConfig, OXR_DEFAULT_BASE_URL, AUTO_LOGIN_HINT } = await load(
      'private_base_url = "https://private.example/api/v1"\nprivate_api_key = "local-key"\n',
    )
    expect(resolveConfig({ baseUrl: OXR_DEFAULT_BASE_URL })).toMatchObject({ baseUrl: OXR_DEFAULT_BASE_URL, apiKey: undefined })
    expect(resolveConfig({ baseUrl: 'https://private.example/api/v1/' })).toMatchObject({
      activeMode: 'private',
      baseUrl: 'https://private.example/api/v1',
      apiKey: 'local-key',
    })
    expect(resolveConfig({ baseUrl: 'https://elsewhere.example/api/v1' }).apiKey).toBeUndefined()
    // An official address only keeps a key saved for that same address.
    expect(resolveConfig({ baseUrl: 'https://somark.ai/api/v1' })).toMatchObject({ apiKey: undefined, requestBlocked: AUTO_LOGIN_HINT })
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

  it('reads active_mode only from the file, with api as another name for auto', async () => {
    const { resolveConfig } = await load('active_mode = "api"\n')
    expect(resolveConfig().activeMode).toBe('auto')
    const invalid = await load('active_mode = "free"\n')
    expect(() => invalid.resolveConfig()).toThrow('Invalid active_mode "free"')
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
    const { saveConfig, clearConfig, getConfigValue, CONFIG_FILE } = await load()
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
    expect(() => saveConfig({ active_mode: 'free' })).toThrow('Invalid active_mode')
  })

  it('masks api keys for display', async () => {
    const { maskConfigValue } = await load()
    expect(maskConfigValue('api_key', 'sk-1234567890')).toBe('sk-1...7890')
    expect(maskConfigValue('private_api_key', 'local-1234567890')).toBe('loca...7890')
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

  it('needs a private address, and a key only for an official host', async () => {
    expect((await load()).hasPrivateCredentials()).toBe(false)
    expect((await load('private_base_url = "http://10.0.0.1/api/v1"\n')).hasPrivateCredentials()).toBe(true)
    vi.stubEnv('SOMARK_PRIVATE_BASE_URL', 'https://somark.cn/api/v1')
    expect((await load()).hasPrivateCredentials()).toBe(false)
  })

  it('lists every tier', async () => {
    const { getModeReadiness, OXR_DEFAULT_BASE_URL } = await load('active_mode = "oxr"\n')
    expect(getModeReadiness()).toEqual({
      activeMode: 'oxr',
      auto: { ready: false, baseUrl: '(not set)' },
      oxr: { ready: true, baseUrl: OXR_DEFAULT_BASE_URL },
      private: { ready: false, baseUrl: undefined },
    })
  })
})
