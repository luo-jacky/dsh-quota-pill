/**
 * dsh-quota-pill — DSH 聊天输入栏额度信息 pill（Host 侧）。
 *
 * ## 职责
 *
 * 在 `/api/quota-pill/summary` 上并行拉额度并缓存，供客户端
 * （client.js，conversation.composer.dock 里的 pill）轮询：
 *
 * 1. ZCode 免费 plan（~/.dsh/zcode-start-plan/accounts.db 里 zcode_jwt 形态凭据）
 *    → GET {origin}/api/v1/zcode-plan/billing/balance（需 X-Device-Mid）
 * 2. BigModel Coding Plan（API key 形态凭据 / Config 显式 key）
 *    → GET https://bigmodel.cn/api/monitor/usage/quota/limit（逆向自官网用量页，非官方文档接口）
 * 3. DeepSeek 开放平台（env / Config key）
 *    → GET https://api.deepseek.com/user/balance（官方文档接口）
 * 4. Google Gemini（读 ~/.gemini/oauth_creds.json，Gemini CLI OAuth）
 *    → POST https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota（Code Assist 内部接口）
 *
 * Trae（dsh-connect-trae）、WorkBuddy（dsh-connect-workbuddy）、Grok（dsh-grok-kit）
 * 的额度不走 Host：它们各自在同源 `/plugins/<插件>/...` 路由上用 GUI 会话鉴权，
 * 由 Client 直接同源 fetch（summary 的 pluginSources 只下发开关与区域）。
 *
 * ## 为什么不直接复用 dsh-zcode-startplan 的代码
 *
 * 跨包 import 插件内部模块（lib/upstream.js 等）在宿主沙箱里解析不到
 * （plugin_manager 软链安装，运行目录无 node_modules 链），故这里自包含
 * 一份最小实现（balance 协议抄自 dsh-zcode-startplan 0.5.2 实测结论）。
 *
 * ## 宿主沙箱注意（与 dsh-zcode-startplan 同款约束）
 *
 * - `inject` 只声明「缺了就没意义」的服务（webServer 是可选注入）；
 * - Config 必须是 schemastery 兼容对象（Symbol.for('schemastery') + type + meta），
 *   否则配置行 status=unsupported，插件进不了配置目录；
 * - `ctx.emit` 不可用；本插件定时用全局 setTimeout（Host 侧）/ setInterval（Client 侧），
 *   不依赖 cordis timer 服务（0.4.0 起服务键为 std:timer，调用其 mixin 前须声明 inject）。
 */

import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const name = 'quota-pill'

/* ------------------------------------------------------------------ *
 * 配置
 * ------------------------------------------------------------------ */

const DEFAULT_CONFIG = Object.freeze({
  /** 是否显示 ZCode 免费 plan / BigModel Coding Plan 源。 */
  zcode: true,
  /** 是否显示 DeepSeek 官方账号（桌面端登录的付费账号）充值余额源。 */
  account: true,
  /** 是否显示 DeepSeek 开放平台余额源。 */
  deepseek: true,
  /** DeepSeek API key 的环境变量名（空 = 关闭该来源的 env 通道）。 */
  deepseekApiKeyEnv: 'DEEPSEEK_API_KEY',
  /** DeepSeek API key 字面量（优先于 env；留空 = 不用）。 */
  deepseekApiKey: '',
  /** BigModel Coding Plan API key 字面量（自动发现失败时的兜底）。 */
  bigmodelApiKey: '',
  /** 是否显示 Trae（dsh-connect-trae）额度源；额度由客户端经该插件同源路由读取。 */
  trae: true,
  /** Trae 账号所在区域面板：cn / ai / enterprise。 */
  traeRegion: 'cn',
  /** 是否显示 WorkBuddy（dsh-connect-workbuddy）积分源；额度由客户端经该插件同源路由读取。 */
  workbuddy: true,
  /** WorkBuddy 账号区域：cn / global。 */
  workbuddyRegion: 'cn',
  /** 是否显示 Grok（dsh-grok-kit）额度源；额度由客户端经该插件同源路由读取。 */
  grok: true,
  /** 是否显示 Google Gemini（Antigravity / dsh-agy-link）额度源；额度由客户端经 /plugins/agy-link/status 读取。 */
  agyLink: true,
  /** 是否显示 Gemini App（Task Mode）额度源；额度由客户端经 /plugins/agy-link/gemini-app/status 读取。 */
  geminiApp: true,
  /** 是否显示 Google Gemini 额度源（读 Gemini CLI 的 OAuth 凭据，走 Code Assist retrieveUserQuota）。 */
  gemini: true,
  /** Gemini CLI OAuth 凭据文件路径（留空 = ~/.gemini/oauth_creds.json）。 */
  geminiOauthFile: '',
  /** Gemini Cloud Code 项目 id（留空 = 环境变量或自动 loadCodeAssist 解析）。 */
  geminiProject: '',
  /** Gemini OAuth 客户端 id（自动 refresh_token 换新所需；留空读取环境变量 GEMINI_OAUTH_CLIENT_ID）。 */
  geminiClientId: '',
  /** Gemini OAuth 客户端 secret（留空读取环境变量 GEMINI_OAUTH_CLIENT_SECRET）。 */
  geminiClientSecret: '',
  /** summary 缓存毫秒数（客户端 60s 轮询，缓存 55s 恰好每次轮询最多回源一次）。 */
  cacheMs: 55_000,
})

