import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AuthApp } from '../src/auth/app'
import { startAuthorization, waitForApproval, type SessionDraft } from '../src/auth/browser-auth'
import { chooseCredential, requestNotice } from '../src/auth/credential-choice'
import { cleanDeviceLabel, deviceLabel } from '../src/auth/device'
import { AuthUnavailableError, BrowserAuthError, SessionExpiredError, SessionStoreError } from '../src/auth/errors'
import { detectLanguage } from '../src/auth/locale'
import { withLock } from '../src/auth/lock'
import type { PostJson, Reply } from '../src/auth/request'
import { dumpSession, loadSession, nowSeconds, sessionExpiry, SessionStore, type Session } from '../src/auth/session'
import { SessionManager } from '../src/auth/session-manager'
import { isOfficialApiUrl, isTrustedVerificationUri, resolveAuthOrigin, sameOrigin } from '../src/auth/sites'

const APP: AuthApp = {
  service: 'test-app',
  clientId: 'test-cli',
  displayName: { zh: '测试', en: 'Test' },
  loginAgain: { zh: '请重新登录', en: 'Log in again.' },
  useApiKey: { zh: '请改用 API Key', en: 'Use an API key.' },
}

const ok = (data: unknown): Reply => ({ status: 200, payload: { code: 0, message: 'ok', data }, retryAfter: 0 })
const refused = (status: number, reason: string, message = ''): Reply => ({
  status,
  payload: { code: status, message, data: { reason } },
  retryAfter: 0,
})

const CREATED = {
  request_id: 'r1',
  verification_uri: 'https://somark.cn/authorize?code=ABCD',
  verification_code: 'ABCD-EFGH',
  device_code: 'secret-device-code',
  expires_in: 600,
  interval: 5,
}
const APPROVED = {
  status: 'approved',
  access_token: 'access-1',
  refresh_token: 'refresh-1',
  expires_in: 900,
  session_expires_at: '2099-01-01T00:00:00',
  session_id: 7,
  account_label: '账号',
  project: { id: 'prj_1', name: '项目' },
  base_url: 'https://somark.cn/api/v1/',
}

/** Answers calls in order and records them. */
function script(...replies: Reply[]): { post: PostJson; calls: Array<{ url: string; body: Record<string, string> }> } {
  const calls: Array<{ url: string; body: Record<string, string> }> = []
  return {
    calls,
    post: async (url, body) => {
      calls.push({ url, body })
      const reply = replies.shift()
      if (!reply) throw new Error(`unexpected request to ${url}`)
      return reply
    },
  }
}

async function approve(...replies: Reply[]): Promise<{ draft: SessionDraft; slept: number[] }> {
  const pending = await startAuthorization({ app: APP, origin: 'https://somark.cn', post: script(ok(CREATED)).post })
  const slept: number[] = []
  const draft = await waitForApproval(pending, {
    post: script(...replies).post,
    sleep: async seconds => {
      slept.push(seconds)
    },
  })
  return { draft, slept }
}

