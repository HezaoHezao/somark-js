import { randomUUID } from 'crypto'
import * as fs from 'fs'
import * as path from 'path'
import { allowsMissingApiKey, enforceOxrInputLimits, isOxrEndpoint } from '../config.js'
import { HttpClient } from '../http.js'
import { ParseResponse, ExtractConfig, ElementFormats, Task } from '../models.js'
export { Task } from '../models.js'
import { AuthenticationError, ParseFailedError } from '../errors.js'
import { collectApiWarnings, emitWarnings } from '../warnings.js'
import {
  attachWarnings,
  buildParseData,
  ensureFilesExist,
  resolveFileInputs,
  runLimited,
} from './parse-core.js'

export interface ParseOptions {
  file: string | string[]
  formats?: string[]
  elementFormats?: ElementFormats
  extractConfig?: ExtractConfig
  fileList?: boolean
}

/** Statuses of a task that is still running, or done but returned without its result. */
const UNFINISHED_STATUSES = new Set(['waiting', 'queuing', 'processing', 'converting', 'success'])
const FOLLOW_MIN_TIMEOUT_SECONDS = 120

/**
 * A retried /parse/sync can hit the task its first attempt created. The API then answers with that task's
 * snapshot (code 0, no result) instead of waiting. Returns the task to follow.
 */
function unfinishedTaskId(result: Record<string, unknown>): string | undefined {
  const data = result.data as Record<string, unknown> | undefined
  if (!data || (data.result !== undefined && data.result !== null)) return undefined
  const status = String(data.status ?? '').trim().toLowerCase()
  const taskId = data.task_id
  if (typeof taskId !== 'string' || !taskId) return undefined
  if (status === 'failed') throw new ParseFailedError(`Task ${taskId} failed`)
  return UNFINISHED_STATUSES.has(status) ? taskId : undefined
}

/** The free tier's limits apply only when this request goes to the free tier. */
async function enforceOxrForHttp(http: HttpClient, files: string[]): Promise<void> {
  if (isOxrEndpoint(http.getBaseUrl())) await enforceOxrInputLimits(files)
}

export function requireParserCredentials(http: HttpClient): void {
  if (http.hasSession()) return
  const blocked = http.getRequestBlocked()
  if (blocked) throw new AuthenticationError(blocked)
  if (http.getApiKey()) return
  const base = http.getBaseUrl()
  if (allowsMissingApiKey(base, http.getPrivateBaseUrl())) return
  if (!base.trim()) {
    throw new AuthenticationError('active_mode=private requires private_base_url. Run: somark login --url <private-base>')
  }
  throw new AuthenticationError('api_key is required for parser operations.')
}

export class DocumentParser {
  private _http: HttpClient

  constructor(http: HttpClient) {
    this._http = http
  }

  private checkApiKey(): void {
    requireParserCredentials(this._http)
  }

  private async pollTask(taskId: string): Promise<Record<string, unknown>> {
    this.checkApiKey()
    const data = await this._http.post('/parse/async_check', { task_id: taskId })
    emitWarnings(collectApiWarnings(data))
    return data
  }

  task(taskId: string): Task {
    return new Task(taskId, id => this.pollTask(id))
  }

  private async parseOne(opts: Omit<ParseOptions, 'file' | 'fileList'> & { file: string }): Promise<ParseResponse> {
    this.checkApiKey()
    const data = buildParseData({ formats: opts.formats ?? ['md'], elementFormats: opts.elementFormats, extractConfig: opts.extractConfig })
    const buffer = fs.readFileSync(opts.file)
    const fileName = path.basename(opts.file)
    const upload = { name: fileName, buffer, mimeType: 'application/octet-stream' }
    const result = await this._http.post('/parse/sync', data, upload, { 'Idempotency-Key': randomUUID() })
    const taskId = unfinishedTaskId(result)
    let response: ParseResponse
    if (taskId) {
      response = await this.task(taskId).wait({
        timeout: Math.max(this._http.timeoutSeconds || 0, FOLLOW_MIN_TIMEOUT_SECONDS),
      })
    } else {
      response = ParseResponse.fromApi(result)
      emitWarnings(response.warnings)
    }
    response.sourceFileName = fileName
    return response
  }

  async parse(opts: ParseOptions & { file: string; fileList?: false }): Promise<ParseResponse>
  async parse(opts: ParseOptions & { file: string[] }): Promise<ParseResponse[]>
  async parse(opts: ParseOptions & { fileList: true }): Promise<ParseResponse[]>
  async parse(opts: ParseOptions): Promise<ParseResponse | ParseResponse[]> {
    this.checkApiKey()
    const { files, isBatch } = resolveFileInputs(opts.file, opts.fileList)
    ensureFilesExist(files)
    await enforceOxrForHttp(this._http, files)
    const { results: responses, warnings } = await runLimited(files, file => this.parseOne({ ...opts, file }))
    if (isBatch) {
      emitWarnings(warnings)
      attachWarnings(responses, warnings)
    }
    return isBatch ? responses : responses[0]
  }

  private async createOne(opts: Omit<ParseOptions, 'file' | 'fileList'> & { file: string }): Promise<Task> {
    this.checkApiKey()
    const data = buildParseData({ formats: opts.formats ?? ['md'], elementFormats: opts.elementFormats, extractConfig: opts.extractConfig })
    const buffer = fs.readFileSync(opts.file)
    const fileName = path.basename(opts.file)
    const upload = { name: fileName, buffer, mimeType: 'application/octet-stream' }
    const result = await this._http.post('/parse/async', data, upload, { 'Idempotency-Key': randomUUID() })
    const taskId = ((result.data as Record<string, unknown>)?.task_id as string) ?? ''
    const warnings = collectApiWarnings(result)
    emitWarnings(warnings)
    return new Task(taskId, id => this.pollTask(id), warnings)
  }

  async create(opts: ParseOptions & { file: string; fileList?: false }): Promise<Task>
  async create(opts: ParseOptions & { file: string[] }): Promise<Task[]>
  async create(opts: ParseOptions & { fileList: true }): Promise<Task[]>
  async create(opts: ParseOptions): Promise<Task | Task[]> {
    this.checkApiKey()
    const { files, isBatch } = resolveFileInputs(opts.file, opts.fileList)
    ensureFilesExist(files)
    await enforceOxrForHttp(this._http, files)
    const { results: tasks, warnings } = await runLimited(files, file => this.createOne({ ...opts, file }))
    if (isBatch) {
      emitWarnings(warnings)
      attachWarnings(tasks, warnings)
    }
    return isBatch ? tasks : tasks[0]
  }
}