export function resolveConfig(raw) {
  const src = raw !== null && typeof raw === 'object' ? raw : {}
  const out = { ...DEFAULT_CONFIG, ...src }
  if (typeof out.zcode !== 'boolean') out.zcode = DEFAULT_CONFIG.zcode
  if (typeof out.account !== 'boolean') out.account = DEFAULT_CONFIG.account
  if (typeof out.deepseek !== 'boolean') out.deepseek = DEFAULT_CONFIG.deepseek
  if (typeof out.deepseekApiKeyEnv !== 'string') out.deepseekApiKeyEnv = DEFAULT_CONFIG.deepseekApiKeyEnv
  if (typeof out.deepseekApiKey !== 'string') out.deepseekApiKey = DEFAULT_CONFIG.deepseekApiKey
  if (typeof out.bigmodelApiKey !== 'string') out.bigmodelApiKey = DEFAULT_CONFIG.bigmodelApiKey
  if (typeof out.trae !== 'boolean') out.trae = DEFAULT_CONFIG.trae
  if (typeof out.traeRegion !== 'string' || out.traeRegion.trim() === '') out.traeRegion = DEFAULT_CONFIG.traeRegion
  if (typeof out.workbuddy !== 'boolean') out.workbuddy = DEFAULT_CONFIG.workbuddy
  if (typeof out.workbuddyRegion !== 'string' || out.workbuddyRegion.trim() === '') out.workbuddyRegion = DEFAULT_CONFIG.workbuddyRegion
  if (typeof out.grok !== 'boolean') out.grok = DEFAULT_CONFIG.grok
  if (typeof out.agyLink !== 'boolean') out.agyLink = DEFAULT_CONFIG.agyLink
  if (typeof out.geminiApp !== 'boolean') out.geminiApp = DEFAULT_CONFIG.geminiApp
  if (typeof out.gemini !== 'boolean') out.gemini = DEFAULT_CONFIG.gemini
  if (typeof out.geminiOauthFile !== 'string') out.geminiOauthFile = DEFAULT_CONFIG.geminiOauthFile
  if (typeof out.geminiProject !== 'string') out.geminiProject = DEFAULT_CONFIG.geminiProject
  if (typeof out.geminiClientId !== 'string') out.geminiClientId = DEFAULT_CONFIG.geminiClientId
  if (typeof out.geminiClientSecret !== 'string') out.geminiClientSecret = DEFAULT_CONFIG.geminiClientSecret
  if (!Number.isFinite(out.cacheMs) || out.cacheMs < 5_000) out.cacheMs = DEFAULT_CONFIG.cacheMs
  return out
}

export function validateConfig(value) {
  const out = resolveConfig(value)
  for (const key of ['deepseekApiKeyEnv', 'deepseekApiKey', 'bigmodelApiKey', 'traeRegion', 'workbuddyRegion', 'geminiOauthFile', 'geminiProject', 'geminiClientId', 'geminiClientSecret']) {
    if (typeof out[key] !== 'string') throw new Error(`config.${key} 必须是字符串`)
  }
  if (!Number.isInteger(out.cacheMs) || out.cacheMs < 5_000) {
    throw new Error('config.cacheMs 必须 ≥ 5000（毫秒）')
  }
  return out
}

const SCHEMASTERY = Symbol.for('schemastery')
const schema = (value) => validateConfig(value ?? {})
Object.defineProperty(schema, SCHEMASTERY, { value: true, enumerable: false })
Object.defineProperty(schema, 'type', { value: 'object', enumerable: true })
Object.defineProperty(schema, 'meta', {
  value: { default: {}, ...DEFAULT_CONFIG },
  enumerable: true,
})
Object.defineProperty(schema, '~standard', {
  value: {
    version: 1,
    vendor: 'dsh-quota-pill',
    validate: (value) => {
      try {
        return { value: validateConfig(value ?? {}) }
      } catch (error) {
        return { issues: [{ message: error instanceof Error ? error.message : String(error) }] }
      }
    },
  },
  enumerable: false,
})
export const Config = schema

/* ------------------------------------------------------------------ *
 * 上游协议（最小自包含实现）
 * ------------------------------------------------------------------ */

const ZCODE_ORIGIN_DEFAULT = 'https://zcode.z.ai'
const BIGMODEL_QUOTA_URL = 'https://bigmodel.cn/api/monitor/usage/quota/limit'
const DEEPSEEK_BALANCE_URL = 'https://api.deepseek.com/user/balance'

/** 服务端秒级时间戳 → 毫秒（<1e12 视为秒）。 */
function toEpochMs(value) {
  if (!Number.isFinite(value) || value <= 0) return 0
  return value < 1e12 ? Math.round(value * 1000) : Math.round(value)
}

async function fetchJson(url, headers, timeoutMs = 20_000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, { headers, signal: controller.signal })
    const text = await response.text()
    let parsed = null
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = null
    }
    return { ok: response.ok, status: response.status, parsed, text }
  } finally {
    clearTimeout(timer)
  }
}

