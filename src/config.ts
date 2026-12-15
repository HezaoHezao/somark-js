import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { FileTooLargeError, InvalidParamError, UnsupportedFileError } from './errors.js'

/** The China site (default). The global site is OFFICIAL_REGION_BASE_URLS.ai. */
export const DEFAULT_BASE_URL = 'https://somark.cn/api/v1'
export const OXR_DEFAULT_BASE_URL = 'https://free-oxr.somark.cn/api/v1'
export const OFFICIAL_REGION_BASE_URLS = {
  cn: 'https://somark.cn/api/v1',
  ai: 'https://somark.ai/api/v1',
} as const
export const DEFAULT_TIMEOUT = 60 // seconds
export const DEFAULT_MAX_RETRIES = 2
export const VALID_ACTIVE_MODES = ['auto', 'oxr', 'private'] as const
export type ActiveMode = typeof VALID_ACTIVE_MODES[number]
/** Free-tier (OXR) hard limits. A client-side guard: files are refused, never truncated. */
export const OXR_MAX_FILE_BYTES = 10 * 1024 * 1024
export const OXR_MAX_PAGES = 20
/** The 8 formats of the free tier. Office and the other formats only on auto and private. */
export const OXR_ALLOWED_SUFFIXES = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.bmp', '.tif', '.tiff', '.webp'])
export const CONFIG_FILE = path.join(os.homedir(), '.somark', 'config.toml')
export const VALID_CONFIG_KEYS = [
  'api_key',
  'base_url',
  'timeout',
  'max_retries',
  'private_base_url',
  'private_api_key',
  'active_mode',
] as const

export type ConfigKey = typeof VALID_CONFIG_KEYS[number]
type ConfigSource = 'explicit' | 'env' | 'file' | 'default'
type FileConfig = Partial<Record<ConfigKey, unknown>>

interface ConfigSchemaEntry {
  key: ConfigKey
  /** Empty for file-only keys. */
  envVar: string
  optionKey?: keyof ResolveConfigOptions
  defaultValue: unknown
  parse: (value: unknown) => unknown
  validate: (key: string, value: unknown) => void
  mask: (value: string) => string
  format: (value: unknown) => string
  showWhenUnset: boolean
}

/** Pages of a PDF, or undefined when they cannot be counted. */
export async function pdfPageCount(file: string): Promise<number | undefined> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let pdfium: any
  try {
    pdfium = await import('@hyzyla/pdfium')
  } catch {
    return undefined
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let library: any
  try {
    library = await pdfium.PDFiumLibrary.init()
    const document = await library.loadDocument(fs.readFileSync(file))
    try {
      return document.getPageCount()
    } finally {
      document.destroy()
    }
  } catch {
    return undefined
  } finally {
    library?.destroy()
  }
}

/** Refuse a parse on the free tier when a file is over its limits. Nothing is truncated. */
export async function enforceOxrInputLimits(files: string[]): Promise<void> {
  for (const file of files) {
    if (!fs.existsSync(file)) throw new InvalidParamError(`File not found: ${file}`)
    const suffix = path.extname(file).toLowerCase()
    if (!suffix || !OXR_ALLOWED_SUFFIXES.has(suffix)) {
      throw new UnsupportedFileError(
        `OXR free tier does not support '${suffix || '(no suffix)'}'. ` +
          'Run: somark login  (or somark login --url <private-base> for a private deployment).',
        1104,
      )
    }
    const size = fs.statSync(file).size
    if (size > OXR_MAX_FILE_BYTES) {
      const mb = size / (1024 * 1024)
      throw new FileTooLargeError(
        `OXR free tier limit is 10 MB / 20 pages; file is ${mb.toFixed(2)} MB. ` +
          'Refuse to parse (will not truncate). Run: somark login',
        1132,
      )
    }
    if (suffix === '.pdf') {
      const pages = await pdfPageCount(file)
      if (pages === undefined) {
        throw new FileTooLargeError(
          'OXR free tier limit is 10 MB / 20 pages; could not confirm the PDF page count. ' +
            'Refuse to parse. Run: somark login',
          1132,
        )
      }
      if (pages > OXR_MAX_PAGES) {
        throw new FileTooLargeError(
          `OXR free tier limit is 10 MB / 20 pages; PDF has ${pages} pages. ` +
            'Refuse to parse (will not truncate). Run: somark login',
          1132,
        )
      }
    }
  }
}

