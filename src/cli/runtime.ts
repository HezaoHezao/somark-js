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
import { nowSeconds } from '../auth/session.js'
import { sameOrigin } from '../auth/sites.js'
import { SoMark } from '../client.js'
import { getConfigValue } from '../config.js'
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

export interface MachineCredentials extends Credentials {
  /** The configured API address that keeps the session from being used, if any. */
  blockedBy?: string
}

/**
 * The credentials on this machine and the one a request uses. The session is only for the API origin the
 * login returned: an address configured for another host takes it out of the choice.
 */
export async function gatherCredentials(
  opts: GlobalOptions = {},
  sessions: SessionManager = cliSessions(),
): Promise<MachineCredentials> {
  const key: ApiKey | undefined = opts.apiKey
    ? { value: opts.apiKey, source: 'option' }
    : configuredApiKey(sessions)
  const session = opts.apiKey ? undefined : await sessions.load()
  const chosen = chooseCredential(session, key)
  const target = configuredBaseUrl(opts)
  if (chosen.use !== 'session' || !session || !target || sameOrigin(target, session.baseUrl)) return chosen
  return { ...chosen, use: key ? 'api_key' : 'none', blockedBy: target }
}

function configuredBaseUrl(opts: GlobalOptions): string | undefined {
  return opts.baseUrl ?? (process.env.SOMARK_BASE_URL || getConfigValue('base_url') || undefined)
}

/** A client holding exactly one credential. Notices go to stderr: stdout carries the parse result. */
export async function makeClient(cmd: Command): Promise<SoMark> {
  const opts = globalOptions(cmd)
  const sessions = cliSessions()
  const credentials = await gatherCredentials(opts, sessions)
  const { session } = credentials
  const notice = credentials.blockedBy && session
    ? sessionBlockedNotice(session, credentials.blockedBy)
    : requestNotice(sessions.app, credentials)
  if (notice) console.error(notice)

  if (credentials.use !== 'session' || !session) return new SoMark(opts)
  return new SoMark(
    { baseUrl: configuredBaseUrl(opts) ?? session.baseUrl, timeout: opts.timeout },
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
