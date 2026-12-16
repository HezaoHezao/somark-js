import * as fs from 'fs'
import * as path from 'path'
import { Command } from 'commander'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dumpSession, type Session } from '../src/auth/session'

const mocks = vi.hoisted(() => ({ home: '', entries: new Map<string, string>(), open: vi.fn() }))

vi.mock('os', async importOriginal => {
  const actual = await importOriginal<typeof import('os')>()
  return { ...actual, homedir: () => mocks.home, default: { ...actual, homedir: () => mocks.home } }
})
vi.mock('open', () => ({ default: mocks.open }))
vi.mock('@napi-rs/keyring', () => {
  class Entry {
    private id: string
    constructor(service: string, user: string) {
      this.id = `${service}/${user}`
    }
    getPassword = () => mocks.entries.get(this.id) ?? null
    setPassword = (value: string) => void mocks.entries.set(this.id, value)
    deletePassword = () => mocks.entries.delete(this.id)
  }
  return { default: { Entry }, Entry }
})

const ENTRY = 'somark-js/cn:somark-cli-js'
const now = (): number => Date.now() / 1000

function session(changes: Partial<Session> = {}): Session {
  return {
    site: 'cn',
    clientId: 'somark-cli-js',
    sessionId: 7,
    accountLabel: '账号',
    projectId: 'prj_1',
    projectName: '项目',
    baseUrl: 'https://somark.cn/api/v1',
    accessToken: 'access-1',
    refreshToken: 'refresh-1',
    accessExpiresAt: now() + 900,
    sessionExpiresAt: now() + 86400,
    configuredAt: now(),
    ...changes,
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

class Exit extends Error {
  constructor(readonly code: unknown) {
    super(`exit ${String(code)}`)
  }
}

describe('CLI with a browser session', () => {
  let out: string[]
  let err: string[]
  let requests: Array<{ url: string; headers: Record<string, string>; body: unknown }>
  let answer: (url: string, body: unknown) => Response

  beforeEach(async () => {
    vi.resetModules()
    const os = await vi.importActual<typeof import('os')>('os')
    mocks.home = fs.mkdtempSync(path.join(os.tmpdir(), 'somark-js-session-'))
    mocks.entries.clear()
    mocks.open.mockReset()
    for (const name of ['SOMARK_API_KEY', 'SOMARK_BASE_URL', 'SOMARK_AUTH_ORIGIN', 'SOMARK_CLIENT_ID', 'SOMARK_DEVICE_LABEL']) {
      vi.stubEnv(name, '')
    }
    vi.stubEnv('SOMARK_LANG', 'zh')
    out = []
    err = []
    requests = []
    vi.spyOn(console, 'log').mockImplementation(line => void out.push(String(line)))
    vi.spyOn(console, 'error').mockImplementation(line => void err.push(String(line)))
    vi.spyOn(process, 'exit').mockImplementation(code => {
      throw new Exit(code)
    })
    answer = () => json({ code: 0, data: {} })
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
      requests.push({ url, headers: (init.headers ?? {}) as Record<string, string>, body })
      return answer(url, body)
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    fs.rmSync(mocks.home, { recursive: true, force: true })
    process.exitCode = undefined
  })

  async function run(...args: string[]): Promise<void> {
    const { registerLoginCommand } = await import('../src/cli/commands/login')
    const { registerAuthCommands } = await import('../src/cli/commands/auth')
    const { registerUsageCommand } = await import('../src/cli/commands/usage')
    const { registerConfigCommand } = await import('../src/cli/commands/config')
    const { registerUseCommand } = await import('../src/cli/commands/use')
    const { registerParseCommand } = await import('../src/cli/commands/parse')
    const program = new Command().option('--api-key <key>').option('--base-url <url>').option('--timeout <seconds>')
    registerLoginCommand(program)
    registerAuthCommands(program)
    registerUsageCommand(program)
    registerConfigCommand(program)
    registerUseCommand(program)
    registerParseCommand(program)
    await program.parseAsync(['node', 'somark', ...args])
  }

  const somarkDir = (): string => path.join(mocks.home, '.somark')
  const config = (): string => {
    const file = path.join(somarkDir(), 'config.toml')
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : ''
  }
  /** As after `somark login`: the session in the credential store, and the auto tier in config.toml. */
  const signIn = (value = session()): void => {
    mocks.entries.set(ENTRY, dumpSession(value))
    fs.mkdirSync(somarkDir(), { recursive: true })
    fs.writeFileSync(path.join(somarkDir(), 'somark-js.json'), JSON.stringify({ sessions: { 'somark-cli-js': 'cn' } }))
    fs.writeFileSync(path.join(somarkDir(), 'config.toml'), 'active_mode = "auto"\n')
  }
  const answerLogin = (): void => {
    answer = url => {
      if (url.endsWith('/requests')) {
        return json({
          code: 0,
          data: {
            request_id: 'r1',
            verification_uri: 'https://somark.cn/authorize?code=ABCD',
            verification_code: 'ABCD-EFGH',
            device_code: 'secret-device-code',
            expires_in: 600,
            interval: 1,
          },
        })
      }
      return json({
        code: 0,
        data: {
          status: 'approved',
          access_token: 'access-9',
          refresh_token: 'refresh-9',
          expires_in: 900,
          session_expires_at: '2099-01-01T00:00:00',
          session_id: 9,
          account_label: '我的账号',
          project: { id: 'prj_9', name: '新项目' },
          base_url: 'https://somark.cn/api/v1',
        },
      })
    }
  }

  it('logs in through the browser and stores tokens only in the credential store', async () => {
    answerLogin()
    await run('login', '--region', 'cn', '--device-label', '我的电脑')
    expect(requests[0].body).toEqual({
      client_id: 'somark-cli-js',
      authorization_mode: 'project',
      device_label: '我的电脑',
      device_id: expect.stringMatching(/^[A-Za-z0-9_-]{16,64}$/),
    })
    expect(mocks.open).toHaveBeenCalledWith('https://somark.cn/authorize?code=ABCD')
    expect(out).toContain('verification_code=ABCD-EFGH')
    expect(out).toContain('verification_uri=https://somark.cn/authorize?code=ABCD')
    expect(out.join('\n')).toContain('项目：新项目（prj_9）')

    expect(mocks.entries.get(ENTRY)).toContain('access-9')
    const everything = [...out, ...err, ...fs.readdirSync(somarkDir()).map(name => fs.readFileSync(path.join(somarkDir(), name), 'utf-8'))].join('\n')
    for (const secret of ['access-9', 'refresh-9', 'secret-device-code']) expect(everything).not.toContain(secret)
    expect(config()).toBe('active_mode = "auto"\nbase_url = "https://somark.cn/api/v1"\n')

    await run('auth', 'status')
    expect(out).toContain('Ready (auto)')
    expect(process.exitCode).toBe(0)
  })

  it('does not open the browser with --no-open', async () => {
    answerLogin()
    await run('login', '--region', 'cn', '--no-open')
    expect(mocks.open).not.toHaveBeenCalled()
  })

  it('counts a login as newer than an API key that was already there', async () => {
    vi.stubEnv('SOMARK_API_KEY', 'sk-1234567890')
    answerLogin()
    await run('login', '--region', 'cn', '--no-open')
    expect(out.join('\n')).toContain('本机还留着 API Key（sk-1...7890）')
    await run('auth', 'status', '--output', 'json')
    expect(JSON.parse(out[out.length - 1])).toMatchObject({ logged_in: true, credential: 'session', project_id: 'prj_9' })

    await run('config', 'set', 'api_key', 'sk-1234567890')
    vi.stubEnv('SOMARK_API_KEY', '')
    await run('auth', 'status', '--output', 'json')
    expect(JSON.parse(out[out.length - 1])).toMatchObject({ credential: 'api_key', api_key_source: 'file' })
  })

  it('imports an API key without the browser', async () => {
    await run('login', '--region', 'ai', '--api-key', 'sk-imported')
    expect(requests).toHaveLength(0)
    expect(config()).toBe('api_key = "sk-imported"\nbase_url = "https://somark.ai/api/v1"\nactive_mode = "auto"\n')
    await expect(run('login', '--region', 'ai', '--api-key', 'nope')).rejects.toThrow('exit 1')
  })

  it('rejects a backwards date range before sending anything', async () => {
    const before = process.exitCode
    await run('usage', '--start-date', '2026-12-10', '--end-date', '2026-11-11')
    expect(process.exitCode).toBe(3)
    expect(requests).toHaveLength(0)
    process.exitCode = before
  })

  it('sends a session as Bearer, with usage for the whole account', async () => {
    signIn()
    await run('usage', '--format', 'text')
    expect(requests).toHaveLength(1)
    expect(requests[0].url).toBe('https://somark.cn/api/v1/usage')
    expect(requests[0].headers.Authorization).toBe('Bearer access-1')
    expect((requests[0].body as FormData).has('api_key')).toBe(false)
    expect(out[out.length - 1]).toBe('以上是整个账户的余额，不区分项目')
  })

  it('shows the whole dashboard link in the table', async () => {
    signIn()
    const link = 'https://sit.somark.cn/workbench/usage'
    answer = () => json({ code: 0, data: { remaining_paid_pages: 0, remaining_free_pages_today: 499, remaining_free_pages_this_month: 1277, dashboard_url: link } })
    await run('usage')
    const table = out.filter((line) => /^[┌│├└]/.test(line))
    expect(table).toHaveLength(8)
    expect(table.find((line) => line.startsWith('│ Dashboard'))).toBe(`│ Dashboard                 │ ${link}│`)
    expect(new Set(table.map((line) => line.length)).size).toBe(1)
  })

  it('uses --api-key instead of the session, without both', async () => {
    signIn()
    await run('--api-key', 'sk-explicit', 'usage', '--format', 'json')
    expect(requests[0].headers.Authorization).toBeUndefined()
    expect((requests[0].body as FormData).get('api_key')).toBe('sk-explicit')
    expect(() => JSON.parse(out.join('\n'))).not.toThrow()
  })

  const parsed = (): Response =>
    json({ code: 0, data: { task_id: 't1', metadata: { page_num: 1 }, result: { outputs: { markdown: '# ok\n' } } } })
  const pdf = (): string => {
    const file = path.join(mocks.home, 'a.pdf')
    fs.writeFileSync(file, '%PDF-1.4\n')
    return file
  }
  const sent = (index: number): { url: string; bearer: string | undefined; apiKey: FormDataEntryValue | null } => ({
    url: requests[index].url,
    bearer: requests[index].headers.Authorization,
    apiKey: (requests[index].body as FormData).get('api_key'),
  })

  it('never sends the session to an explicit address on another host, nor the official key', async () => {
    signIn(session({ configuredAt: now() + 1000 }))
    vi.stubEnv('SOMARK_API_KEY', 'sk-older-key-0000')
    answer = parsed
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    await run('--base-url', 'https://private.example/api/v1', 'parse', pdf())
    expect(sent(0)).toEqual({ url: 'https://private.example/api/v1/parse/sync', bearer: undefined, apiKey: null })
    expect(err.join('\n')).toContain('https://somark.cn/api/v1')

    await run('--api-key', 'sk-private', '--base-url', 'https://private.example/api/v1', 'parse', pdf())
    expect(sent(1)).toEqual({ url: 'https://private.example/api/v1/parse/sync', bearer: undefined, apiKey: 'sk-private' })
  })

  it('keeps the session for an explicit address on its own origin', async () => {
    signIn()
    answer = parsed
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    await run('--base-url', 'https://somark.cn/api/v2', 'parse', pdf())
    expect(sent(0)).toEqual({ url: 'https://somark.cn/api/v2/parse/sync', bearer: 'Bearer access-1', apiKey: null })
  })

  it('sends the session to its own address, whatever the environment says', async () => {
    signIn()
    vi.stubEnv('SOMARK_BASE_URL', 'https://private.example/api/v1')
    answer = parsed
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    await run('parse', pdf())
    expect(sent(0)).toEqual({ url: 'https://somark.cn/api/v1/parse/sync', bearer: 'Bearer access-1', apiKey: null })
  })

  it('sends the session to its own address on the auto tier, whatever the file says', async () => {
    signIn()
    await run('config', 'set', 'base_url', 'https://private.example/api/v1')
    answer = parsed
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    await run('parse', pdf())
    expect(sent(0)).toEqual({ url: 'https://somark.cn/api/v1/parse/sync', bearer: 'Bearer access-1', apiKey: null })
  })

  it('treats a private address in a config without a tier as a private deployment, without the session', async () => {
    signIn()
    fs.writeFileSync(path.join(somarkDir(), 'config.toml'), 'base_url = "https://private.example/api/v1"\n')
    answer = parsed
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    await run('parse', pdf())
    expect(sent(0)).toEqual({ url: 'https://private.example/api/v1/parse/sync', bearer: undefined, apiKey: null })
  })

  it('reports a session that can no longer be renewed', async () => {
    signIn(session({ accessExpiresAt: 0 }))
    answer = () => json({ code: 401, message: '', data: { reason: 'session_revoked' } }, 401)
    await expect(run('usage')).rejects.toThrow('exit 2')
    expect(err.join('\n')).toContain('请重新运行 somark login')
    expect(mocks.entries.has(ENTRY)).toBe(false)
  })

  it('logs out on the server and on this machine', async () => {
    signIn()
    await run('config', 'set', 'api_key', 'sk-file-key')
    await run('logout')
    expect(requests.map(request => request.url)).toEqual(['https://somark.cn/api/v2/integration_auth/revoke'])
    expect(mocks.entries.size).toBe(0)
    expect(config()).toBe('active_mode = "auto"\n')
    await run('auth', 'status')
    expect(out).toContain('Not ready for current mode')
    expect(process.exitCode).toBe(1)
  })

  it('authorizes as the client a connector names', async () => {
    vi.stubEnv('SOMARK_CLIENT_ID', 'somark-doubao-cli')
    answerLogin()
    await run('login', '--region', 'cn', '--no-open')
    expect(requests[0].body).toMatchObject({ client_id: 'somark-doubao-cli' })
    expect([...mocks.entries.keys()]).toEqual(['somark-js/cn:somark-doubao-cli'])
  })
})