beforeEach(() => {
  vi.stubEnv('SOMARK_LANG', 'zh')
  vi.stubEnv('SOMARK_AUTH_ORIGIN', '')
  vi.stubEnv('SOMARK_DEVICE_LABEL', '')
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('browser authorization', () => {
  it('sends only the three fields the backend accepts', async () => {
    const { post, calls } = script(ok(CREATED))
    await startAuthorization({ app: APP, origin: 'https://somark.cn', deviceLabel: 'laptop', post })
    expect(calls).toEqual([
      {
        url: 'https://somark.cn/api/v2/integration_auth/requests',
        body: { client_id: 'test-cli', authorization_mode: 'project', device_label: 'laptop' },
      },
    ])
  })

  it('sends the device id so the backend can replace an earlier login of this device', async () => {
    const { post, calls } = script(ok(CREATED))
    await startAuthorization({ app: APP, origin: 'https://somark.cn', deviceLabel: 'laptop', deviceId: 'device-id-0123456789', post })
    expect(calls.map(call => call.body)).toEqual([
      { client_id: 'test-cli', authorization_mode: 'project', device_label: 'laptop', device_id: 'device-id-0123456789' },
    ])
  })

  it('asks again without the device id when the backend does not accept it yet', async () => {
    const { post, calls } = script({ status: 400, payload: { code: 400, message: '请求体只能包含' }, retryAfter: 0 }, ok(CREATED))
    const pending = await startAuthorization({ app: APP, origin: 'https://somark.cn', deviceId: 'device-id-0123456789', post })
    expect(pending.verificationCode).toBe('ABCD-EFGH')
    expect(calls.map(call => 'device_id' in call.body)).toEqual([true, false])
  })

  it('does not retry other refusals', async () => {
    const { post, calls } = script({ status: 403, payload: { code: 403, message: '客户端不可用' }, retryAfter: 0 })
    await expect(
      startAuthorization({ app: APP, origin: 'https://somark.cn', deviceId: 'device-id-0123456789', post }),
    ).rejects.toThrow(BrowserAuthError)
    expect(calls).toHaveLength(1)
  })

  it('keeps the device code out of JSON', async () => {
    const pending = await startAuthorization({ app: APP, origin: 'https://somark.cn', post: script(ok(CREATED)).post })
    expect(JSON.stringify(pending)).not.toContain('secret-device-code')
    expect(pending.tokenRequest()).toEqual({ client_id: 'test-cli', device_code: 'secret-device-code' })
  })

  it('shows the backend message when the request is refused', async () => {
    const { post } = script({ status: 400, payload: { code: 400, message: '客户端不可用' }, retryAfter: 0 })
    await expect(startAuthorization({ app: APP, origin: 'https://somark.cn', post })).rejects.toThrow(
      '授权服务返回异常 (HTTP 400: 客户端不可用)',
    )
  })

  it('refuses an approval page on another host', async () => {
    const { post } = script(ok({ ...CREATED, verification_uri: 'https://evil.example/authorize' }))
    await expect(startAuthorization({ app: APP, origin: 'https://somark.cn', post })).rejects.toThrow(BrowserAuthError)
  })

  it('waits through pending, rate limits and outages', async () => {
    const { draft, slept } = await approve(
      ok({ status: 'pending' }),
      { status: 429, payload: {}, retryAfter: 9 },
      { status: 0, payload: {}, retryAfter: 0 },
      { status: 503, payload: {}, retryAfter: 0 },
      ok(APPROVED),
    )
    expect(slept).toEqual([5, 9, 5, 5])
    expect(draft).toMatchObject({
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      sessionId: 7,
      projectId: 'prj_1',
      projectName: '项目',
      baseUrl: 'https://somark.cn/api/v1',
    })
  })

  it.each([
    [refused(403, 'access_denied'), '授权被取消，请重新登录'],
    [refused(410, 'expired_token'), '授权已过期，请重新登录'],
    [refused(409, 'consumed'), '授权已失效，请重新登录'],
    [refused(404, 'not_found'), '授权请求无效，请重新登录'],
  ])('stops with a message', async (reply, message) => {
    await expect(approve(reply)).rejects.toThrow(message)
  })

  it('refuses an API key in place of a session', async () => {
    await expect(approve(ok({ status: 'approved', api_key: 'sk-legacy' }))).rejects.toThrow('当前站点尚未开通项目授权')
  })

  it('refuses tokens without an explicit approval, naming fields and no values', async () => {
    const { status: _status, ...withoutStatus } = APPROVED
    const error = await approve(ok(withoutStatus)).catch((err: Error) => err)
    expect((error as Error).message).toContain('fields: access_token,')
    expect((error as Error).message).not.toContain('access-1')
  })

  it.each(['http://somark.cn/api/v1', 'https://evil.example/api/v1', 'https://somark.cn.evil.example/api/v1', 'http://127.0.0.1/api/v1'])(
    'refuses the API address %s',
    async baseUrl => {
      await expect(approve(ok({ ...APPROVED, base_url: baseUrl }))).rejects.toThrow(BrowserAuthError)
    },
  )

  it('stops when the caller gives up', async () => {
    const pending = await startAuthorization({ app: APP, origin: 'https://somark.cn', post: script(ok(CREATED)).post })
    const controller = new AbortController()
    const waiting = waitForApproval(pending, { post: async () => ok({ status: 'pending' }), signal: controller.signal })
    controller.abort()
    await expect(waiting).rejects.toThrow('授权被取消')
  })
})

describe('sites', () => {
  it('limits SOMARK_AUTH_ORIGIN to https, or http on loopback', () => {
    for (const [value, origin] of [
      ['https://sit.example', 'https://sit.example'],
      ['http://127.0.0.1:4869/', 'http://127.0.0.1:4869'],
      ['http://localhost:4869', 'http://localhost:4869'],
      ['http://[::1]:4869', 'http://[::1]:4869'],
    ]) {
      vi.stubEnv('SOMARK_AUTH_ORIGIN', value)
      expect(resolveAuthOrigin('cn')).toBe(origin)
    }
    for (const value of ['http://sit.example', 'ftp://somark.cn', 'not a url', 'http://127.0.0.1.evil.example']) {
      vi.stubEnv('SOMARK_AUTH_ORIGIN', value)
      expect(() => resolveAuthOrigin('cn')).toThrow(BrowserAuthError)
    }
    vi.stubEnv('SOMARK_AUTH_ORIGIN', '')
    expect(resolveAuthOrigin('ai')).toBe('https://somark.ai')
  })

  it('recognizes only official https hosts', () => {
    expect(isOfficialApiUrl('https://somark.cn/api/v1')).toBe(true)
    expect(isOfficialApiUrl('https://www.somark.ai/api/v1')).toBe(true)
    for (const url of ['http://somark.cn', 'https://somark.cn:8443', 'https://somark.cn@evil.example', 'https://evil.example']) {
      expect(isOfficialApiUrl(url)).toBe(false)
    }
  })

  it('allows a plain http approval page only between loopback addresses', () => {
    expect(isTrustedVerificationUri('http://127.0.0.1:1/a', 'http://127.0.0.1:2')).toBe(true)
    expect(isTrustedVerificationUri('http://somark.cn/a', 'https://somark.cn')).toBe(false)
    expect(isTrustedVerificationUri('javascript:alert(1)', 'https://somark.cn')).toBe(false)
  })

  it('compares scheme, host and port', () => {
    expect(sameOrigin('https://somark.cn/api/v1', 'https://SOMARK.cn:443/other')).toBe(true)
    expect(sameOrigin('http://somark.cn', 'https://somark.cn')).toBe(false)
    expect(sameOrigin('https://somark.cn', 'https://somark.cn:8443')).toBe(false)
    expect(sameOrigin('', 'https://somark.cn')).toBe(false)
  })
})

describe('locale and device label', () => {
  it('picks the language from the environment, then the system', () => {
    expect(detectLanguage({ SOMARK_LANG: 'en', LANG: 'zh_CN.UTF-8' })).toBe('en')
    expect(detectLanguage({ LC_ALL: 'C.UTF-8', LANG: 'zh_CN.UTF-8' })).toBe('zh')
    expect(detectLanguage({ LANGUAGE: 'de:zh' })).toBe('en')
    expect(detectLanguage({}, () => 'en-US')).toBe('en')
    expect(detectLanguage({}, () => undefined)).toBe('zh')
  })

  it('cleans the label and falls back in order', () => {
    expect(cleanDeviceLabel(' a\u0000b\u007f​\n')).toBe('ab')
    expect(Array.from(cleanDeviceLabel('机'.repeat(80))!)).toHaveLength(64)
    expect(deviceLabel(undefined, 'saved')).toBe('saved')
    vi.stubEnv('SOMARK_DEVICE_LABEL', 'from-env')
    expect(deviceLabel(undefined, 'saved')).toBe('from-env')
    expect(deviceLabel('typed', 'saved')).toBe('typed')
    vi.stubEnv('SOMARK_DEVICE_LABEL', '')
    expect(deviceLabel()).toBe(cleanDeviceLabel(os.hostname()))
  })
})

class MemoryKeyring {
  entries = new Map<string, string>()
  broken = false
  getPassword(service: string, user: string): string | null {
    this.check()
    return this.entries.get(`${service}/${user}`) ?? null
  }
  setPassword(service: string, user: string, password: string): void {
    this.check()
    this.entries.set(`${service}/${user}`, password)
  }
  deletePassword(service: string, user: string): void {
    this.check()
    this.entries.delete(`${service}/${user}`)
  }
  private check(): void {
    if (this.broken) throw new Error('locked')
  }
}

function session(changes: Partial<Session> = {}): Session {
  const now = nowSeconds()
  return {
    site: 'cn',
    clientId: 'test-cli',
    sessionId: 7,
    accountLabel: '账号',
    projectId: 'prj_1',
    projectName: '项目',
    baseUrl: 'https://somark.cn/api/v1',
    accessToken: 'access-1',
    refreshToken: 'refresh-1',
    accessExpiresAt: now + 900,
    sessionExpiresAt: now + 86400,
    configuredAt: now,
    ...changes,
  }
}

const DRAFT: SessionDraft = {
  accessToken: 'access-9',
  refreshToken: 'refresh-9',
  expiresIn: 900,
  sessionExpiresAt: '',
  sessionId: 9,
  accountLabel: '账号',
  projectId: 'prj_9',
  projectName: '新项目',
  baseUrl: 'https://somark.cn/api/v1',
}

describe('session storage', () => {
  it('round-trips and rejects damaged records', () => {
    const original = session()
    expect(loadSession(dumpSession(original))).toEqual(original)
    expect(dumpSession(original)).toContain('项目')
    expect(loadSession('not json')).toBeUndefined()
    const { access_token: _token, ...missing } = JSON.parse(dumpSession(original))
    expect(loadSession(JSON.stringify(missing))).toBeUndefined()
  })

  it('reads the expiry as UTC and falls back to 30 days', () => {
    expect(sessionExpiry('2026-01-01T00:00:00')).toBe(Date.UTC(2026, 0, 1) / 1000)
    expect(sessionExpiry('2026-01-01T08:00:00+08:00')).toBe(Date.UTC(2026, 0, 1) / 1000)
    expect(sessionExpiry('soon', 1000)).toBe(1000 + 30 * 24 * 3600)
  })

  it('turns every credential-store failure into SessionStoreError', () => {
    const keyring = new MemoryKeyring()
    keyring.broken = true
    const store = new SessionStore('test-app', keyring)
    expect(() => store.load('cn', 'test-cli')).toThrow(SessionStoreError)
    expect(() => store.save(session())).toThrow('系统凭据库不可用: locked')
    expect(() => store.delete('cn', 'test-cli')).toThrow(SessionStoreError)
  })
})

describe('SessionManager', () => {
  let dir: string
  let keyring: MemoryKeyring

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'somark-auth-'))
    keyring = new MemoryKeyring()
  })

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true })
  })

  const manager = (post: PostJson = script().post): SessionManager =>
    new SessionManager(APP, { dir, post, openStore: async app => new SessionStore(app.service, keyring) })

  const save = (value: Session): void => {
    new SessionStore('test-app', keyring).save(value)
    manager().state.update(state => {
      state.sessions = { 'test-cli': value.site }
    })
  }

  it('keeps tokens out of every file', async () => {
    await manager().complete(DRAFT, 'cn')
    const files = fs.readdirSync(dir).map(name => fs.readFileSync(path.join(dir, name), 'utf-8')).join('\n')
    expect(files).toContain('test-cli')
    expect(files).not.toContain('access-9')
    expect(files).not.toContain('refresh-9')
    expect((await manager().load())?.accessToken).toBe('access-9')
  })

  it('revokes the session a login replaces', async () => {
    save(session())
    const { post, calls } = script(ok({}))
    const result = await manager(post).complete(DRAFT, 'cn')
    expect(result.previousRevoked).toBe(true)
    expect(calls).toEqual([
      {
        url: 'https://somark.cn/api/v2/integration_auth/revoke',
        body: { client_id: 'test-cli', refresh_token: 'refresh-1' },
      },
    ])
  })

  it('does not revoke a session the server replaced in place', async () => {
    save(session({ sessionId: DRAFT.sessionId }))
    const result = await manager(script().post).complete(DRAFT, 'cn')
    expect(result.previousRevoked).toBe(true)
    expect((await manager().load())?.accessToken).toBe('access-9')
  })

  it('revokes a session of the other site even when the ids match', async () => {
    save(session({ site: 'ai', sessionId: DRAFT.sessionId }))
    const { post, calls } = script(ok({}))
    await manager(post).complete(DRAFT, 'cn')
    expect(calls.map(call => call.url)).toEqual(['https://somark.ai/api/v2/integration_auth/revoke'])
  })

  it('makes a device id once and keeps it', () => {
    const first = manager().state.deviceId()
    expect(first).toMatch(/^[A-Za-z0-9_-]{16,64}$/)
    expect(manager().state.deviceId()).toBe(first)
  })

  it('reports a login it cannot save and keeps the old session', async () => {
    save(session())
    const store = new SessionStore('test-app', keyring)
    vi.spyOn(keyring, 'setPassword').mockImplementation(() => {
      throw new Error('full')
    })
    await expect(manager().complete(DRAFT, 'cn')).rejects.toThrow(SessionStoreError)
    expect(store.load('cn', 'test-cli')?.accessToken).toBe('access-1')
  })

  it('ignores a session past its 30 days', async () => {
    save(session({ sessionExpiresAt: nowSeconds() - 1 }))
    expect(await manager().load()).toBeUndefined()
  })

  it('uses a fresh token as it is and renews one about to expire', async () => {
    save(session())
    expect(await manager().accessToken(session())).toBe('access-1')

    save(session({ accessExpiresAt: nowSeconds() + 10 }))
    const { post, calls } = script(ok({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 900 }))
    expect(await manager(post).accessToken(session())).toBe('access-2')
    expect(calls[0]).toEqual({
      url: 'https://somark.cn/api/v2/integration_auth/refresh',
      body: { client_id: 'test-cli', refresh_token: 'refresh-1' },
    })
    expect((await manager().load())?.refreshToken).toBe('refresh-2')
  })

  it('rotates the refresh token once for concurrent requests', async () => {
    save(session({ accessExpiresAt: 0 }))
    const { post, calls } = script(ok({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 900 }))
    const shared = manager(post)
    const tokens = await Promise.all([1, 2, 3].map(() => shared.accessToken(session())))
    expect(tokens).toEqual(['access-2', 'access-2', 'access-2'])
    expect(calls).toHaveLength(1)
  })

  it('does not renew again when another request already replaced the rejected token', async () => {
    save(session({ accessToken: 'access-2', refreshToken: 'refresh-2' }))
    const { post, calls } = script()
    await manager(post).recover(session(), 'access-1')
    expect(calls).toHaveLength(0)
  })

  it('retries a refresh conflict once', async () => {
    save(session({ accessExpiresAt: 0 }))
    const { post } = script(
      refused(409, 'refresh_conflict'),
      ok({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 900 }),
    )
    expect(await manager(post).accessToken(session())).toBe('access-2')
  })

  it.each([0, 429, 500, 503])('keeps the session on a temporary failure (%s)', async status => {
    save(session({ accessExpiresAt: 0 }))
    const { post } = script({ status, payload: {}, retryAfter: 0 })
    await expect(manager(post).accessToken(session())).rejects.toThrow(AuthUnavailableError)
    expect(await manager().load()).toBeDefined()
  })

  it.each([
    [401, 'session_revoked', '已被撤销'],
    [401, 'refresh_token_reused', '刷新令牌被重复使用'],
    [401, 'session_expired', '已到期'],
    [403, 'project_unavailable', '项目已不可用'],
    [404, 'unknown', '应用授权已失效'],
  ])('forgets a session that cannot be renewed (%s %s)', async (status, reason, message) => {
    save(session({ accessExpiresAt: 0 }))
    const { post } = script(refused(status, reason))
    const error = await manager(post).accessToken(session()).catch((err: Error) => err)
    expect(error).toBeInstanceOf(SessionExpiredError)
    expect((error as Error).message).toContain(message)
    expect(await manager().load()).toBeUndefined()
  })

  it('keeps the session when the application is disabled', async () => {
    save(session({ accessExpiresAt: 0 }))
    const { post } = script(refused(401, 'client_disabled'))
    await expect(manager(post).accessToken(session())).rejects.toThrow('已被停用')
    expect(await manager().load()).toBeDefined()
  })

  it('does not use a session another process logged out of', async () => {
    const held = session()
    save(held)
    await manager(script(ok({})).post).logout()
    await expect(manager().accessToken(held)).rejects.toThrow(SessionExpiredError)
  })

  it('logs out locally even when the server does not confirm', async () => {
    save(session())
    const result = await manager(script({ status: 0, payload: {}, retryAfter: 0 }).post).logout()
    expect(result).toEqual({ hadSession: true, revoked: false, removed: true })
    expect(keyring.entries.size).toBe(0)
    expect(await manager().load()).toBeUndefined()
  })

  it('remembers when an API key value was first seen', () => {
    const { state } = manager()
    expect(state.seenAt('env', 'sk-a', 100)).toBe(100)
    expect(state.seenAt('env', 'sk-a', 200)).toBe(100)
    expect(state.seenAt('env', 'sk-b', 300)).toBe(300)
    state.markKey('env', 'sk-b', 400)
    expect(state.seenAt('env', 'sk-b', 500)).toBe(400)
    expect(fs.readFileSync(path.join(dir, 'test-app.json'), 'utf-8')).not.toContain('sk-')
  })
})

