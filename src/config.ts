import * as crypto from 'crypto'
import * as fs from 'fs'
import * as path from 'path'
import * as os from 'os'
import { FileTooLargeError, InvalidParamError, UnsupportedFileError } from './errors.js'

/** The China site (default). The global site is OFFICIAL_REGION_BASE_URLS.ai. */
export const DEFAULT_BASE_URL = 'https://somark.cn/api/v1'
/** The free tier (OXR) of each site. */
export const OXR_BASE_URLS = {
  cn: 'https://free-oxr.somark.cn/api/v1',
  ai: 'https://free-oxr.somark.ai/api/v1',
} as const
export const OXR_DEFAULT_BASE_URL = OXR_BASE_URLS.cn
export const OFFICIAL_REGION_BASE_URLS = {
  cn: 'https://somark.cn/api/v1',
  ai: 'https://somark.ai/api/v1',
} as const
export const DEFAULT_TIMEOUT = 60 // seconds
export const DEFAULT_MAX_RETRIES = 2
/** The tiers. The address decides which one is in use: there is no setting for it. */
export const VALID_ACTIVE_MODES = ['api', 'oxr', 'private'] as const
export type ActiveMode = typeof VALID_ACTIVE_MODES[number]
/** Free-tier (OXR) hard limits. A client-side guard: files are refused, never truncated. */
export const OXR_MAX_FILE_BYTES = 10 * 1024 * 1024
export const OXR_MAX_PAGES = 20
/** The 8 formats of the free tier. Office and the other formats only on api and private. */
export const OXR_ALLOWED_SUFFIXES = new Set(['.pdf', '.png', '.jpg', '.jpeg', '.bmp', '.tif', '.tiff', '.webp'])
export const CONFIG_FILE = path.join(os.homedir(), '.somark', 'config.toml')
export const VALID_CONFIG_KEYS = [
  'api_key',
  'base_url',
  'timeout',
  'max_retries',
] as const
/** Tier fields written by earlier development builds. Only base_url and api_key remain; switching and logout remove these. */
export const LEGACY_TIER_KEYS = ['active_mode', 'private_base_url', 'private_api_key'] as const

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
  /** Decided by the address: none or official is auto, the free tier's is oxr, any other is private. */
  activeMode: ActiveMode
  /** Why no request may be sent, when it may not. */
  requestBlocked: string | undefined
  /** Where apiKey comes from. */
  apiKeySource: 'explicit' | 'env' | 'file' | undefined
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
  return (Object.values(OXR_BASE_URLS) as string[]).includes(stripSlashes(String(url ?? '').trim()))
}

export function oxrBaseUrl(site: string | undefined): string {
  return site === 'ai' ? OXR_BASE_URLS.ai : OXR_BASE_URLS.cn
}

