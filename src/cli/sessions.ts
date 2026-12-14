/** The CLI's browser-authorized session. */
import type { AuthApp } from '../auth/app.js'
import { SessionManager } from '../auth/session-manager.js'

const DISPLAY_NAMES: Record<string, AuthApp['displayName']> = {
  'somark-cli-js': { zh: 'SoMark CLI (Node.js)', en: 'SoMark CLI (Node.js)' },
  'somark-cli-py': { zh: 'SoMark CLI (Python)', en: 'SoMark CLI (Python)' },
  'somark-cli': { zh: 'SoMark CLI', en: 'SoMark CLI' },
  'somark-workbuddy-cli': { zh: 'SoMark 文档解析（WorkBuddy）', en: 'SoMark Document Parsing (WorkBuddy)' },
  'somark-doubao-cli': { zh: 'SoMark 文档解析（豆包）', en: 'SoMark Document Parsing (Doubao)' },
}

/**
 * The client id is the one registered in the backend's integration_clients. Connectors that ship this
 * CLI under their own name set SOMARK_CLIENT_ID to their registered client.
 */
export function cliApp(clientId = process.env.SOMARK_CLIENT_ID?.trim() || 'somark-cli-js'): AuthApp {
  return {
    service: 'somark-js',
    clientId,
    displayName: DISPLAY_NAMES[clientId] ?? { zh: clientId, en: clientId },
    loginAgain: { zh: '请重新运行 somark login', en: 'Run somark login again.' },
    useApiKey: { zh: '请使用 somark login --api-key', en: 'Use somark login --api-key instead.' },
  }
}

export function cliSessions(): SessionManager {
  return new SessionManager(cliApp())
}