/** ZCode billing 请求头（X-Device-Mid 缺则 400 code 3001）。 */
function zcodeHeaders(credential, origin) {
  return {
    'User-Agent': 'ZCode/3.14.3',
    'HTTP-Referer': origin,
    'X-ZCode-App-Version': '3.14.3',
    'X-Release-Channel': 'stable',
    'X-Client-Language': 'zh-CN',
    'X-Client-Timezone': 'Asia/Shanghai',
    'X-Device-Mid': credential.device_mid,
    'X-Platform': 'win32',
    'X-Os-Category': 'windows',
    Authorization: `Bearer ${credential.zcode_jwt}`,
  }
}

/**
 * ZCode 免费 plan 余额（协议抄自 dsh-zcode-startplan 0.5.2 upstream-api.js）。
 * 返回 undefined = 上游不可达/响应不认识（调用方隐藏该源）。
 */
export async function fetchZcodeBalance(credential, origin = ZCODE_ORIGIN_DEFAULT) {
  const response = await fetchJson(`${origin}/api/v1/zcode-plan/billing/balance`, zcodeHeaders(credential, origin), 20_000)
  if (!response.ok || response.parsed === null) return undefined
  const data = response.parsed.data
  if (data === undefined || data === null) return undefined
  if (data.displayMode === 'enterprise') return { enterprise: true }

  const buckets = []
  for (const item of Array.isArray(data.balances) ? data.balances : []) {
    if (typeof item !== 'object' || item === null) continue
    const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
    buckets.push({
      showName: typeof item.show_name === 'string' ? item.show_name : undefined,
      unitType: typeof item.unit_type === 'string' ? item.unit_type : undefined,
      total: num(item.total_units),
      used: num(item.used_units),
      remaining: num(item.remaining_units) ?? num(item.available_units),
      expiresAt: toEpochMs(num(item.expires_at) ?? 0),
    })
  }
  let remaining = 0
  let total = 0
  let expiresAt
  for (const bucket of buckets) {
    const available = bucket.remaining ?? 0
    remaining += available
    total += bucket.total ?? 0
    if (available > 0 && bucket.expiresAt > 0) {
      if (expiresAt === undefined || bucket.expiresAt < expiresAt) expiresAt = bucket.expiresAt
    }
  }
  return {
    enterprise: false,
    kind: 'zcode-free',
    planName: buckets[0]?.showName,
    remaining,
    total,
    expiresAt,
  }
}

/**
 * BigModel Coding Plan 额度（逆向自 bigmodel.cn 官网用量页，非官方文档接口）。
 * unit: 5=5小时, 3=周, 6=月（2026-11 实测）；type TIME_LIMIT=积分桶 / TOKENS_LIMIT=百分比桶。
 */
export async function fetchBigmodelQuota(apiKey) {
  const response = await fetchJson(BIGMODEL_QUOTA_URL, {
    Authorization: `Bearer ${apiKey}`,
    'User-Agent': 'Mozilla/5.0',
  }, 20_000)
  if (!response.ok || response.parsed === null) return undefined
  const body = response.parsed
  if (body.code !== 200 || typeof body.data !== 'object' || body.data === null) return undefined

  const windows = []
  for (const limit of Array.isArray(body.data.limits) ? body.data.limits : []) {
    if (typeof limit !== 'object' || limit === null) continue
    const item = {
      /** 5=5小时 3=周 6=月（实测映射；未知 unit 原样保留）。 */
      unit: limit.unit,
      type: typeof limit.type === 'string' ? limit.type : undefined,
      percentage: typeof limit.percentage === 'number' ? limit.percentage : undefined,
      /**
       * ⚠ 字段语义（2026-11-04 实测）：TIME_LIMIT 行 `usage`=总额度（4000）、
       * `currentValue`=已用（8）、`remaining`=剩余；`number` 是窗口倍数
       * （1/5/1），**不是**总量 —— 不能拿它当分母。
       */
      total: typeof limit.usage === 'number' ? limit.usage : undefined,
      used: typeof limit.currentValue === 'number' ? limit.currentValue : undefined,
      remaining: typeof limit.remaining === 'number' ? limit.remaining : undefined,
      nextResetTime: toEpochMs(typeof limit.nextResetTime === 'number' ? limit.nextResetTime : 0),
    }
    if (item.unit !== undefined || item.type !== undefined) windows.push(item)
  }
  return {
    kind: 'bigmodel-coding-plan',
    level: typeof body.data.level === 'string' ? body.data.level : undefined,
    windows,
  }
}

/** DeepSeek 开放平台余额（官方文档接口）。 */
export async function fetchDeepseekBalance(apiKey) {
  const response = await fetchJson(DEEPSEEK_BALANCE_URL, {
    Authorization: `Bearer ${apiKey}`,
  }, 20_000)
  if (!response.ok || response.parsed === null) return undefined
  const infos = Array.isArray(response.parsed.balance_infos) ? response.parsed.balance_infos : []
  const currencies = infos
    .filter((item) => typeof item === 'object' && item !== null)
    .map((item) => ({
      currency: typeof item.currency === 'string' ? item.currency : undefined,
      total: typeof item.total_balance === 'string' ? Number(item.total_balance) : undefined,
      granted: typeof item.granted_balance === 'string' ? Number(item.granted_balance) : undefined,
      toppedUp: typeof item.topped_up_balance === 'string' ? Number(item.topped_up_balance) : undefined,
    }))
  return {
    kind: 'deepseek',
    isVip: response.parsed.is_vip === true,
    currencies,
  }
}

