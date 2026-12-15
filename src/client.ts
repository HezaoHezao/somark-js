import { DEFAULT_BASE_URL, resolveConfig } from './config.js'
import { HttpClient, type SessionCredential } from './http.js'
import { DocumentParser } from './resources/parser.js'
import { UsageClient } from './resources/usage.js'
import { PDFProcessor } from './resources/pdf.js'
import { SoMarkDownPreview } from './resources/preview.js'

export interface SoMarkOptions {
  apiKey?: string
  baseUrl?: string
  timeout?: number
  maxRetries?: number
}

export class SoMark {
  parser: DocumentParser
  usage: UsageClient
  pdf: PDFProcessor
  preview: SoMarkDownPreview
  private _http: HttpClient

  /**
   * @param session Internal: the CLI's browser-authorized session. SDK callers authenticate with an API key.
   */
  constructor(opts: SoMarkOptions = {}, session?: SessionCredential) {
    const cfg = resolveConfig(opts)
    this._http = new HttpClient({
      apiKey: session ? undefined : cfg.apiKey,
      session,
      baseUrl: cfg.baseUrl || (cfg.requestBlocked ? '' : DEFAULT_BASE_URL),
      timeout: cfg.timeout,
      maxRetries: cfg.maxRetries,
      requestBlocked: cfg.requestBlocked,
      privateBaseUrl: cfg.privateBaseUrl,
      activeMode: cfg.activeMode,
    })
    this.parser = new DocumentParser(this._http)
    this.usage = new UsageClient(this._http)
    this.pdf = new PDFProcessor()
    this.preview = new SoMarkDownPreview()
  }

  toString(): string {
    const key = this._http.getApiKey()
    const masked = key && key.length > 8 ? `${key.slice(0, 4)}...${key.slice(-4)}` : (key ? 'set' : 'not set')
    return `SoMark(apiKey=${masked})`
  }
}
