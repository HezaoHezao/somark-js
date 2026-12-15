import { reasonHint } from './auth/credential-choice.js'
import { SessionExpiredError } from './auth/errors.js'
import { messageOf, reasonOf } from './auth/request.js'
import { raiseForCode, APIError, ConnectionError, CredentialRejectedError, RequestTimeoutError } from './errors.js'

const RETRY_CODES = new Set([1101, 1124])
const RETRY_HTTP_STATUSES = new Set([500, 502, 503, 504])

/** A browser-authorized session. Supplies the Bearer token that replaces the `api_key` form field. */
export interface SessionCredential {
  accessToken(): Promise<string>
  /** Renew after the API rejected this token. */
  recover(rejected: string): Promise<void>
  expiredMessage(): string
}

export interface HttpClientOptions {
  apiKey: string | undefined
  baseUrl: string
  timeout: number
  maxRetries: number
  /** Takes the place of `apiKey`: a request carries one credential, never both. */
  session?: SessionCredential
  /** Why no request may be sent, when it may not. Ignored with a session. */
  requestBlocked?: string
  privateBaseUrl?: string
  activeMode?: string
}

type FormFields = Record<string, string | string[] | undefined>
type Upload = { name: string; buffer: Buffer; mimeType: string }

export class HttpClient {
  private apiKey: string | undefined
  private baseUrl: string
  private timeoutMs: number
  private maxRetries: number
  private session: SessionCredential | undefined
  private requestBlocked: string | undefined
  private privateBaseUrl: string | undefined
  private activeMode: string | undefined

  constructor(opts: HttpClientOptions) {
    this.apiKey = opts.session ? undefined : opts.apiKey
    this.baseUrl = opts.baseUrl.replace(/\/$/, '')
    this.timeoutMs = opts.timeout * 1000
    this.maxRetries = opts.maxRetries
    this.session = opts.session
    this.requestBlocked = opts.session ? undefined : opts.requestBlocked
    this.privateBaseUrl = opts.privateBaseUrl
    this.activeMode = opts.activeMode
  }

  getApiKey(): string | undefined {
    return this.apiKey
  }

  getBaseUrl(): string {
    return this.baseUrl
  }

  getRequestBlocked(): string | undefined {
    return this.requestBlocked
  }

  getPrivateBaseUrl(): string | undefined {
    return this.privateBaseUrl
  }

  getActiveMode(): string | undefined {
    return this.activeMode
  }

  hasSession(): boolean {
    return this.session !== undefined
  }

  get timeoutSeconds(): number {
    return this.timeoutMs / 1000
  }

  private buildFormData(data: FormFields, file?: Upload): FormData {
    const form = new FormData()
    if (this.apiKey) form.append('api_key', this.apiKey)
    for (const [k, v] of Object.entries(data)) {
      if (v === undefined) continue
      if (Array.isArray(v)) {
        for (const item of v) form.append(k, item)
      } else {
        form.append(k, v)
      }
    }
    if (file) form.append('file', new Blob([file.buffer], { type: file.mimeType }), file.name)
    return form
  }

  private async send(
    path: string,
    data: FormFields,
    file: Upload | undefined,
    headers: Record<string, string>,
    token: string | undefined,
  ): Promise<Response> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    try {
      return await fetch(this.baseUrl + path, {
        method: 'POST',
        body: this.buildFormData(data, file),
        headers: token ? { ...headers, Authorization: `Bearer ${token}` } : headers,
        // The token and the document go only to the authorized address.
        redirect: token ? 'manual' : 'follow',
        signal: controller.signal,
      })
    } finally {
      clearTimeout(timer)
    }
  }

  async post(
    path: string,
    data: FormFields = {},
    file?: Upload,
    headers: Record<string, string> = {},
  ): Promise<Record<string, unknown>> {
    let lastError: Error | undefined
    let recovered = false

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const token = await this.session?.accessToken()
      try {
        const response = await this.send(path, data, file, headers, token)

        if (RETRY_HTTP_STATUSES.has(response.status) && attempt < this.maxRetries) {
          await sleep(Math.pow(2, attempt) * 1000)
          continue
        }

        if (!response.ok) {
          const payload: unknown = await response.json().catch(() => ({}))
          if (this.session && token && response.status === 401 && reasonOf(payload) === 'invalid_token') {
            if (recovered) throw new SessionExpiredError(this.session.expiredMessage())
            recovered = true
            await this.session.recover(token)
            attempt -= 1 // Resending with the renewed token is not a retry.
            continue
          }
          throw httpError(response, payload)
        }

        const result = await readResult(response)
        const code = (result.code as number) ?? -1
        if (code !== 0) {
          if (RETRY_CODES.has(code) && attempt < this.maxRetries) {
            await sleep(Math.pow(2, attempt) * 1000)
            continue
          }
          raiseForCode(code, ((result.message ?? result.msg) as string) || '')
        }
        return result
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          lastError = new RequestTimeoutError('Request timed out')
        } else if (err instanceof TypeError && (err.message.includes('fetch') || err.message === 'terminated')) {
          lastError = new ConnectionError(err.message)
        } else if (err instanceof Error && (err as NodeJS.ErrnoException).code === 'ECONNREFUSED') {
          lastError = new ConnectionError(err.message)
        } else {
          throw err // Don't retry on API logic errors
        }
        if (attempt < this.maxRetries) await sleep(Math.pow(2, attempt) * 1000)
      }
    }
    throw lastError ?? new APIError('Request failed after retries')
  }
}

async function readResult(response: Response): Promise<Record<string, unknown>> {
  try {
    return (await response.json()) as Record<string, unknown>
  } catch (err) {
    if (err instanceof SyntaxError) throw new APIError('The API returned a response that is not JSON', -1, response.status)
    throw err
  }
}

function httpError(response: Response, payload: unknown): Error {
  const { status } = response
  const reason = reasonOf(payload) || undefined
  const detail = (reason && reasonHint(reason)) || messageOf(payload) || (payload as { msg?: string } | undefined)?.msg
  const message = detail || `HTTP ${status}: ${response.statusText}`
  const payloadCode = Number((payload as { code?: unknown } | undefined)?.code ?? NaN)
  const code = Number.isInteger(payloadCode) ? payloadCode : status
  return status === 401 || status === 403
    ? new CredentialRejectedError(message, code, status, reason)
    : new APIError(message, code, status, reason)
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}
