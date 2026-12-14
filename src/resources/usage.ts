import { HttpClient } from '../http.js'
import { Usage } from '../models.js'
import { AuthenticationError } from '../errors.js'
import { emitWarnings } from '../warnings.js'

/** Filters for the pages used. The remaining pages are always the whole account's. */
export interface UsageQuery {
  projectId?: string
  startDate?: string
  endDate?: string
}

export class UsageClient {
  private _http: HttpClient

  constructor(http: HttpClient) {
    this._http = http
  }

  async get(query: UsageQuery = {}): Promise<Usage> {
    if (!this._http.getApiKey() && !this._http.hasSession()) {
      throw new AuthenticationError('No credential for usage queries. Run `somark login`, or pass an API key (apiKey or SOMARK_API_KEY).')
    }
    const form: Record<string, string> = {}
    if (query.projectId) form.project_id = query.projectId
    if (query.startDate) form.start_date = query.startDate
    if (query.endDate) form.end_date = query.endDate
    const result = await this._http.post('/usage', form)
    const usage = Usage.fromApi(result)
    emitWarnings(usage.warnings)
    return usage
  }
}
