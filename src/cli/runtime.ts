/** Which credential a command uses. Shared by every command that calls the API. */
import type { Command } from 'commander'
import {
  chooseCredential,
  requestNotice,
  sessionBlockedNotice,
  type ApiKey,
  type Credentials,
} from '../auth/credential-choice.js'
import { AuthUnavailableError, SessionExpiredError, SessionStoreError } from '../auth/errors.js'
import type { SessionManager } from '../auth/session-manager.js'
import { nowSeconds, type Session } from '../auth/session.js'
import { sameOrigin } from '../auth/sites.js'
import { SoMark } from '../client.js'
import { getConfigValue, resolveConfig, type ResolvedConfig } from '../config.js'
import { AuthenticationError, ConnectionError } from '../errors.js'
import { cliSessions } from './sessions.js'

export interface GlobalOptions {
  apiKey?: string
  baseUrl?: string
  timeout?: number
}

export function globalOptions(cmd: Command): GlobalOptions {
  const opts = cmd.optsWithGlobals()
  return {
    apiKey: opts.apiKey as string | undefined,
    baseUrl: opts.baseUrl as string | undefined,
    timeout: opts.timeout ? Number(opts.timeout) : undefined,
  }
}

/** The API key on this machine, with the time it was configured. */
export function configuredApiKey(sessions: SessionManager): ApiKey | undefined {
  const env = process.env.SOMARK_API_KEY?.trim()
  if (env) return { value: env, source: 'env', at: sessions.state.seenAt('env', env, nowSeconds()) }
  const file = getConfigValue('api_key')?.trim()
  if (file) return { value: file, source: 'file', at: sessions.state.seenAt('file', file, nowSeconds()) }
  return undefined
}

/**
 * The two official credentials on this machine, and the one a request uses. Only the auto tier uses them:
 * the free tier takes none, a private deployment only its own key.
 */
export async function gatherCredentials(
  opts: GlobalOptions = {},
  sessions: SessionManager = cliSessions(),
): Promise<Credentials> {
  let cfg: ResolvedConfig | undefined
  try {
    cfg = resolveConfig({ apiKey: opts.apiKey, baseUrl: opts.baseUrl })
  } catch {
    cfg = undefined
  }
  if (cfg && cfg.activeMode !== 'api') return { use: 'none' }
  // The key and the address are a pair: resolveConfig decided whether this address takes the configured key.
  const source = cfg?.apiKeySource
  const configured: ApiKey | undefined =
    cfg?.apiKey && (source === 'env' || source === 'file')
      ? { value: cfg.apiKey, source, at: sessions.state.seenAt(source, cfg.apiKey, nowSeconds()) }
      : undefined
  const key: ApiKey | undefined = opts.apiKey
    ? { value: opts.apiKey, source: 'option' }
    : cfg
      ? configured
      : configuredApiKey(sessions)
  const session = opts.apiKey ? undefined : await sessions.load()
  return chooseCredential(session, key)
}

/** The session token goes only to the API origin the login returned (same scheme, host and port; the path may differ). */
export function sessionAccepts(baseUrl: string | undefined, session: Session): boolean {
  return !baseUrl || sameOrigin(baseUrl, session.baseUrl)
}

/** A client holding exactly one credential. Notices go to stderr: stdout carries the parse result. */
export async function makeClient(cmd: Command): Promise<SoMark> {
  const opts = globalOptions(cmd)
  const sessions = cliSessions()
  const credentials = await gatherCredentials(opts, sessions)
  const { session } = credentials
  if (opts.baseUrl && credentials.use !== 'session') {
    // This address is not the official tier's (a private deployment, the free tier): the login does not go there either.
    const saved = await sessions.load()
    if (saved && !sessionAccepts(opts.baseUrl, saved)) console.error(sessionBlockedNotice(saved, `--base-url ${opts.baseUrl}`))
  }
  if (credentials.use === 'session' && session && !sessionAccepts(opts.baseUrl, session)) {
    // --base-url names another host: the token never goes there. This request goes without the session,
    // and resolveConfig decides its credential (no official key to a host outside SoMark).
    console.error(sessionBlockedNotice(session, `--base-url ${opts.baseUrl}`))
    return new SoMark(opts)
  }
  const notice = requestNotice(sessions.app, credentials)
  if (notice) console.error(notice)

  if (credentials.use !== 'session' || !session) return new SoMark(opts)
  return new SoMark(
    { baseUrl: opts.baseUrl ?? session.baseUrl, timeout: opts.timeout },
    {
      accessToken: () => sessions.accessToken(session),
      recover: rejected => sessions.recover(session, rejected),
      expiredMessage: () => sessions.expiredMessage(),
    },
  )
}

/** Exit code 2: the credential or the connection needs attention, not the document. */
export function isCredentialOrConnectionError(err: unknown): boolean {
  return (
    err instanceof AuthenticationError ||
    err instanceof ConnectionError ||
    err instanceof SessionExpiredError ||
    err instanceof SessionStoreError ||
    err instanceof AuthUnavailableError
  )
}