function parseOptionalString(value: unknown): string | undefined {
  return value === undefined || value === null ? undefined : String(value)
}

function parseActiveMode(value: unknown): string | undefined {
  const text = parseOptionalString(value)
  return text === 'api' ? 'auto' : text
}

function parseString(value: unknown): string {
  return String(value)
}

function parseNumber(value: unknown): number {
  return Number(value)
}

function parseInteger(value: unknown): number {
  return Number.parseInt(String(value), 10)
}

function validateAny(_key: string, _value: unknown): void {
  // No-op validator for keys that only need type parsing today.
}

function validateBaseUrl(key: string, value: unknown): void {
  if (value !== undefined && value !== null && !/^https?:\/\//i.test(String(value))) {
    throw new Error(`Invalid ${key} "${value}". Must start with http:// or https://`)
  }
}

function validateActiveMode(key: string, value: unknown): void {
  if (value === undefined || value === null || value === '') return
  if (!(VALID_ACTIVE_MODES as readonly string[]).includes(String(value))) {
    throw new Error(`Invalid ${key} "${value}". Must be one of: ${VALID_ACTIVE_MODES.join(', ')}`)
  }
}

function maskIdentity(value: string): string {
  return value
}

function maskApiKey(value: string): string {
  return value.length > 8 ? `${value.slice(0, 4)}...${value.slice(-4)}` : '***'
}

function formatValue(value: unknown): string {
  return String(value)
}

const CONFIG_SCHEMA = [
  {
    key: 'api_key',
    envVar: 'SOMARK_API_KEY',
    optionKey: 'apiKey',
    defaultValue: undefined,
    parse: parseOptionalString,
    validate: validateAny,
    mask: maskApiKey,
    format: formatValue,
    showWhenUnset: false,
  },
  {
    key: 'base_url',
    envVar: 'SOMARK_BASE_URL',
    optionKey: 'baseUrl',
    defaultValue: DEFAULT_BASE_URL,
    parse: parseString,
    validate: validateBaseUrl,
    mask: maskIdentity,
    format: formatValue,
    showWhenUnset: true,
  },
  {
    key: 'timeout',
    envVar: 'SOMARK_TIMEOUT',
    optionKey: 'timeout',
    defaultValue: DEFAULT_TIMEOUT,
    parse: parseNumber,
    validate: validateAny,
    mask: maskIdentity,
    format: formatValue,
    showWhenUnset: true,
  },
  {
    key: 'max_retries',
    envVar: 'SOMARK_MAX_RETRIES',
    optionKey: 'maxRetries',
    defaultValue: DEFAULT_MAX_RETRIES,
    parse: parseInteger,
    validate: validateAny,
    mask: maskIdentity,
    format: formatValue,
    showWhenUnset: true,
  },
  {
    key: 'private_base_url',
    envVar: 'SOMARK_PRIVATE_BASE_URL',
    defaultValue: undefined,
    parse: parseOptionalString,
    validate: validateBaseUrl,
    mask: maskIdentity,
    format: formatValue,
    showWhenUnset: false,
  },
  {
    key: 'private_api_key',
    envVar: 'SOMARK_PRIVATE_API_KEY',
    defaultValue: undefined,
    parse: parseOptionalString,
    validate: validateAny,
    mask: maskApiKey,
    format: formatValue,
    showWhenUnset: false,
  },
  {
    // File only. The tier changes through `somark use`, not an environment variable.
    key: 'active_mode',
    envVar: '',
    defaultValue: undefined,
    parse: parseActiveMode,
    validate: validateActiveMode,
    mask: maskIdentity,
    format: formatValue,
    showWhenUnset: false,
  },
] satisfies readonly ConfigSchemaEntry[]