/* ------------------------------------------------------------------ *
 * Google Gemini 额度（Gemini CLI OAuth → cloudcode-pa retrieveUserQuota）
 * ------------------------------------------------------------------ */

const GEMINI_OAUTH_URL = 'https://oauth2.googleapis.com/token'
const GEMINI_CLOUDCODE_BASE = 'https://cloudcode-pa.googleapis.com'
/**
 * OAuth 客户端的 client id/secret 不随本仓库分发（公共仓库的 secret 扫描会拦截）。
 * 需要自动 refresh_token 换新时，由用户在配置里填 `geminiClientId` / `geminiClientSecret`
 * （或环境变量 GEMINI_OAUTH_CLIENT_ID / GEMINI_OAUTH_CLIENT_SECRET）；
 * 未配置时仍可直接使用 oauth_creds.json 里尚未过期的 access_token。
 */

/** access_token 内存缓存（refresh 后复用，避免每次 summary 刷新都打 token 端点）。 */
let geminiTokenCache = { token: '', expiresAt: 0 }
let geminiProjectCache = { token: '', project: '' }

function geminiOauthFilePath(config) {
  const configured = (config.geminiOauthFile || '').trim()
  return configured.length > 0 ? configured : join(homedir(), '.gemini', 'oauth_creds.json')
}

async function readJsonFile(file) {
  try {
    const fs = await import('node:fs')
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

async function postJson(url, headers, body, timeoutMs = 20_000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    const text = await response.text()
    let parsed = null
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = null
    }
    return { ok: response.ok, status: response.status, parsed, text }
  } finally {
    clearTimeout(timer)
  }
}

async function refreshGeminiAccessToken(refreshToken, clientId, clientSecret) {
  if (typeof clientId !== 'string' || clientId.trim().length === 0) return ''
  if (typeof clientSecret !== 'string' || clientSecret.trim().length === 0) return ''
  const now = Date.now()
  if (geminiTokenCache.token.length > 0 && geminiTokenCache.expiresAt > now + 60_000) {
    return geminiTokenCache.token
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20_000)
  try {
    const form = new URLSearchParams({
      client_id: clientId.trim(),
      client_secret: clientSecret.trim(),
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    })
    const response = await fetch(GEMINI_OAUTH_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      signal: controller.signal,
    })
    const parsed = await response.json().catch(() => null)
    if (!response.ok || parsed === null || typeof parsed.access_token !== 'string') return ''
    const expiresIn = typeof parsed.expires_in === 'number' && Number.isFinite(parsed.expires_in) ? parsed.expires_in : 1800
    geminiTokenCache = { token: parsed.access_token, expiresAt: now + expiresIn * 1000 }
    return geminiTokenCache.token
  } catch {
    return ''
  } finally {
    clearTimeout(timer)
  }
}

/** 读 oauth_creds.json 得到可用 access_token；access_token 过期时用 refresh_token 换新（不落盘）。 */
function geminiClientCredentials(config) {
  return {
    clientId: (config.geminiClientId || '').trim() || (process.env.GEMINI_OAUTH_CLIENT_ID || '').trim(),
    clientSecret: (config.geminiClientSecret || '').trim() || (process.env.GEMINI_OAUTH_CLIENT_SECRET || '').trim(),
  }
}

async function geminiAccessToken(creds, clientId, clientSecret) {
  const now = Date.now()
  if (typeof creds.access_token === 'string' && creds.access_token.length > 0) {
    const expiry = typeof creds.expiry_date === 'number' ? creds.expiry_date : 0
    if (expiry === 0 || expiry > now + 60_000) return creds.access_token
  }
  if (geminiTokenCache.token.length > 0 && geminiTokenCache.expiresAt > now + 60_000) return geminiTokenCache.token
  if (typeof creds.refresh_token === 'string' && creds.refresh_token.length > 0) {
    return refreshGeminiAccessToken(creds.refresh_token, clientId, clientSecret)
  }
  return typeof creds.access_token === 'string' ? creds.access_token : ''
}

async function geminiProjectId(config, accessToken) {
  const configured = (config.geminiProject || '').trim() ||
    (process.env.GOOGLE_CLOUD_PROJECT || '').trim() ||
    (process.env.GOOGLE_CLOUD_PROJECT_ID || '').trim() ||
    (process.env.GOOGLE_CLOUD_QUOTA_PROJECT || '').trim()
  if (configured.length > 0) return configured
  if (geminiProjectCache.token === accessToken && geminiProjectCache.project.length > 0) {
    return geminiProjectCache.project
  }
  const response = await postJson(
    `${GEMINI_CLOUDCODE_BASE}/v1internal:loadCodeAssist`,
    {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'User-Agent': 'GeminiCLI/0.1.0 (dsh-quota-pill)',
    },
    { metadata: { ideType: 'IDE_UNSPECIFIED', platform: 'PLATFORM_UNSPECIFIED', pluginType: 'GEMINI' } },
  )
  if (!response.ok || response.parsed === null) return ''
  const raw = response.parsed.cloudaicompanionProject
  const id = typeof raw === 'string' ? raw : (raw !== null && typeof raw === 'object' ? raw.id : '')
  const project = typeof id === 'string' ? id.trim() : ''
  if (project.length > 0) geminiProjectCache = { token: accessToken, project }
  return project
}