export function isOfficialApiHost(url: string | undefined): boolean {
  const text = String(url ?? '').trim()
  return text.startsWith('https://') && OFFICIAL_API_HOSTS.has(hostOf(text))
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
export function allowsMissingApiKey(baseUrl: string | undefined): boolean {
  const base = (baseUrl ?? '').trim()
  if (!base) return false
  if (isOxrEndpoint(base)) return true
  return !isOfficialApiHost(base)
}

export const AUTO_LOGIN_HINT = 'The official SoMark API needs a login or an API key. Run: somark login'
export const OFFICIAL_HTTPS_HINT = 'official host must use https://'

function originOf(url: string): string | undefined {
  try {
    return new URL(url).origin
  } catch {
    return undefined
  }
}

/**
 * Whether the configured key may go with an address given for this call. A key configured without an address goes,
 * as in 0.1.0. One configured with an address goes only to the same place: the same origin, or both official.
 */
function keyFollows(configured: string | undefined, target: string): boolean {
  if (!configured) return true
  if (kindOrUndefined(configured) === 'official' && kindOrUndefined(target) === 'official') return true
  const origin = originOf(configured)
  return origin !== undefined && origin === originOf(target)
}

/** Values recorded at a tier or site switch. Unchanged values are not configuration until the user edits them. */
export const ENV_HOLD_NAMES = ['SOMARK_API_KEY', 'SOMARK_BASE_URL', 'SOMARK_API_BASE_URL'] as const

function holdPath(): string {
  return path.join(path.dirname(CONFIG_FILE), 'env-hold.json')
}

function readHold(): Record<string, string> {
  try {
    const data = JSON.parse(fs.readFileSync(holdPath(), 'utf-8')) as unknown
    if (!data || typeof data !== 'object' || Array.isArray(data)) return {}
    return Object.fromEntries(Object.entries(data).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
  } catch {
    return {}
  }
}

function writeHold(data: Record<string, string>): void {
  const file = holdPath()
  if (Object.keys(data).length === 0) {
    fs.rmSync(file, { force: true })
    return
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(data), { encoding: 'utf-8', mode: 0o600 })
}

function digest(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf-8').digest('hex')
}

/** Ignore the current values of these environment variables until the user changes them. */
export function holdEnv(names: readonly string[] = ENV_HOLD_NAMES): void {
  const current = readHold()
  for (const name of names) {
    const raw = process.env[name] ?? ''
    if (raw.trim()) current[name] = digest(raw)
    else delete current[name]
  }
  writeHold(current)
}

/** The environment variable, or undefined when a tier/site switch froze this exact value. Unsetting it lifts the freeze. */
export function envValue(name: string): string | undefined {
  const raw = process.env[name] ?? ''
  const text = raw.trim()
  const held = readHold()
  const known = held[name]
  if (known === undefined) return text || undefined
  if (text && known === digest(raw)) return undefined
  delete held[name]
  writeHold(held)
  return text || undefined
}

export function heldEnvNames(): string[] {
  return ENV_HOLD_NAMES.filter(name => {
    const raw = process.env[name] ?? ''
    return raw.trim() !== '' && envValue(name) === undefined
  })
}

/** The configured address and key, field by field as in 0.1.0: the environment over the config file. */
function configuredPair(file: FileConfig): { url?: string, key?: string, source?: 'env' | 'file' } {
  const url = envValue('SOMARK_BASE_URL') ?? envValue('SOMARK_API_BASE_URL') ?? blank(file.base_url)
  const envKey = envValue('SOMARK_API_KEY')
  if (envKey) return { url, key: envKey, source: 'env' }
  const fileKey = blank(file.api_key)
  return { url, key: fileKey, source: fileKey ? 'file' : undefined }
}

/**
 * One address and one key; the address decides the tier. The configured pair works as in 0.1.0. An address given
 * for this call (--base-url, new SoMark({ baseUrl })) takes the configured key unless that key was configured with
 * another address: a key set next to the official API does not follow to a private deployment, nor the reverse.
 */
function applyPair(resolved: ResolvedSchema, file: FileConfig, explicitApiKey: boolean, explicitBaseUrl: boolean): ResolvedConfig {
  const value = (key: ConfigKey): unknown => resolved[key].value
  const configured = configuredPair(file)
  const explicitKey = explicitApiKey ? blank(value('api_key')) : undefined
  let url: string | undefined
  let key: string | undefined
  let keySource: ResolvedConfig['apiKeySource']
  if (explicitBaseUrl) {
    url = stripSlashes(String(value('base_url') ?? '').trim())
    classifyDestination(url) // Not http(s), or an official host over http: an error.
    key = explicitApiKey ? explicitKey : keyFollows(configured.url, url) ? configured.key : undefined
  } else {
    url = configured.url ? stripSlashes(configured.url) : undefined
    key = explicitApiKey ? explicitKey : configured.key
  }
  keySource = key ? (explicitApiKey ? 'explicit' : configured.source) : undefined
  const result = (mode: ActiveMode, base: string, apiKey: string | undefined, requestBlocked?: string): ResolvedConfig => ({
    apiKey,
    baseUrl: base,
    timeout: value('timeout') as number,
    maxRetries: value('max_retries') as number,
    activeMode: mode,
    requestBlocked,
    apiKeySource: apiKey ? keySource : undefined,
  })

  const kind = url ? kindOrUndefined(url) : 'official'
  if (kind === 'oxr') return result('oxr', url!, undefined)
  if (kind === 'private') return result('private', url!, key)
  // A configured official address over http: nothing is sent, and no key.
  if (kind === undefined) return result('api', '', undefined, OFFICIAL_HTTPS_HINT)
  if (key) return result('api', url ?? DEFAULT_BASE_URL, key)
  // No key: only the login can be used. It brings its own address unless this call gave one.
  return result('api', explicitBaseUrl ? url! : '', undefined, AUTO_LOGIN_HINT)
}

export function resolveConfig(opts: ResolveConfigOptions = {}): ResolvedConfig {
  const file = loadTomlConfig()
  return applyPair(resolveSchema(opts, file), file, opts.apiKey !== undefined, opts.baseUrl !== undefined)
}

/** The configured pair is the official API's, and it has a key. */
export function hasOfficialCredentials(): boolean {
  const { url, key } = configuredPair(loadTomlConfig())
  return Boolean(key) && (!url || kindOrUndefined(url) === 'official')
}

/** Replace the address and the key: both go from the config file first, then the new ones are written. */
export function writePair(baseUrl: string | undefined, apiKey?: string): void {
  const changes: Record<string, string | undefined> = { api_key: undefined, base_url: undefined }
  for (const key of LEGACY_TIER_KEYS) changes[key] = undefined
  if (baseUrl) changes.base_url = baseUrl
  if (apiKey) changes.api_key = apiKey
  if (!fs.existsSync(CONFIG_FILE) && !baseUrl && !apiKey) return
  updateConfigFile(changes)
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
export function clearConfig(...keys: Array<ConfigKey | typeof LEGACY_TIER_KEYS[number]>): void {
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
