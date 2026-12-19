import { describe, it, expect, vi } from 'vitest'
import { UsageClient } from '../src/resources/usage'
import { HttpClient } from '../src/http'
import { AuthenticationError } from '../src/errors'

function createMockHttp(apiKey: string | undefined, baseUrl = 'https://somark.cn/api/v1'): HttpClient {
  return {
    getApiKey: () => apiKey,
    hasSession: () => false,
    getBaseUrl: () => baseUrl,
    getRequestBlocked: () => undefined,
    getPrivateBaseUrl: () => undefined,
    post: vi.fn(),
  } as unknown as HttpClient
}

describe('UsageClient', () => {
  it('throws AuthenticationError without apiKey', async () => {
    const http = createMockHttp(undefined)
    const resource = new UsageClient(http)
    await expect(resource.get()).rejects.toThrow(AuthenticationError)
  })

  it('needs a credential even where parsing goes without one', async () => {
    for (const base of ['https://free-oxr.somark.cn/api/v1', 'https://private.example/api/v1']) {
      const http = createMockHttp(undefined, base)
      await expect(new UsageClient(http).get()).rejects.toThrow('An API key or application authorization is required for usage queries.')
      expect(http.post).not.toHaveBeenCalled()
    }
  })

  it('returns Usage object', async () => {
    const http = createMockHttp('sk-test')
    ;(http.post as ReturnType<typeof vi.fn>).mockResolvedValue({
      code: 0, message: '',
      data: {
        remaining_paid_pages: 104410,
        remaining_free_pages_today: 295,
        remaining_free_pages_this_month: 578,
        dashboard_url: 'https://somark.cn/workbench',
      }
    })
    const resource = new UsageClient(http)
    const usage = await resource.get()
    expect(usage.remainingPaidPages).toBe(104410)
    expect(usage.remainingFreePagesToday).toBe(295)
    expect(usage.remainingFreePagesThisMonth).toBe(578)
  })

  it('sends the filters and reads usage per project', async () => {
    const http = createMockHttp('sk-test')
    const post = http.post as ReturnType<typeof vi.fn>
    post.mockResolvedValue({
      code: 0, message: '',
      data: {
        daily_free_limit: 500,
        usage: {
          range: { start_date: null, end_date: '2026-12-10' },
          consumed_total_pages: 163,
          projects: [
            { project_id: 'prj_60', project_name: '合同解析', consumed_pages: 63 },
            { project_id: null, project_name: null, consumed_pages: 100 },
          ],
        },
      },
    })
    const usage = await new UsageClient(http).get({ projectId: 'prj_60', endDate: '2026-12-10' })
    expect(post).toHaveBeenCalledWith('/usage', { project_id: 'prj_60', end_date: '2026-12-10' })
    expect(usage.dailyFreeLimit).toBe(500)
    expect(usage.monthlyFreeLimit).toBeNull()
    expect(usage.usage?.range).toEqual({ startDate: null, endDate: '2026-12-10' })
    expect(usage.usage?.projects[1]).toEqual({ projectId: null, projectName: '', totalPages: 100 })
  })

  it('has no usage block when the server sends none', async () => {
    const http = createMockHttp('sk-test')
    ;(http.post as ReturnType<typeof vi.fn>).mockResolvedValue({ code: 0, data: {} })
    expect((await new UsageClient(http).get()).usage).toBeNull()
  })

  it('emits API warnings from the resource layer', async () => {
    const http = createMockHttp('sk-test')
    ;(http.post as ReturnType<typeof vi.fn>).mockResolvedValue({
      code: 0, message: '',
      warnings: ['usage warning'],
      data: {
        remaining_paid_pages: 104410,
        remaining_free_pages_today: 295,
        remaining_free_pages_this_month: 578,
        dashboard_url: 'https://somark.cn/workbench',
      }
    })
    const resource = new UsageClient(http)
    const spy = vi.spyOn(process, 'emitWarning').mockImplementation(() => undefined)
    try {
      const usage = await resource.get()
      expect(usage.warnings).toEqual(['usage warning'])
      expect(spy).toHaveBeenCalledWith('usage warning', { type: 'SoMarkWarning' })
    } finally {
      spy.mockRestore()
    }
  })
})
