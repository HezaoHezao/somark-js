/** The three tiers (auto / oxr / private), as in the Python CLI's test_cli_boundaries.py. */
import * as fs from 'fs'
import * as path from 'path'
import { Command } from 'commander'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dumpSession, type Session } from '../src/auth/session'

const mocks = vi.hoisted(() => ({ home: '', entries: new Map<string, string>() }))

vi.mock('os', async importOriginal => {
  const actual = await importOriginal<typeof import('os')>()
  return { ...actual, homedir: () => mocks.home, default: { ...actual, homedir: () => mocks.home } }
})
vi.mock('open', () => ({ default: vi.fn() }))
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

const OXR = 'https://free-oxr.somark.cn/api/v1'
const PRIVATE = 'https://private.example/api/v1'
const now = (): number => Date.now() / 1000

/** A PDF with this many pages, with a correct cross-reference table. */
function pdf(pages: number): Buffer {
  const kids = Array.from({ length: pages }, (_, index) => `${index + 3} 0 R`).join(' ')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`,
    ...Array.from({ length: pages }, () => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>'),
  ]
  let body = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body, 'latin1'))
    body += `${index + 1} 0 obj\n${object}\nendobj\n`
  })
  const xref = Buffer.byteLength(body, 'latin1')
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  body += offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(body, 'latin1')
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

const PARSED = { code: 0, data: { task_id: 't1', metadata: { page_num: 1 }, result: { outputs: { markdown: '# ok\n' } } } }

class Exit extends Error {
  constructor(readonly code: unknown) {
    super(`exit ${String(code)}`)
  }
}

let out: string[]
let err: string[]
let written: string[]
let requests: Array<{ url: string; headers: Record<string, string>; body: unknown }>
let dir: string

beforeEach(() => {
  vi.resetModules()
  mocks.home = fs.mkdtempSync(path.join(require('os').tmpdir(), 'somark-js-tiers-'))
  dir = fs.mkdtempSync(path.join(mocks.home, 'files-'))
  mocks.entries.clear()
  for (const name of [
    'SOMARK_API_KEY',
    'SOMARK_BASE_URL',
    'SOMARK_API_BASE_URL',
    'SOMARK_PRIVATE_BASE_URL',
    'SOMARK_PRIVATE_API_KEY',
    'SOMARK_AUTH_ORIGIN',
    'SOMARK_CLIENT_ID',
  ]) {
    vi.stubEnv(name, '')
  }
  vi.stubEnv('SOMARK_LANG', 'zh')
  out = []
  err = []
  written = []
  requests = []
  vi.spyOn(console, 'log').mockImplementation(line => void out.push(String(line)))
  vi.spyOn(console, 'error').mockImplementation(line => void err.push(String(line)))
  vi.spyOn(process.stdout, 'write').mockImplementation(chunk => {
    written.push(String(chunk))
    return true
  })
  vi.spyOn(process, 'exit').mockImplementation(code => {
    throw new Exit(code)
  })
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    requests.push({ url, headers: (init.headers ?? {}) as Record<string, string>, body: init.body })
    return json(PARSED)
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  fs.rmSync(mocks.home, { recursive: true, force: true })
  process.exitCode = undefined
})

const configFile = (): string => path.join(mocks.home, '.somark', 'config.toml')
const readConfig = (): string => (fs.existsSync(configFile()) ? fs.readFileSync(configFile(), 'utf-8') : '')
const writeConfig = (text: string): void => {
  fs.mkdirSync(path.dirname(configFile()), { recursive: true })
  fs.writeFileSync(configFile(), text)
}
const file = (name: string, content: Buffer | string = pdf(1)): string => {
  const target = path.join(dir, name)
  fs.writeFileSync(target, content)
  return target
}
const apiKeyOf = (index: number): FormDataEntryValue | null => (requests[index].body as FormData).get('api_key')

function signIn(changes: Partial<Session> = {}): void {
  const session: Session = {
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
  mocks.entries.set('somark-js/cn:somark-cli-js', dumpSession(session))
  fs.mkdirSync(path.join(mocks.home, '.somark'), { recursive: true })
  fs.writeFileSync(path.join(mocks.home, '.somark', 'somark-js.json'), JSON.stringify({ sessions: { 'somark-cli-js': 'cn' } }))
}

async function run(...args: string[]): Promise<void> {
  const { registerLoginCommand } = await import('../src/cli/commands/login')
  const { registerAuthCommands } = await import('../src/cli/commands/auth')
  const { registerUseCommand } = await import('../src/cli/commands/use')
  const { registerParseCommand } = await import('../src/cli/commands/parse')
  const { registerUsageCommand } = await import('../src/cli/commands/usage')
  const program = new Command().option('--api-key <key>').option('--base-url <url>').option('--timeout <seconds>')
  registerLoginCommand(program)
  registerAuthCommands(program)
  registerUseCommand(program)
  registerParseCommand(program)
  registerUsageCommand(program)
  await program.parseAsync(['node', 'somark', ...args])
}

async function status(): Promise<Record<string, unknown>> {
  await run('auth', 'status', '--output', 'json')
  return JSON.parse(out[out.length - 1])
}

describe('free-tier limits', () => {
  it('counts PDF pages, and nothing it cannot read', async () => {
    const { pdfPageCount } = await import('../src/config')
    for (const pages of [1, 20, 21]) expect(await pdfPageCount(file(`p${pages}.pdf`, pdf(pages)))).toBe(pages)
    expect(await pdfPageCount(file('broken.pdf', '%PDF-1.0'))).toBeUndefined()
  })

  it('refuses formats, sizes and page counts over the limits, and never truncates', async () => {
    const { enforceOxrInputLimits, OXR_MAX_FILE_BYTES, OXR_MAX_PAGES } = await import('../src/config')
    const { FileTooLargeError, InvalidParamError, UnsupportedFileError } = await import('../src/errors')
    expect([OXR_MAX_FILE_BYTES, OXR_MAX_PAGES]).toEqual([10 * 1024 * 1024, 20])

    await enforceOxrInputLimits([file('ok.pdf', pdf(20)), file('scan.png', '\x89PNG'), file('scan.WEBP', 'x')])
    await expect(enforceOxrInputLimits([file('long.pdf', pdf(21))])).rejects.toThrow(/PDF has 21 pages/)
    await expect(enforceOxrInputLimits([file('broken.pdf', '%PDF-1.0')])).rejects.toThrow(/could not confirm the PDF page count/)
    await expect(enforceOxrInputLimits([file('nosuffix', 'x')])).rejects.toThrow(/\(no suffix\)/)
    const office = enforceOxrInputLimits([file('A.DOCX', 'PK')])
    await expect(office).rejects.toBeInstanceOf(UnsupportedFileError)
    await expect(office).rejects.toMatchObject({ code: 1104, message: expect.stringContaining('.docx') })

    const big = path.join(dir, 'big.png')
    fs.writeFileSync(big, '')
    fs.truncateSync(big, OXR_MAX_FILE_BYTES)
    await enforceOxrInputLimits([big])
    fs.truncateSync(big, OXR_MAX_FILE_BYTES + 1)
    const over = enforceOxrInputLimits([big])
    await expect(over).rejects.toBeInstanceOf(FileTooLargeError)
    await expect(over).rejects.toMatchObject({ code: 1132, message: expect.stringContaining('Refuse to parse (will not truncate)') })

    await expect(enforceOxrInputLimits([path.join(dir, 'missing.pdf')])).rejects.toBeInstanceOf(InvalidParamError)
  })
})

describe('the SDK on each tier', () => {
  it('blocks a fresh install before any request', async () => {
    const { SoMark } = await import('../src/client')
    const { AuthenticationError } = await import('../src/errors')
    const client = new SoMark()
    const parsed = client.parser.parse({ file: file('a.pdf') })
    await expect(parsed).rejects.toBeInstanceOf(AuthenticationError)
    await expect(parsed).rejects.toThrow('somark login')
    expect(requests).toEqual([])
  })

  it('sends the free tier no credential, after checking its limits', async () => {
    writeConfig(`base_url = "${OXR}"\napi_key = "sk-official"\n`)
    vi.stubEnv('SOMARK_API_KEY', 'sk-env')
    const { SoMark } = await import('../src/client')
    const client = new SoMark()
    await expect(client.parser.parse({ file: file('long.pdf', pdf(21)) })).rejects.toThrow('21 pages')
    expect(requests).toEqual([])
    await client.parser.parse({ file: file('a.pdf') })
    expect(requests[0].url).toBe(`${OXR}/parse/sync`)
    expect(apiKeyOf(0)).toBeNull()
    await expect(client.usage.get()).rejects.toThrow('An API key or application authorization is required for usage queries.')
  })

  it('sends a private deployment the key configured with it, or none', async () => {
    writeConfig(`base_url = "${PRIVATE}"\napi_key = "local-key"\n`)
    const { SoMark } = await import('../src/client')
    await new SoMark().parser.parse({ file: file('a.docx', 'PK') })
    expect(requests[0].url).toBe(`${PRIVATE}/parse/sync`)
    expect(apiKeyOf(0)).toBe('local-key')

    writeConfig(`base_url = "${PRIVATE}"\n`)
    await new SoMark().parser.parse({ file: file('a.pdf') })
    expect(apiKeyOf(1)).toBeNull()
  })

  it('sends SOMARK_API_KEY to a private address given in code, as in 0.1.0', async () => {
    vi.stubEnv('SOMARK_API_KEY', 'local-key')
    const { SoMark } = await import('../src/client')
    await new SoMark({ baseUrl: PRIVATE }).usage.get()
    expect(requests[0].url).toBe(`${PRIVATE}/usage`)
    expect(apiKeyOf(0)).toBe('local-key')
  })

  it('ignores the fields of the old tier config and sends nothing', async () => {
    writeConfig('active_mode = "private"\nprivate_api_key = "local-key"\n')
    const { SoMark } = await import('../src/client')
    await expect(new SoMark().parser.parse({ file: file('a.pdf') })).rejects.toThrow('somark login')
    expect(requests).toEqual([])
  })
})

describe('somark login --url', () => {
  it('saves a private deployment and parses there', async () => {
    await run('login', '--url', `${PRIVATE}/`, '--api-key', 'local-key')
    expect(out).toContain('active_mode=private')
    expect(readConfig()).toBe(`api_key = "local-key"\nbase_url = "${PRIVATE}"\n`)
    await run('parse', file('a.pdf'))
    expect(requests[0].url).toBe(`${PRIVATE}/parse/sync`)
    expect(apiKeyOf(0)).toBe('local-key')
    expect(written.join('')).toBe('# ok\n')
  })

  it('drops the old key when a new address comes without one', async () => {
    writeConfig('base_url = "https://old.example/api/v1"\napi_key = "sk-old"\n')
    await run('login', '--url', 'https://new-host.example/api/v1', '--api-key', '')
    expect(readConfig()).toBe('base_url = "https://new-host.example/api/v1"\n')
    const { resolveConfig } = await import('../src/config')
    expect(resolveConfig()).toMatchObject({ activeMode: 'private', baseUrl: 'https://new-host.example/api/v1', apiKey: undefined })
    expect(await status()).toMatchObject({ logged_in: true, method: 'private', credential: 'private' })
  })

  it('switches to the free tier without a key', async () => {
    await run('login', '--url', OXR)
    expect(out).toContain('active_mode=oxr')
    expect(readConfig()).toBe(`base_url = "${OXR}"\n`)
  })

  it('rejects an address that is not http', async () => {
    await expect(run('login', '--url', 'ftp://example.test/api')).rejects.toThrow('exit 1')
    expect(err.join('\n')).toContain('http://')
    expect(fs.existsSync(configFile())).toBe(false)
  })

  it('imports a key for an official address, and switches back to auto', async () => {
    writeConfig(`base_url = "${OXR}"\nactive_mode = "oxr"\n`)
    await run('login', '--url', 'https://somark.ai/api/v1', '--api-key', 'sk-imported')
    expect(readConfig()).toBe('api_key = "sk-imported"\nbase_url = "https://somark.ai/api/v1"\n')
    expect(out).toContain('active_mode=api')
  })
})

describe('somark use', () => {
  it('shows the tier, and takes api for auto', async () => {
    writeConfig('api_key = "sk-official"\nbase_url = "https://somark.cn/api/v1"\n')
    await run('use')
    expect(out).toEqual(['active_mode=api', 'base_url=https://somark.cn/api/v1'])
    await run('use', 'api')
    expect(out.join('\n')).toContain('Already using api')
    expect(readConfig()).toContain('api_key = "sk-official"')
  })

  it('replaces the pair, so the file keeps one base_url and one api_key', async () => {
    writeConfig('api_key = "sk-official"\nbase_url = "https://somark.ai/api/v1"\nactive_mode = "auto"\nprivate_base_url = "https://old.example/api/v1"\n')
    await run('use', 'oxr')
    // Delete, then write: the official address and key go together, and the free tier follows the site (.ai).
    expect(readConfig()).toBe('base_url = "https://free-oxr.somark.ai/api/v1"\n')
    await expect(run('use', 'api')).rejects.toThrow('exit 1')
    expect(err.pop()).toContain('somark login')
    vi.stubEnv('SOMARK_API_KEY', 'sk-env')
    await run('use', 'api')
    expect(readConfig().trim()).toBe('')
  })

  it('ignores the environment address frozen by the switch', async () => {
    vi.stubEnv('SOMARK_BASE_URL', PRIVATE)
    await run('use', 'oxr')
    expect(out.join('\n') + err.join('\n')).toContain('SOMARK_BASE_URL')
    expect(readConfig()).toContain(`base_url = "${OXR}"`)
    const { resolveConfig } = await import('../src/config')
    expect(resolveConfig()).toMatchObject({ activeMode: 'oxr', baseUrl: OXR })
  })

  it('refuses unknown and unready tiers', async () => {
    await expect(run('use', 'prod')).rejects.toThrow('exit 1')
    expect(err.pop()).toContain('api | oxr | private')
    await expect(run('use', 'api')).rejects.toThrow('exit 1')
    expect(err.pop()).toContain('somark login')
    await expect(run('use', 'private')).rejects.toThrow('exit 1')
    expect(err.pop()).toContain('login --url')
  })

  it('clears the login when leaving the free tier, and does not keep the key that was already set', async () => {
    signIn()
    await run('use', 'oxr')
    await expect(run('use', 'api')).rejects.toThrow('exit 1')
    expect(err.pop()).toContain('somark login')

    mocks.entries.clear()
    vi.stubEnv('SOMARK_API_KEY', 'sk-official')
    await run('use', 'oxr')
    await expect(run('use', 'api')).rejects.toThrow('exit 1')
    expect(err.pop()).toContain('somark login')
    const { resolveConfig } = await import('../src/config')
    expect(resolveConfig().apiKey).toBeUndefined()
  })

  it('keeps a session away from the free tier', async () => {
    signIn()
    await run('use', 'oxr')
    expect(await status()).toMatchObject({ logged_in: true, method: 'oxr', credential: 'oxr', project_id: null })
    await run('parse', file('a.pdf'))
    const sent = requests.find(request => request.url.endsWith('/parse/sync'))
    expect(sent?.url).toBe(`${OXR}/parse/sync`)
    expect(sent?.headers.Authorization).toBeUndefined()
  })
})

describe('somark parse on the free tier', () => {
  it('checks the limits before sending anything', async () => {
    writeConfig(`base_url = "${OXR}"\n`)
    await expect(run('parse', file('a.docx', 'PK'))).rejects.toThrow('exit 1')
    expect(err.pop()).toContain('.docx')
    await expect(run('parse', file('nosuffix', 'x'))).rejects.toThrow('exit 1')
    expect(err.pop()).toContain('(no suffix)')
    await expect(run('parse', path.join(dir, 'missing.pdf'))).rejects.toThrow('exit 1')
    expect(err.pop()).toContain('File not found')
    expect(requests).toEqual([])
  })

  it('stops a batch when one file is missing', async () => {
    writeConfig(`base_url = "${OXR}"\n`)
    await expect(run('parse', file('a.pdf'), path.join(dir, 'missing.pdf'), '--out', dir)).rejects.toThrow('exit 1')
    expect(err.pop()).toContain('File not found')
    expect(out.join('\n')).not.toContain('Summary:')
    expect(requests).toEqual([])
  })

  it('lets an explicit private address skip the free tier format ban', async () => {
    writeConfig(`base_url = "${OXR}"\n`)
    await run('--base-url', PRIVATE, 'parse', file('a.docx', 'PK'))
    expect(requests[0].url).toBe(`${PRIVATE}/parse/sync`)
    expect(apiKeyOf(0)).toBeNull()
  })

  it('explains https for an official address over plain http', async () => {
    await expect(run('--base-url', 'http://somark.cn/api/v1', 'parse', 'missing.pdf')).rejects.toThrow('exit 1')
    expect(err.join('\n')).toContain('https://')
  })
})

describe('somark auth status and logout', () => {
  it('reports the tier, and logs out clearing base_url and api_key', async () => {
    writeConfig('api_key = "sk-official"\nbase_url = "https://somark.cn/api/v1"\n')
    expect(await status()).toMatchObject({ logged_in: true, active_mode: 'api', profile: 'default', base_url: 'https://somark.cn/api/v1' })
    expect(process.exitCode).toBe(0)

    await run('logout')
    expect(out.join('\n')).toContain('已退出，配置文件里的 base_url 和 api_key 已清除')
    const after = await status()
    expect(after).toMatchObject({ logged_in: false, active_mode: 'api' })
    expect(process.exitCode).toBe(1)
    expect(readConfig().trim()).toBe('')
  })

  it('keeps a long private address on one line', async () => {
    const long = `https://private.example/${'segment-'.repeat(30)}api/v1`
    writeConfig(`base_url = "${long}"\n`)
    await run('auth', 'status', '--output', 'json')
    expect(out[out.length - 1]).not.toContain('\n')
    expect(JSON.parse(out[out.length - 1])).toMatchObject({ base_url: long, method: 'private', logged_in: true })
  })

  it('prints the tier in text', async () => {
    writeConfig(`base_url = "${OXR}"\n`)
    await run('auth', 'status')
    expect(out).toEqual(['active_mode=oxr', 'Ready (oxr)'])
    writeConfig(`base_url = "${PRIVATE}"\n`)
    await run('auth', 'status')
    expect(out.slice(-2)).toEqual(['active_mode=private', 'Ready (private)'])
    writeConfig('')
    await run('auth', 'status')
    expect(out.slice(-2)).toEqual(['active_mode=api', 'Not ready for current mode'])
    expect(process.exitCode).toBe(1)
  })

  it('switches a browser login back to auto', async () => {
    writeConfig(`base_url = "${OXR}"\n`)
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      requests.push({ url, headers: {}, body: init.body })
      if (url.endsWith('/requests')) {
        return json({
          code: 0,
          data: {
            request_id: 'r1',
            verification_uri: 'https://somark.cn/authorize?code=ABCD',
            verification_code: 'ABCD-EFGH',
            device_code: 'secret',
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
          session_id: 9,
          project: { id: 'prj_9', name: '新项目' },
          base_url: 'https://somark.cn/api/v1',
        },
      })
    })
    await run('login', '--region', 'cn', '--no-open')
    expect(readConfig()).toBe('base_url = "https://somark.cn/api/v1"\n')
    expect(await status()).toMatchObject({ logged_in: true, credential: 'session', active_mode: 'api' })
  })
})