const CONFIG_SCHEMA_BY_KEY = new Map<ConfigKey, ConfigSchemaEntry>(
  CONFIG_SCHEMA.map((entry) => [entry.key, entry])
)

function stripTomlComment(line: string): string {
  let quote: '"' | "'" | undefined
  let escaping = false
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i]
    if (quote === '"') {
      if (escaping) {
        escaping = false
      } else if (char === '\\') {
        escaping = true
      } else if (char === quote) {
        quote = undefined
      }
    } else if (quote === "'") {
      if (char === quote) quote = undefined
    } else if (char === '"' || char === "'") {
      quote = char
    } else if (char === '#') {
      return line.slice(0, i)
    }
  }
  return line
}

function parseTomlValue(rawValue: string): unknown {
  const value = stripTomlComment(rawValue).trim()
  if (value.startsWith('"') && value.endsWith('"')) {
    return JSON.parse(value)
  }
  if (value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1)
  }
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(value)) {
    return Number(value)
  }
  return value
}

function loadTomlConfig(): FileConfig {
  if (!fs.existsSync(CONFIG_FILE)) return {}
  try {
    const content = fs.readFileSync(CONFIG_FILE, 'utf-8')
    const result: FileConfig = {}
    for (const line of content.split('\n')) {
      const trimmed = stripTomlComment(line).trim()
      if (!trimmed || trimmed.startsWith('[')) continue
      const separatorIndex = trimmed.indexOf('=')
      if (separatorIndex === -1) continue

      const key = trimmed.slice(0, separatorIndex).trim()
      if (!VALID_CONFIG_KEYS.includes(key as ConfigKey)) continue

      result[key as ConfigKey] = parseTomlValue(trimmed.slice(separatorIndex + 1))
    }
    return result
  } catch {
    return {}
  }
}

export interface ResolvedConfig {
  apiKey: string | undefined
  /** Empty when the request is blocked. */
  baseUrl: string
  timeout: number
  maxRetries: number
  activeMode: ActiveMode
  /** Why no request may be sent, when it may not. */
  requestBlocked: string | undefined
  privateBaseUrl: string | undefined
}

export interface ResolveConfigOptions {
  apiKey?: string
  baseUrl?: string
  timeout?: number
  maxRetries?: number
}

function hasFileValue(file: FileConfig, key: ConfigKey): boolean {
  const value = file[key]
  return value !== undefined && value !== null && value !== ''
}

function resolveSchemaEntry(
  entry: ConfigSchemaEntry,
  opts: ResolveConfigOptions,
  file: FileConfig
): { value: unknown, source: ConfigSource } {
  let rawValue: unknown
  let source: ConfigSource

  if (entry.optionKey && opts[entry.optionKey] !== undefined) {
    rawValue = opts[entry.optionKey]
    source = 'explicit'
  } else if (entry.key === 'private_api_key' && Object.hasOwn(file, 'private_api_key')) {
    // A stored empty string means the user cleared the key; the environment must not restore it.
    rawValue = file.private_api_key
    source = 'file'
  } else if (entry.envVar && process.env[entry.envVar]) {
    rawValue = process.env[entry.envVar]
    source = 'env'
  } else if (entry.key === 'base_url' && process.env.SOMARK_API_BASE_URL) {
    rawValue = process.env.SOMARK_API_BASE_URL
    source = 'env'
  } else if (hasFileValue(file, entry.key)) {
    rawValue = file[entry.key]
    source = 'file'
  } else {
    rawValue = entry.defaultValue
    source = 'default'
  }

  const value = entry.parse(rawValue)
  entry.validate(entry.key, value)
  return { value, source }
}

type ResolvedSchema = Record<ConfigKey, { value: unknown, source: ConfigSource }>

function resolveSchema(opts: ResolveConfigOptions = {}, file: FileConfig = loadTomlConfig()): ResolvedSchema {
  return Object.fromEntries(
    CONFIG_SCHEMA.map((entry) => [entry.key, resolveSchemaEntry(entry, opts, file)])
  ) as ResolvedSchema
}

function blank(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  const text = String(value).trim()
  return text || undefined
}