describe('credential choice', () => {
  const key = (at: number) => ({ value: 'sk-1234567890', source: 'env' as const, at })

  it('uses the newer configuration and reports the other one', () => {
    const mine = session({ configuredAt: 100 })
    const newer = chooseCredential(mine, key(200))
    expect(newer.use).toBe('api_key')
    expect(requestNotice(APP, newer)).toContain('本机另有应用授权（项目 项目）')
    const older = chooseCredential(mine, key(100))
    expect(older.use).toBe('session')
    expect(requestNotice(APP, older)).toContain('sk-1...7890')
  })

  it('lets an explicit key win', () => {
    expect(chooseCredential(session(), { value: 'sk-x', source: 'option' }).use).toBe('api_key')
  })

  it('works with one credential or none', () => {
    expect(chooseCredential(session(), undefined).use).toBe('session')
    expect(chooseCredential(undefined, key(1)).use).toBe('api_key')
    expect(chooseCredential(undefined, undefined).use).toBe('none')
  })
})

describe('withLock', () => {
  let file: string

  beforeEach(() => {
    file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'somark-lock-')), 'a.lock')
  })

  afterEach(() => {
    fs.rmSync(path.dirname(file), { recursive: true, force: true })
  })

  it('runs one action at a time and cleans up', async () => {
    let running = 0
    let most = 0
    const action = async (): Promise<void> => {
      most = Math.max(most, ++running)
      await new Promise(resolve => setTimeout(resolve, 5))
      running -= 1
    }
    await Promise.all([withLock(file, action), withLock(file, action).catch(() => undefined), withLock(file, action)])
    expect(most).toBe(1)
    expect(fs.existsSync(file)).toBe(false)
  })

  it('releases after a failure', async () => {
    await expect(withLock(file, async () => { throw new Error('boom') })).rejects.toThrow('boom')
    await expect(withLock(file, async () => 'fine')).resolves.toBe('fine')
  })

  it('takes over from a dead process but waits for a live one', async () => {
    fs.writeFileSync(file, JSON.stringify({ pid: 2 ** 30, host: os.hostname(), nonce: 'x' }))
    await expect(withLock(file, async () => 'taken')).resolves.toBe('taken')
    fs.writeFileSync(file, JSON.stringify({ pid: process.ppid, host: os.hostname(), nonce: 'x' }))
    await expect(withLock(file, async () => 'taken', 120)).rejects.toThrow(AuthUnavailableError)
  })
})