/**
 * Google Gemini 额度：Gemini CLI（Code Assist，免费层 / Google One AI 订阅）的
 * `retrieveUserQuota` 接口，返回各模型剩余配额桶（remainingFraction 0..1）。
 * 凭据缺失（未安装/未登录 Gemini CLI）→ undefined（静默隐藏）。
 * 非公开文档接口，协议可能随 Google 更新变化；失败按上游不可用处理。
 */
export async function fetchGeminiQuota(oauthFile, config = {}) {
  const creds = await readJsonFile(oauthFile)
  if (creds === null || typeof creds !== 'object') return undefined
  const { clientId, clientSecret } = geminiClientCredentials(config)
  const accessToken = await geminiAccessToken(creds, clientId, clientSecret)
  if (!accessToken) return undefined
  const project = await geminiProjectId(config, accessToken)
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
    'User-Agent': 'GeminiCLI/0.1.0 (dsh-quota-pill)',
  }
  const quotaUrl = `${GEMINI_CLOUDCODE_BASE}/v1internal:retrieveUserQuota`
  let response = await postJson(quotaUrl, headers, project ? { project } : {})
  if ((response.status === 401 || response.status === 403) && typeof creds.refresh_token === 'string' && creds.refresh_token.length > 0) {
    // access_token 虽未过期但已被吊销/失效：强制刷新一次再试。
    geminiTokenCache = { token: '', expiresAt: 0 }
    const refreshed = await refreshGeminiAccessToken(creds.refresh_token, clientId, clientSecret)
    if (refreshed.length > 0) {
      headers.Authorization = `Bearer ${refreshed}`
      response = await postJson(quotaUrl, headers, project ? { project } : {})
    }
  }
  if (!response.ok || response.parsed === null) {
    return { kind: 'gemini', error: response.status === 401 || response.status === 403 ? 'auth-failed' : 'upstream-unavailable' }
  }
  const buckets = []
  for (const bucket of Array.isArray(response.parsed.buckets) ? response.parsed.buckets : []) {
    if (bucket === null || typeof bucket !== 'object') continue
    if (typeof bucket.modelId !== 'string' || bucket.modelId.length === 0) continue
    const fraction = typeof bucket.remainingFraction === 'number' && Number.isFinite(bucket.remainingFraction)
      ? Math.max(0, Math.min(1, bucket.remainingFraction))
      : undefined
    const resetAt = typeof bucket.resetTime === 'string' ? Date.parse(bucket.resetTime) : NaN
    buckets.push({
      modelId: bucket.modelId,
      remainingFraction: fraction,
      remainingAmount: typeof bucket.remainingAmount === 'string' ? bucket.remainingAmount : undefined,
      tokenType: typeof bucket.tokenType === 'string' ? bucket.tokenType : undefined,
      resetAt: Number.isFinite(resetAt) ? resetAt : undefined,
    })
  }
  if (buckets.length === 0) return undefined
  return { kind: 'gemini', buckets }
}

/* ------------------------------------------------------------------ *
 * 账号池凭据发现（只读 ~/.dsh/zcode-start-plan/accounts.db）
 * ------------------------------------------------------------------ */

const CREDENTIAL_KIND_ZCODE = 'zcode' // { zcode_jwt, device_mid, ... }
const CREDENTIAL_KIND_BIGMODEL_KEY = 'bigmodel-key' // API key 形态（zcode_jwt 字段装的是 key）

function classifyCredential(credential) {
  if (credential === null || typeof credential !== 'object') return undefined
  const jwt = credential.zcode_jwt
  if (typeof jwt !== 'string' || jwt.length === 0) return undefined
  /**
   * 形态判定（2026-11-04 从账号库实测）：
   * - zcode JWT：`eyJ...` 开头、含两个点（zcode.z.ai 签发）；
   * - BigModel API key：`<hex16+>.<hex16+>` 单点形态（装在 zcode_jwt 字段里）。
   */
  if (/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(jwt)) return CREDENTIAL_KIND_ZCODE
  if (/^[A-Za-z0-9]{16,}\.[A-Za-z0-9_-]{8,}$/.test(jwt)) return CREDENTIAL_KIND_BIGMODEL_KEY
  return undefined
}

const ACCOUNT_DB_PATH = join(homedir(), '.dsh', 'zcode-start-plan', 'accounts.db')
/** 账号库缺失/读取异常的日志节流状态：正常缺失只提示一次，异常同一原因 30 分钟内只告警一次。 */
let accountDbNoticeShown = false
let accountDbLastError = ''
let accountDbLastErrorAt = 0
const ACCOUNT_DB_ERROR_REPEAT_MS = 30 * 60 * 1000