function stripSlashes(url: string): string {
  return url.replace(/\/+$/, '')
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

const OFFICIAL_API_HOSTS = new Set([
  'somark.cn',
  'www.somark.cn',
  'somark.ai',
  'www.somark.ai',
  'somark.tech',
  'www.somark.tech',
])

export function isOxrEndpoint(url: string | undefined): boolean {
  return stripSlashes(url ?? '') === stripSlashes(OXR_DEFAULT_BASE_URL)
}

export function isOfficialApiHost(url: string | undefined): boolean {
  const text = String(url ?? '').trim()
  return text.startsWith('https://') && OFFICIAL_API_HOSTS.has(hostOf(text))
}

function plaintextOfficial(url: string | undefined): boolean {
  const text = String(url ?? '').trim()
  return Boolean(text) && OFFICIAL_API_HOSTS.has(hostOf(text)) && !text.startsWith('https://')
}

export type Destination = 'official' | 'oxr' | 'private'

/** official, oxr or private. Empty and non-http values are rejected. */
export function classifyDestination(url: string): Destination {
  const text = String(url ?? '').trim()
  if (!text.startsWith('http://') && !text.startsWith('https://')) {
    throw new Error(`Invalid base url "${url}". Must start with http:// or https://`)
  }
  if (isOxrEndpoint(text)) return 'oxr'
  if (OFFICIAL_API_HOSTS.has(hostOf(text))) {
    if (!text.startsWith('https://')) throw new Error(`Official API host must use https://: "${url}"`)
    return 'official'
  }
  return 'private'
}

function kindOrUndefined(url: string): Destination | undefined {
  try {
    return classifyDestination(url)
  } catch {
    return undefined
  }
}

/** Going without a key is valid only for the free tier or a host outside SoMark. */
export function allowsMissingApiKey(baseUrl: string | undefined, _privateBaseUrl?: string): boolean {
  const base = (baseUrl ?? '').trim()
  if (!base) return false
  if (isOxrEndpoint(base)) return true
  return !isOfficialApiHost(base)
}

export const AUTO_LOGIN_HINT = 'active_mode=auto requires an API key and official base_url. Run: somark login'
export const OFFICIAL_HTTPS_HINT = 'official host must use https://'
export const PRIVATE_URL_HINT = 'active_mode=private requires private_base_url. Run: somark login --url <private-base>'

function sameUrl(left: string | undefined, right: string | undefined): boolean {
  return stripSlashes(left ?? '') === stripSlashes(right ?? '')
}

/** The tier picks the destination. A key never changes the host by itself. */
function applyActiveMode(
  resolved: ResolvedSchema,
  file: FileConfig,
  explicitApiKey: boolean,
  explicitBaseUrl: boolean,
): ResolvedConfig {
  const value = (key: ConfigKey): unknown => resolved[key].value
  const source = (key: ConfigKey): ConfigSource => resolved[key].source
  const fileMode = source('active_mode') === 'file' ? (value('active_mode') as string | undefined) : undefined
  const fileBase = blank(file.base_url)
  let baseUrl = value('base_url') as string | undefined
  let baseSource = source('base_url')
  if (fileBase && !explicitBaseUrl && baseSource === 'env') {
    baseUrl = fileBase
    baseSource = 'file'
  }
  const chosenKey = explicitApiKey ? blank(value('api_key')) : undefined
  const privateUrl = blank(value('private_base_url'))
  const privateKey = blank(value('private_api_key'))
  const result = (mode: string, base: string, apiKey: string | undefined, requestBlocked?: string): ResolvedConfig => ({
    apiKey,
    baseUrl: base,
    timeout: value('timeout') as number,
    maxRetries: value('max_retries') as number,
    activeMode: mode as ActiveMode,
    requestBlocked,
    privateBaseUrl: value('private_base_url') as string | undefined,
  })

  if (explicitBaseUrl) {
    const url = String(baseUrl ?? '')
    const kind = classifyDestination(url)
    const mode = fileMode || (kind === 'private' ? 'private' : 'auto')
    const target = stripSlashes(url)
    if (kind === 'oxr') return result(mode, OXR_DEFAULT_BASE_URL, undefined)
    if (kind === 'official') {
      if (explicitApiKey) return result(mode, target, chosenKey)
      let savedKey = blank(file.api_key)
      if (savedKey === undefined && source('api_key') === 'env') savedKey = blank(value('api_key'))
      const savedOfficial = fileBase && kindOrUndefined(fileBase) === 'official' ? fileBase : undefined
      if (savedOfficial && sameUrl(savedOfficial, url) && savedKey) return result(mode, target, savedKey)
      return result(mode, target, undefined, AUTO_LOGIN_HINT)
    }
    if (explicitApiKey) return result(mode, target, chosenKey)
    if (privateUrl && sameUrl(privateUrl, url)) return result(mode, target, privateKey)
    return result(mode, target, undefined)
  }

  if (fileMode === 'oxr') return result('oxr', OXR_DEFAULT_BASE_URL, undefined)

  const legacyPrivate = fileMode === undefined && Boolean(fileBase) && kindOrUndefined(fileBase!) === 'private'
  if (fileMode === 'private' || legacyPrivate) {
    if (legacyPrivate && !privateUrl) {
      return result('private', stripSlashes(fileBase!), explicitApiKey ? chosenKey : privateKey)
    }
    if (!privateUrl) return result('private', '', undefined, PRIVATE_URL_HINT)
    if (plaintextOfficial(privateUrl)) return result('private', '', undefined, OFFICIAL_HTTPS_HINT)
    return result('private', privateUrl, explicitApiKey ? chosenKey : privateKey)
  }

  let baseValue = baseSource === 'file' || baseSource === 'env' ? blank(baseUrl) : undefined
  const apiKeySource = source('api_key')
  const key = explicitApiKey
    ? chosenKey
    : (apiKeySource === 'file' || apiKeySource === 'env' || apiKeySource === 'explicit' ? blank(value('api_key')) : undefined)
  if (!baseValue && key) baseValue = DEFAULT_BASE_URL
  if (baseValue && key && kindOrUndefined(baseValue) === 'official') return result('auto', stripSlashes(baseValue), key)
  if (fileMode === undefined && baseSource === 'env' && baseValue && key && kindOrUndefined(baseValue) === 'private') {
    return result('auto', stripSlashes(baseValue), key)
  }
  return result('auto', '', undefined, plaintextOfficial(baseValue) ? OFFICIAL_HTTPS_HINT : AUTO_LOGIN_HINT)
}

export function resolveConfig(opts: ResolveConfigOptions = {}): ResolvedConfig {
  const file = loadTomlConfig()
  return applyActiveMode(resolveSchema(opts, file), file, opts.apiKey !== undefined, opts.baseUrl !== undefined)
}

export function hasOfficialApiKey(): boolean {
  if (process.env.SOMARK_API_KEY) return true
  return Boolean(loadTomlConfig().api_key)
}

/**
 * The official tier can use an API key: one is set, and the saved host is official or unset (the default
 * official one). A browser login is not an API key: the CLI checks the saved session separately.
 */
export function hasOfficialCredentials(): boolean {
  const file = loadTomlConfig()
  const base = blank(file.base_url)
  if (base && kindOrUndefined(base) !== 'official') return false
  if (blank(file.api_key)) return true
  return Boolean(blank(process.env.SOMARK_API_KEY))
}

/** Ready when a private address is set. An official host still needs a key. */
export function hasPrivateCredentials(): boolean {
  const file = loadTomlConfig()
  const url = blank(process.env.SOMARK_PRIVATE_BASE_URL || file.private_base_url)
  if (!url) return false
  if (isOfficialApiHost(url)) {
    if (Object.hasOwn(file, 'private_api_key')) return Boolean(blank(file.private_api_key))
    return Boolean(blank(process.env.SOMARK_PRIVATE_API_KEY))
  }
  return true
}

export interface ModeReadiness {
  activeMode: ActiveMode
  auto: { ready: boolean, baseUrl: string }
  oxr: { ready: boolean, baseUrl: string }
  private: { ready: boolean, baseUrl: string | undefined }
}

export function getModeReadiness(): ModeReadiness {
  const cfg = resolveConfig()
  const file = loadTomlConfig()
  let apiBase = blank(file.base_url) ?? ''
  if (apiBase && isOxrEndpoint(apiBase)) apiBase = ''
  return {
    activeMode: cfg.activeMode,
    auto: { ready: hasOfficialCredentials(), baseUrl: apiBase || '(not set)' },
    oxr: { ready: true, baseUrl: OXR_DEFAULT_BASE_URL },
    private: {
      ready: hasPrivateCredentials(),
      baseUrl: file.private_base_url === undefined ? undefined : String(file.private_base_url),
    },
  }
}

export function saveConfig(values: Record<string, string>): void {
  for (const key of Object.keys(values)) {
    const entry = CONFIG_SCHEMA_BY_KEY.get(key as ConfigKey)
    if (!entry) {
      throw new Error(`Unknown config key "${key}". Valid keys: ${VALID_CONFIG_KEYS.join(', ')}`)
    }
    const parsedValue = entry.parse(values[key])
    entry.validate(key, parsedValue)
  }
  updateConfigFile(values)
}

/** Remove values from the config file. */
export function clearConfig(...keys: ConfigKey[]): void {
  if (!fs.existsSync(CONFIG_FILE)) return
  updateConfigFile(Object.fromEntries(keys.map(key => [key, undefined])))
}

function keyOfLine(line: string): string | undefined {
  const trimmed = stripTomlComment(line).trim()
  const separatorIndex = trimmed.indexOf('=')
  if (!trimmed || trimmed.startsWith('[') || separatorIndex === -1) return undefined
  return trimmed.slice(0, separatorIndex).trim()
}

/** Change only the given keys. The file is shared with the Python CLI, so every other line stays as it is. */
function updateConfigFile(changes: Record<string, string | undefined>): void {
  const existing = fs.existsSync(CONFIG_FILE) ? fs.readFileSync(CONFIG_FILE, 'utf-8') : ''
  const pending = new Map(Object.entries(changes))
  const lines: string[] = []
  for (const line of existing.replace(/\s+$/, '').split(/\r?\n/)) {
    const key = keyOfLine(line)
    if (key === undefined || !Object.hasOwn(changes, key)) {
      lines.push(line)
      continue
    }
    const value = pending.get(key)
    pending.delete(key)
    if (value !== undefined) lines.push(`${key} = ${JSON.stringify(value)}`)
  }
  const added = [...pending].flatMap(([key, value]) => value === undefined ? [] : [`${key} = ${JSON.stringify(value)}`])
  const firstSection = lines.findIndex(line => stripTomlComment(line).trim().startsWith('['))
  lines.splice(firstSection === -1 ? lines.length : firstSection, 0, ...added)

  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true })
  fs.writeFileSync(CONFIG_FILE, lines.filter((line, index) => index > 0 || line !== '').join('\n') + '\n', 'utf-8')
  try {
    fs.chmodSync(CONFIG_FILE, 0o600)
  } catch {
    // Best effort on platforms/filesystems that do not support POSIX modes.
  }
}

export function getConfigValue(key: string): string | undefined {
  const value = loadTomlConfig()[key as ConfigKey]
  return value === undefined ? undefined : String(value)
}

export function maskConfigValue(key: string, value: string): string {
  return CONFIG_SCHEMA_BY_KEY.get(key as ConfigKey)?.mask(value) ?? value
}

export function listConfig(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(loadTomlConfig()).map(([key, value]) => [key, String(value)])
  )
}

export type ResolvedConfigSource = Exclude<ConfigSource, 'explicit'>

export interface ResolvedConfigEntry {
  value: string
  source: ResolvedConfigSource
}

export function listResolvedConfig(): Record<string, ResolvedConfigEntry> {
  const result: Record<string, ResolvedConfigEntry> = {}
  const resolved = resolveSchema()

  for (const entry of CONFIG_SCHEMA) {
    const { value, source } = resolved[entry.key]
    if (value === undefined && !entry.showWhenUnset) continue
    result[entry.key] = { value: entry.format(value), source: source as ResolvedConfigSource }
  }

  return result
}