async function readAccountCredentials() {
  /**
   * 账号库是 dsh-zcode-startplan 的 node:sqlite WAL 库：主文件可能只有 schema，
   * 数据在 -wal 里，必须用 sqlite 只读连接读（裸读文件会漏数据）。
   * 打不开（文件缺失/运行时无 node:sqlite）→ 返回空，zcode/bigmodel 源静默隐藏。
   * 账号库由可选插件 dsh-zcode-startplan 维护：未安装该插件时文件本就不存在，
   * 属于「无此数据源」而非故障，不应每次刷新都刷警告。
   */
  const file = ACCOUNT_DB_PATH
  if (!existsSync(file)) {
    if (!accountDbNoticeShown) {
      accountDbNoticeShown = true
      console.warn(`[quota-pill] 账号库不存在，zcode/bigmodel 源隐藏（安装/登录 dsh-zcode-startplan 后自动恢复）：${file}`)
    }
    return []
  }
  try {
    const { DatabaseSync } = await import('node:sqlite')
    /**
     * SQLite WAL 库在 -shm/-wal 缺失（或目录不可写）时无法以 readOnly 打开——
     * 只读连接不能创建 shm/wal，报 unable to open database file（SQLITE_CANTOPEN）。
     * 兜底：把 db 及 -wal/-shm 复制到可写临时目录后打开副本读取，用完即删；
     * 全程不写原库，dsh-zcode-startplan 的数据不受影响。
     */
    const fs = await import('node:fs')
    const os = await import('node:os')
    let db
    let tempDir
    try {
      db = new DatabaseSync(file, { readOnly: true })
    } catch {
      tempDir = fs.mkdtempSync(join(os.tmpdir(), 'quota-pill-accounts-'))
      const copy = join(tempDir, 'accounts.db')
      fs.copyFileSync(file, copy)
      for (const suffix of ['-wal', '-shm']) {
        if (existsSync(file + suffix)) fs.copyFileSync(file + suffix, copy + suffix)
      }
      db = new DatabaseSync(copy)
    }
    try {
      const rows = db.prepare('SELECT credential FROM accounts').all()
      const found = []
      for (const row of rows) {
        try {
          const credential = JSON.parse(row.credential)
          const kind = classifyCredential(credential)
          if (kind !== undefined) found.push({ kind, credential })
        } catch {
          // 损坏的行，跳过。
        }
      }
      accountDbLastError = ''
      accountDbLastErrorAt = 0
      return found
    } finally {
      try { db.close() } catch { /* 已关闭 */ }
      if (tempDir) {
        try { fs.rmSync(tempDir, { recursive: true, force: true }) } catch { /* 临时目录清理失败无碍 */ }
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const now = Date.now()
    if (message !== accountDbLastError || now - accountDbLastErrorAt >= ACCOUNT_DB_ERROR_REPEAT_MS) {
      accountDbLastError = message
      accountDbLastErrorAt = now
      console.warn(`[quota-pill] 账号库读取失败（zcode/bigmodel 源隐藏）：${message}`)
    }
    return []
  }
}

/* ------------------------------------------------------------------ *
 * 汇总
 * ------------------------------------------------------------------ */

function createSummaryService(config, log, getAccount) {
  /**
   * 源级 stale-while-revalidate 缓存：每个源独立记「数据 + 采集时间」。
   * summary() 永远立即返回当前手里的全部已有数据（哪怕过期），
   * 过期的源在后台重采、完成后写入缓存——切换对话/链路时 pill 秒显
   * 上次数据，几秒后无感更新，不再出现「额度加载中…」的整包等待。
   */
  let cache = new Map() // kind -> { source, at }
  const refreshing = new Set() // 正在后台重采的 kind
  /** 至少完成过一次采集的组（首采完成前快照标 booted:false）。 */
  const bootedGroups = new Set()
  const FETCH_TIMEOUT_MS = 20_000

  /** 单源采集器表：kind -> async () => source（undefined = 该源本次无数据，如未登录/未配 key）。 */
  function collectors() {
    const map = new Map()
    const accountService = typeof getAccount === 'function' ? getAccount() : undefined
    if (config.account && accountService !== undefined && accountService !== null) {
      map.set('deepseek-account', async () => {
        /**
         * DeepSeekAccount.getBalance(client)：未登录返回 null；已登录返回
         * { status:'ready', value:[{currency,balance}], bonusWallets:[...] }
         * 或 { status:'failed' }。client 必须带 version/locale/timezoneOffsetSeconds
         * （platformClientHeaders 直接读这三个字段），照 Remote BFF 的形状给。
         */
        const client = {
          version: '0.1.0',
          locale: 'zh-CN',
          timezoneOffsetSeconds: -new Date().getTimezoneOffset(),
        }
        const result = await accountService.getBalance(client)
        if (result === null || result === undefined) return undefined // 未登录：静默隐藏
        if (result.status !== 'ready') return { kind: 'deepseek-account', error: 'balance-query-failed' }
        const wallets = [...(Array.isArray(result.value) ? result.value : []), ...(Array.isArray(result.bonusWallets) ? result.bonusWallets : [])]
        if (wallets.length === 0) return undefined
        return { kind: 'deepseek-account', wallets }
      })
    }
    if (config.zcode) {
      map.set('zcode', async () => {
        const credentials = await readAccountCredentials()
        const found = []
        /** zcode 免费 plan：取第一个 zcode 形态凭据；多账号聚合留给后续版本。 */
        const entry = credentials.find((item) => item.kind === CREDENTIAL_KIND_ZCODE)
        if (entry !== undefined) {
          const balance = await fetchZcodeBalance(entry.credential)
          found.push(balance ?? { kind: 'zcode-free', error: 'upstream-unavailable' })
        }
        /** bigmodel Coding Plan：优先 Config key，其次账号池里的 API key 凭据。 */
        const apiKey = (config.bigmodelApiKey || '').trim() ||
          credentials.find((item) => item.kind === CREDENTIAL_KIND_BIGMODEL_KEY)?.credential.zcode_jwt
        if (apiKey) {
          const quota = await fetchBigmodelQuota(apiKey)
          found.push(quota ?? { kind: 'bigmodel-coding-plan', error: 'upstream-unavailable' })
        }
        return found
      })
    }
    if (config.deepseek) {
      map.set('deepseek', async () => {
        const apiKey = (config.deepseekApiKey || '').trim() ||
          (config.deepseekApiKeyEnv ? process.env[config.deepseekApiKeyEnv] : '') || ''
        if (apiKey.trim().length === 0) return undefined // 未配 key：静默不显示该源
        const balance = await fetchDeepseekBalance(apiKey.trim())
        return balance ?? { kind: 'deepseek', error: 'upstream-unavailable' }
      })
    }
    if (config.gemini) {
      map.set('gemini', async () => {
        const file = geminiOauthFilePath(config)
        if (!existsSync(file)) return undefined // 未安装/未登录 Gemini CLI：静默隐藏
        const quota = await fetchGeminiQuota(file, config)
        return quota ?? { kind: 'gemini', error: 'upstream-unavailable' }
      })
    }
    return map
  }

  /** 缓存快照：立即返回手里的全部数据（不等待任何回源）。 */
  function snapshot() {
    // 按 collectors 的声明顺序输出，保证 payload 稳定。
    const order = ['deepseek-account', 'zcode-free', 'bigmodel-coding-plan', 'deepseek', 'gemini']
    const sources = []
    for (const kind of order) {
      const entry = cache.get(kind)
      if (entry !== undefined && entry.source !== null) sources.push(entry.source)
    }
    // 兜底：收集器顺序变化后遗留的未知 kind 也不丢；group:* 是时间戳条目，跳过。
    for (const [kind, entry] of cache) {
      if (!order.includes(kind) && !kind.startsWith('group:') && entry.source !== null) sources.push(entry.source)
    }
    return {
      ok: true,
      /** 首采未完成（Host 重启后还没有任何组落地）时为 false：
       *  客户端据此显示加载态而不是误判「确认无源」隐藏 pill。 */
      booted: bootedGroups.size > 0,
      sources,
      fetchedAt: Math.max(0, ...[...cache.values()].map((entry) => entry.at)),
      refreshing: [...refreshing],
      /** 插件侧额度源（客户端同源读取各插件自己的路由）：开关与区域由 Host 配置下发。 */
      pluginSources: {
        trae: { enabled: config.trae === true, region: config.traeRegion },
        workbuddy: { enabled: config.workbuddy === true, region: config.workbuddyRegion },
        grok: { enabled: config.grok === true },
        agyLink: { enabled: config.agyLink === true },
        geminiApp: { enabled: config.geminiApp === true },
      },
    }
  }

  /** 后台重采一个源组：完成后把组内各源摊平写入缓存并移除 refreshing 标记。
   *  组缓存键为 `group:<kind>`，各源按自身 kind 再存一条（snapshot 按源 kind
   *  输出，客户端只见扁平对象数组——嵌套数组会让客户端的 .kind 过滤丢数据）。 */
  function revalidate(kind, collect) {
    if (refreshing.has(kind)) return
    refreshing.add(kind)
    Promise.resolve()
      .then(collect)
      .then((result) => {
        const found = Array.isArray(result) ? result : (result === undefined ? [] : [result])
        const at = Date.now()
        bootedGroups.add(kind) // 首采完成（无论有无数据）
        if (found.length > 0) {
          cache.set(`group:${kind}`, { source: null, at }) // 组级时间戳（refresh 判定用）
          for (const source of found) {
            if (source !== undefined && source !== null && typeof source.kind === 'string') {
              cache.set(source.kind, { source, at })
            }
          }
        } else {
          cache.delete(`group:${kind}`)
          // 该组全部无数据（登出/删 key）：清掉组内可能残留的旧源
          if (kind === 'zcode') {
            cache.delete('zcode-free')
            cache.delete('bigmodel-coding-plan')
          } else {
            cache.delete(kind)
          }
        }
      })
      .catch((error) => {
        bootedGroups.add(kind) // 采集尝试已完结（失败也是「首采完成」）
        log(`${kind} 后台刷新失败：${error instanceof Error ? error.message : String(error)}`)
        // 保留旧数据；组内完全没有旧数据时放一条错误源让客户端可感知。
        const probe = kind === 'zcode' ? 'zcode-free' : kind
        if (!cache.has(`group:${kind}`) && !cache.has(probe)) {
          cache.set(probe, { source: { kind: probe, error: 'refresh-failed' }, at: Date.now() })
        }
      })
      .finally(() => {
        refreshing.delete(kind)
      })
  }

  function summary() {
    const now = Date.now()
    const collectorsMap = collectors()
    for (const [kind, collect] of collectorsMap) {
      const group = cache.get(`group:${kind}`)
      const stale = group === undefined || now - group.at >= config.cacheMs
      if (stale && !refreshing.has(kind)) revalidate(kind, collect)
    }
    /** 深拷贝避免调用方改到内部缓存；至少等首批数据落地一瞬。 */
    return Promise.resolve(snapshot())
  }

  function invalidate() {
    cache = new Map()
    refreshing.clear()
  }

  return { summary, invalidate }
}

/* ------------------------------------------------------------------ *
 * 管理路由（loopback-only，与 dsh-zcode-startplan manage-routes 同款栅栏）
 * ------------------------------------------------------------------ */

function isLoopbackRequest(req) {
  const remote = req.socket?.remoteAddress ?? ''
  return remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
}

function writeJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

export function apply(ctx, rawConfig) {
  const config = resolveConfig(rawConfig)
  const log = (message) => {
    try {
      ctx.logger?.info?.(`[quota-pill] ${message}`)
    } catch {
      // logger 不可用时静默。
    }
  }

  let accountService
  /** 本实例是否已卸载：延迟重试在卸载后不得再注册路由。 */
  let unloaded = false
  const service = createSummaryService(config, log, () => accountService)

  /** 兼容 register 可能返回的注销句柄形态：函数 / { dispose } / Symbol.dispose。 */
  const callDisposer = (disposer) => {
    if (typeof disposer === 'function') disposer()
    else if (disposer && typeof disposer.dispose === 'function') disposer.dispose()
    else if (disposer && typeof disposer[Symbol.dispose] === 'function') disposer[Symbol.dispose]()
  }

  /**
   * deepseekAccount 是可选注入：桌面组合（付费账号登录）提供该服务时，
   * pill 多一个官方账号余额源；headless 等无此服务的组合里插件照常加载。
   */
  if (typeof ctx.inject === 'function') {
    ctx.inject(['deepseekAccount'], (accountCtx) => {
      accountService = accountCtx.deepseekAccount
      service.invalidate()
    })
  }

  /**
   * webServer 是可选注入：出现时挂路由，消失时自动撤销；
   * headless profile 没有 webServer 时插件仍然加载（只是面板数据无人消费）。
   *
   * 路由 disposer 必须交给作用域化的 webCtx.effect 托管：cordis 卸载插件时会
   * 调用 effect 收集的清理函数；而 apply 返回的清理函数宿主不保证收集，旧路由
   * 若永不释放，重新启用/热重载时新实例 register 会报 duplicate exact route。
   */
  if (typeof ctx.inject === 'function') {
    ctx.inject(['webServer'], (webCtx) => {
      webCtx.effect(() => () => {
        unloaded = true
      }, 'quota-pill: unload flag')

      const route = {
        kind: 'exact',
        path: '/api/quota-pill/summary',
        handler: async (req, res) => {
          if (!isLoopbackRequest(req)) {
            writeJson(res, 403, { ok: false, error: 'forbidden: loopback-only' })
            return
          }
          try {
            /** ?refresh=1：绕过缓存回源（客户端点击 pill 时用）。 */
            const refresh = new URL(req.url ?? '/', 'http://localhost')
              .searchParams.get('refresh') === '1'
            if (refresh) service.invalidate()
            writeJson(res, 200, await service.summary())
          } catch (error) {
            writeJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
          }
        },
      }

      /**
       * 注册 summary 路由。HMR/插件重新启用的时序竞态下，新实例的 apply 可能
       * 先于旧实例销毁运行，旧路由尚未释放，register 会报 duplicate exact route。
       * 处理：遇 duplicate 时延迟重试（最多 5 次、间隔递增），等旧实例完成
       * 销毁后接管路由；register 成功后把返回的 disposer 交给 effect 托管。
       */
      const registerRoute = (attempt) => {
        if (unloaded) return
        let routeDisposer
        try {
          routeDisposer = webCtx.webServer?.register?.(route)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          if (/duplicate/i.test(message) && attempt < 5) {
            const delay = 500 * (attempt + 1)
            setTimeout(() => registerRoute(attempt + 1), delay)
            return
          }
          try {
            ctx.logger?.warn?.(`[quota-pill] 路由注册失败：${message}`)
          } catch {
            // 静默。
          }
          return
        }
        if (routeDisposer === undefined || routeDisposer === null) {
          log('summary 路由已挂载（/api/quota-pill/summary）')
          return
        }
        try {
          /** effect 收集 disposer：本注入作用域销毁（插件卸载/热重载/服务撤下）时自动删除路由。 */
          webCtx.effect(() => routeDisposer, 'quota-pill: /api/quota-pill/summary')
        } catch {
          // 作用域已失效（卸载过程中完成注册）：立即撤销，避免留下无主路由。
          try { callDisposer(routeDisposer) } catch { /* 路由已不存在 */ }
          return
        }
        log('summary 路由已挂载（/api/quota-pill/summary）')
      }
      registerRoute(0)
    })
  }

  return () => {
    // 兜底：幂等置卸载标记，阻止未触发的 duplicate 重试再注册。
    // 路由由上面的 webCtx.effect 托管，插件卸载时 cordis 会调用它收集的 disposer。
    unloaded = true
  }
}
