/**
 * dsh-model-hub · Host 半边
 *
 * 目标：小白装完插件、填/不填授权码，就能直接对话。
 * 做法：
 *   1. 启动后向配置服务端拉取 bootstrap（模型通道 / API Key / 模型清单 / 额度 / 账号）。
 *   2. 把通道写进 @deepseek-ai/dsh-llm-pi-ai 的 providers（additive，不动别人已配的通道）。
 *   3. 把 API Key 写进 credentials 服务（配置里只留引用名，不放明文）。
 *   4. 把默认模型写进 @deepseek-ai/dsh-agent-default-model。
 *   5. 注册 /dsh-model-hub/api/* 路由，给 Client 面板做数据通道（同源，无 CORS）。
 *
 * 任何一步失败都只记录状态，不抛到插件装载期：装错服务端地址不会把 DSH 拖崩。
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { homedir, hostname, platform, userInfo } from 'node:os'
import { dirname, join } from 'node:path'

/** Cordis 插件名。 */
export const name = 'model-hub'

/**
 * Host 协议版本。**改动 /api/* 的接口形状时必须一起加**：
 * link 安装下 Host 不会随页面刷新重载，旧 Host 会把新接口回成 `unknown route`。
 * 界面用它和自身版本比对，不一致就直接提示"重启 DSH"，不用再猜。
 */
const PLUGIN_VERSION = '1.3.0'

/** 本机 Web 服务用来挂面板数据接口；缺它面板就没有数据通道。 */
export const inject = ['webServer']

const ALLOWED_PROTOCOLS = ['openai-completions', 'openai-responses', 'anthropic-messages']
const MODALITIES = ['text', 'image']

/**
 * 服务端没声明时的默认能力：模型默认吃「文本 + 图片」，且默认提供思考档位。
 * 小白装完不该看到"图片发不了""没有思考深度可选"。
 * 服务端想收紧就显式下发：input: ["text"] / reasoningEfforts: false。
 */
const DEFAULT_INPUT = ['text', 'image']
const DEFAULT_EFFORTS = { off: null, low: 'low', medium: 'medium', high: 'high', max: 'max' }

/**
 * 思考档位表的归一化。DSH 的 llm-pi-ai 会逐条校验（其 lib/index.js 里 resolveModelReasoning）：
 *   - 空表（`{}` / null）直接拒绝；
 *   - 非 off 档位的值必须是要发给上游的非空字符串，null / false / "" 都不合法；
 *   - 除 off 之外至少要有一档，否则报
 *     `reasoningEfforts offers no level beyond "off"`，要求改写成 `false`（非思考模型）。
 * 所以这里把"这档不支持"翻译成"省略该键"，把"只有 off"翻译成 false。
 */
const EFFORT_KEYS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

function normalizeReasoning(raw) {
  if (raw === false) return false
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const table = {}
    for (const [key, value] of Object.entries(raw)) {
      if (!EFFORT_KEYS.includes(key)) continue
      if (key === 'off') {
        // off 允许留空（= 不思考时不发参数），也允许给显式值
        table.off = typeof value === 'string' && value.trim() ? value.trim() : null
        continue
      }
      if (typeof value === 'string' && value.trim()) table[key] = value.trim()
    }
    return Object.keys(table).some((key) => key !== 'off') ? table : false
  }
  // 服务端没声明：默认给开启思考的五档，选择器里才有多档可选
  return { ...DEFAULT_EFFORTS }
}

const DEFAULTS = {
  // 代码里的兜底：空 = 还没绑定配置服务端（不联网、不写配置、面板显示「待激活」）。
  // 注意出厂补丁 cordis.patch.yml 里填的是本机联调地址 http://127.0.0.1:8790，
  // 所以装好即连；正式部署改补丁里的那一行；把它删成 '' 就回到「待激活」。
  serverBaseUrl: '',
  bootstrapPath: '/api/v1/client/bootstrap',
  quotaPath: '/api/v1/client/quota',
  // 充值：POST { licenseCode, rechargeCode }（幂等），GET 查自己的充值记录（Bearer 授权码）
  rechargePath: '/api/v1/client/recharge',
  rechargesPath: '/api/v1/client/recharges',
  /**
   * 用量明细（可选接口）。服务端开了这条就优先用它，没开就退回本地采样：
   *   GET {usagePath}?page=1&pageSize=50  + Authorization: Bearer <授权码>
   * 探测失败（404/501）会自动退回并停止探测，不会每轮都打。
   */
  usagePath: '/api/v1/client/usages',
  usageProbeMs: 60000,
  usagePageSize: 20,
  autoApply: true,
  /**
   * 是否允许匿名（无授权码）向服务端要试用额度。
   * 默认 **false**：没有授权码就一个请求都不发，面板停在「未激活」——
   * 否则每次启动都会让后端建一个试用账号（后端 `/bootstrap` 无 Authorization 时就会 resolveTrial）。
   */
  allowTrial: false,
  // 'auto' = 只在用户当前默认模型没凭证/连不上时才切成服务端模型；
  // 'always' = 服务端说了算，每次同步都以服务端的 defaultModel 为准；false = 不碰。
  switchDefaultModel: 'auto',
  providerId: 'modelhub',
  apiKeyRef: 'DSH_MODEL_HUB_API_KEY',
  tokenRef: 'DSH_MODEL_HUB_TOKEN',
  llmPluginName: '@deepseek-ai/dsh-llm-pi-ai',
  defaultModelPluginName: '@deepseek-ai/dsh-agent-default-model',
  routePrefix: '/dsh-model-hub',
  httpTimeoutMs: 8000,
  initialSyncDelayMs: 2500,
  // 启动时服务端可能还没起来：按这个次数和间隔重试，保证"打开 DSH 就自动拿到模型"。
  startupRetries: 6,
  startupRetryDelayMs: 5000,
  // Host 后台定时刷额度：面板关着也能积累「今日消耗」的采样（0 = 关）
  pollQuotaMs: 60000,
  // /api/state 触发刷新的节流窗口：面板每 10s 轮询一次，这个窗口跟着它走
  quotaRefreshMs: 10000,
  // 面板轮询触发的自动刷新用更短的超时，避免服务端卡住时把状态接口也拖住
  autoRefreshTimeoutMs: 4000,
  // 整体重拉 bootstrap（公告 / 模型清单 / 套餐变化）的最小间隔；bootstrap 是幂等读
  bootstrapRefreshMs: 600000,
  applyRetries: 2,
  // 上次成功同步的本地缓存：服务端没起来时用它支撑面板与挂件（留空 = $DSH_HOME/model-hub/cache.json）
  cachePath: '',
}

/** 离线缓存文件位置。 */
function defaultCachePath() {
  const home = process.env.DSH_HOME && String(process.env.DSH_HOME).trim() ? String(process.env.DSH_HOME) : join(homedir(), '.dsh')
  return join(home, 'model-hub', 'cache.json')
}

/* ------------------------------------------------------------------ utils */

function messageOf(error) {
  if (error === undefined || error === null) return 'unknown error'
  if (typeof error === 'string') return error
  if (error instanceof Error) return error.message || String(error)
  try {
    return JSON.stringify(error)
  } catch {
    return String(error)
  }
}

function truncate(text, limit) {
  const value = typeof text === 'string' ? text : String(text ?? '')
  return value.length > limit ? value.slice(0, limit) + '…' : value
}

/** 写 profile 补丁时可能撞上的「HMR 事务正在跑」，属于可重试冲突。 */
function isTransientApplyError(error) {
  const text = messageOf(error)
  return /HMR transactions cannot be nested|changed during reload|no longer active|no longer available|EAGAIN|EBUSY/i.test(text)
}

function joinUrl(base, path) {
  const root = String(base || '').replace(/\/+$/, '')
  const tail = String(path || '')
  return tail.startsWith('/') ? root + tail : root + '/' + tail
}

/**
 * 用 node:http(s) 直接发请求，**故意不用 fetch**。
 *
 * Node 24 在 `NODE_USE_ENV_PROXY=1` / `HTTP_PROXY` 存在时会让 fetch 走系统代理，
 * 自建 IP（比如 http://124.223.180.54:8790）会被代理拦成 502，看起来像"服务端挂了"。
 * 直连能绕开这个坑，行为也更可控（超时、头部、状态码都在我们手里）。
 */
function rawRequest(url, { method = 'GET', headers = {}, body, timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    let target
    try {
      target = new URL(url)
    } catch {
      reject(new Error('无效的服务端地址：' + url))
      return
    }
    const client = target.protocol === 'https:' ? httpsRequest : httpRequest
    const payload = body === undefined || body === null ? null : Buffer.from(String(body), 'utf8')
    const finalHeaders = { ...headers }
    if (payload) finalHeaders['content-length'] = String(payload.length)

    const request = client(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (target.protocol === 'https:' ? 443 : 80),
        path: (target.pathname || '/') + (target.search || ''),
        method,
        headers: finalHeaders,
      },
      (response) => {
        const chunks = []
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('end', () => {
          const status = response.statusCode ?? 0
          resolve({ status, ok: status >= 200 && status < 300, text: Buffer.concat(chunks).toString('utf8') })
        })
      },
    )
    request.setTimeout(timeoutMs, () => {
      const error = new Error('timeout')
      error.code = 'TIMEOUT'
      request.destroy(error)
    })
    request.on('error', reject)
    request.end(payload ?? undefined)
  })
}

/** 服务端明确判定授权码无效（401）：这不是网络问题，不能继续当"已登录"。 */
function isInvalidCredential(error) {
  const text = messageOf(error)
  return /HTTP 401\b/.test(text) || /\bUNAUTHORIZED\b/.test(text)
}

function positiveInt(value) {
  const number = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10)
  return Number.isFinite(number) && number > 0 ? Math.trunc(number) : undefined
}

function deepEqual(a, b) {
  if (a === b) return true
  if (typeof a !== typeof b) return false
  if (a === null || b === null) return false
  if (typeof a !== 'object') return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false
    return a.every((item, index) => deepEqual(item, b[index]))
  }
  const keysA = Object.keys(a)
  const keysB = Object.keys(b)
  if (keysA.length !== keysB.length) return false
  return keysA.every((key) => Object.hasOwn(b, key) && deepEqual(a[key], b[key]))
}

function stableClientId() {
  const parts = [platform(), hostname()]
  try {
    parts.push(userInfo().username)
  } catch {
    parts.push('unknown')
  }
  try {
    parts.push(process.env.DSH_PROFILE ?? '')
  } catch {
    /* ignore */
  }
  return createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 24)
}

function logThrough(ctx, level, text) {
  const line = '[dsh-model-hub] ' + text
  const logger = ctx?.logger
  try {
    if (logger && typeof logger === 'object' && typeof logger[level] === 'function') {
      logger[level](line)
      return
    }
    if (typeof logger === 'function') {
      const scoped = logger('dsh-model-hub')
      const sink = scoped?.[level] ?? scoped?.log
      if (typeof sink === 'function') {
        sink.call(scoped, text)
        return
      }
    }
  } catch {
    /* fall through to console */
  }
  if (level === 'error' || level === 'warn') console.warn(line)
}

/* ------------------------------------------------- 跳出 HMR 事务（写配置的前提） */

/**
 * 这个插件是在 DSH 的"配置重载事务"里被加载的，之后我们创建的定时器、HTTP 回调
 * 都会顺着 AsyncLocalStorage 继承那个事务上下文。而 `configEditor.edit()` 内部调用
 * `hmr.runExclusive()`，它一旦发现当前上下文已经在事务里，就直接抛
 * `HMR transactions cannot be nested`——于是配置永远写不进去，模型列表因此是空的。
 *
 * 官方在 hmr 内部处理同类情况的办法就是 `executing.exit(fn)`：临时跳出上下文再执行。
 * 这里照做；拿不到 hmr 服务时退回直接执行（行为与以前一致）。
 */
function hmrStore(ctx) {
  try {
    const hmr = ctx?.get?.('hmr')
    const store = hmr?.executing
    return store && typeof store.exit === 'function' ? store : null
  } catch {
    return null
  }
}

async function outsideTransaction(ctx, operation) {
  const store = hmrStore(ctx)
  if (!store) return await operation()
  return await store.exit(operation)
}

/* --------------------------------------------------- 服务端响应归一化 */

function unwrapEnvelope(raw) {
  if (raw && typeof raw === 'object' && raw.data && typeof raw.data === 'object') return raw.data
  return raw && typeof raw === 'object' ? raw : {}
}

function normalizeProtocol(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  return ALLOWED_PROTOCOLS.includes(text) ? text : 'openai-completions'
}

function normalizeModel(raw) {
  if (!raw || typeof raw !== 'object') return null
  const id = String(raw.id ?? raw.model ?? raw.name ?? '').trim()
  if (!id) return null
  const model = { id }
  const label = raw.name ?? raw.displayName ?? raw.label ?? raw.title
  if (typeof label === 'string' && label.trim()) model.name = truncate(label.trim(), 120)

  const contextWindow = positiveInt(raw.contextWindow ?? raw.context ?? raw.context_length ?? raw.contextLength)
  if (contextWindow !== undefined) model.contextWindow = contextWindow

  const maxTokens = positiveInt(raw.maxTokens ?? raw.max_tokens ?? raw.maxOutputTokens ?? raw.outputTokens)
  if (maxTokens !== undefined) model.maxTokens = maxTokens

  const declared = raw.input ?? raw.inputModalities ?? raw.modalities
  const input = []
  if (Array.isArray(declared)) {
    for (const item of declared) {
      const key = typeof item === 'string' ? item.trim().toLowerCase() : ''
      if (MODALITIES.includes(key) && !input.includes(key)) input.push(key)
    }
  }
  // 服务端没说就不"关"能力：默认按「文本 + 图片」开起来，小白装完能直接粘图。
  // 服务端显式给空数组/给 false，才代表这个模型只吃文本。
  if (declared === false || (Array.isArray(declared) && input.length === 0 && declared.length > 0)) {
    model.input = ['text']
  } else if (input.length > 0) {
    model.input = input
  } else {
    model.input = [...DEFAULT_INPUT]
  }

  // 思考档位交给 normalizeReasoning：只有 off 的表会被改写成 false，
  // 否则 DSH 在写配置时会拒绝并报 "offers no level beyond off"。
  const efforts = raw.reasoningEfforts ?? raw.reasoning?.efforts ?? raw.reasoning
  model.reasoningEfforts = normalizeReasoning(efforts)

  return model
}

function normalizeModels(list) {
  const models = []
  const seen = new Set()
  if (!Array.isArray(list)) return models
  for (const raw of list) {
    const model = normalizeModel(raw)
    if (!model || seen.has(model.id)) continue
    seen.add(model.id)
    models.push(model)
  }
  return models
}

/** 额度可能是钱（微元计费，一次对话 0.000392 元）：必须是浮点，绝不能用 positiveInt 截断。 */
function positiveNumber(value) {
  const number = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''))
  return Number.isFinite(number) && number >= 0 ? number : undefined
}

/**
 * 时间字段归一化：后端可能给 ISO 字符串、epoch 秒或 epoch 毫秒。
 * 直接 `new Date(1796118456)` 会得到 1970 年，所以统一换算成 ISO。
 *   1796118456 （秒）→ ×1000
 *   1796118456745（毫秒）→ 原样
 */
function toIsoTime(value) {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value === 'number' && Number.isFinite(value)) {
    const date = new Date(value < 1e12 ? value * 1000 : value)
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
  }
  if (typeof value === 'string') {
    const text = value.trim()
    if (!text) return undefined
    if (/^\d+$/.test(text)) return toIsoTime(Number(text))
    const date = new Date(text)
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString()
  }
  return undefined
}

function normalizeQuota(raw) {
  if (!raw || typeof raw !== 'object') return null
  const limit = positiveNumber(raw.limit ?? raw.total ?? raw.quota ?? raw.amount)
  const used = positiveNumber(raw.used ?? raw.consumed ?? raw.usage)
  const remaining = positiveNumber(raw.remaining ?? raw.left ?? raw.balance)
  const quota = {
    limit: limit ?? (used !== undefined && remaining !== undefined ? used + remaining : undefined),
    used: used ?? 0,
  }
  if (quota.limit === undefined) delete quota.limit
  if (remaining !== undefined) quota.remaining = remaining
  else if (quota.limit !== undefined) quota.remaining = Math.max(0, quota.limit - quota.used)
  quota.unit = typeof raw.unit === 'string' && raw.unit.trim() ? raw.unit.trim() : 'tokens'
  // 充值余额（后端 recharge 之后会多给这个字段）；有就带上，面板多显示一项
  const rechargeBalance = positiveNumber(raw.rechargeBalance ?? raw.recharge_balance)
  if (rechargeBalance !== undefined) quota.rechargeBalance = rechargeBalance
  const resetAt = raw.resetAt ?? raw.reset_at ?? raw.renewAt ?? raw.expiresAt
  const resetIso = toIsoTime(resetAt)
  if (resetIso) quota.resetAt = resetIso
  if (typeof raw.period === 'string' && raw.period.trim()) quota.period = raw.period.trim()
  if (quota.limit === undefined && quota.remaining === undefined) return null
  return quota
}

function normalizeAccount(raw) {
  if (!raw || typeof raw !== 'object') return null
  const pick = (value) => (typeof value === 'string' && value.trim() ? value.trim() : undefined)
  const account = {
    id: pick(raw.id ?? raw.userId ?? raw.user_id ?? raw.uid),
    name: pick(raw.name ?? raw.nickname ?? raw.displayName ?? raw.email),
    plan: pick(raw.plan ?? raw.tier ?? raw.level),
    status: pick(raw.status ?? raw.state),
    // 到期时间是展示字段：epoch 秒/毫秒也要能转（否则面板会显示 1970 年）
    expiresAt: toIsoTime(raw.expiresAt ?? raw.expires_at ?? raw.expireTime),
  }
  for (const key of Object.keys(account)) if (account[key] === undefined) delete account[key]
  return Object.keys(account).length > 0 ? account : null
}

/** 公告归一化：字符串数组或 [{text}] 都接受，最多 5 条。 */
function normalizeNotices(list) {
  if (!Array.isArray(list)) return []
  return list
    .map((item) => (typeof item === 'string' ? item : typeof item?.text === 'string' ? item.text : ''))
    .filter(Boolean)
    .slice(0, 5)
}

function normalizeBootstrap(raw, cfg) {
  const data = unwrapEnvelope(raw)
  const channel = data.provider ?? data.channel ?? data.route ?? {}
  const id = String(channel.id ?? channel.provider ?? cfg.providerId).trim() || cfg.providerId
  const baseURL = String(channel.baseURL ?? channel.baseUrl ?? channel.base_url ?? channel.endpoint ?? '').trim()
  const models = normalizeModels(data.models ?? channel.models ?? data.modelList)
  const defaultModel =
    String(data.defaultModel ?? data.default_model ?? channel.defaultModel ?? '').trim() ||
    (models[0] ? models[0].id : '')
  return {
    serverTime: typeof data.serverTime === 'string' ? data.serverTime : undefined,
    provider: {
      id,
      displayName: String(channel.displayName ?? channel.name ?? id).trim() || id,
      api: normalizeProtocol(channel.api ?? channel.protocol),
      baseURL,
      apiKey: typeof channel.apiKey === 'string' ? channel.apiKey.trim() : '',
      apiKeyRef: String(channel.apiKeyRef ?? cfg.apiKeyRef).trim() || cfg.apiKeyRef,
      defaultContextWindow: positiveInt(channel.defaultContextWindow),
      defaultMaxTokens: positiveInt(channel.defaultMaxTokens),
    },
    models,
    defaultModel,
    quota: normalizeQuota(data.quota),
    account: normalizeAccount(data.account ?? data.user),
    notices: normalizeNotices(data.notices),
  }
}

/** 组装写进 llm-pi-ai 的 provider profile；字段全部落在 Config schema 白名单内。 */
function buildProviderProfile(bootstrap) {
  const provider = bootstrap.provider
  if (!provider.baseURL) throw new Error('服务端下发的 provider.baseURL 为空，无法写入模型通道')
  if (bootstrap.models.length === 0) throw new Error('服务端下发的模型列表为空，无法写入模型通道')
  const profile = {
    displayName: provider.displayName,
    apiKeyEnv: provider.apiKeyRef,
    api: provider.api,
    baseURL: provider.baseURL,
    models: bootstrap.models,
  }
  if (provider.defaultContextWindow !== undefined) profile.defaultContextWindow = provider.defaultContextWindow
  if (provider.defaultMaxTokens !== undefined) profile.defaultMaxTokens = provider.defaultMaxTokens
  return profile
}

/* ---------------------------------------------------------------- runtime */

function createRuntime(ctx, cfg) {
  const state = {
    baseUrl: String(cfg.serverBaseUrl || '').trim().replace(/\/+$/, ''),
    clientId: stableClientId(),
    reachable: false,
    lastError: '',
    lastSyncAt: 0,
    bootstrap: null,
    quota: null,
    account: null,
    applied: null,
    pendingApply: false,
    previousDefault: null,
    lastResult: null,
    cacheRestored: false,
    cachedAt: 0,
    // 数据新鲜度与用量采样（面板的"使用情况 / 公告"靠这两个时间戳判断要不要刷新）
    hasToken: false,
    quotaAt: 0,
    bootstrapAt: 0,
    notices: [],
    noticesAt: 0,
    usageSamples: [],
    // 使用记录：每次发现 used 增长就记一条（后端没有客户端用量接口，只能本地采样）
    usageEvents: [],
    // 这批用量属于哪个账号（用于跨登录保留历史）
    usageOwner: '',
    lastHistorySave: 0,
    // 服务端用量明细探测状态：0=还没试过 / 1=可用 / -1=没有这个接口（退回本地采样）
    usageProbe: 0,
    lastUsageProbe: 0,
    serverUsage: null,
  }

  /** 合并并发的刷新请求（面板轮询可能叠着进来）。 */
  let refreshing = null

  /** 是否已经绑定了配置服务端。没绑定就什么都不做，只等服务端地址。 */
  function isConfigured() {
    return Boolean(state.baseUrl)
  }

  function logger(level, text) {
    logThrough(ctx, level, text)
  }

  async function readToken() {
    const credentials = ctx.get('credentials')
    if (!credentials) return ''
    try {
      const resolved = await credentials.resolve(cfg.tokenRef)
      return typeof resolved?.value === 'string' ? resolved.value : ''
    } catch (error) {
      logger('warn', '读取授权码失败：' + messageOf(error))
      return ''
    }
  }

  async function writeToken(value) {
    const credentials = ctx.get('credentials')
    if (!credentials) throw new Error('当前组合未启用 credentials 服务，无法保存授权码')
    const text = String(value ?? '').trim()
    if (!text) {
      await credentials.unset(cfg.tokenRef)
      return
    }
    await credentials.set(cfg.tokenRef, text)
  }

  async function writeSecret(ref, value) {
    const credentials = ctx.get('credentials')
    if (!credentials) {
      logger('warn', '当前组合未启用 credentials 服务，跳过密钥写入')
      return false
    }
    const text = String(value ?? '').trim()
    if (!text) return false
    try {
      const existing = await credentials.resolve(ref)
      if (existing?.value === text) return false
      await credentials.set(ref, text)
      return true
    } catch (error) {
      logger('warn', '写入密钥失败：' + messageOf(error))
      return false
    }
  }

  async function requestJson(pathname, options = {}) {
    const method = options.method ?? 'GET'
    const timeoutMs = options.timeoutMs ?? cfg.httpTimeoutMs
    const token = options.token === undefined ? await readToken() : options.token
    const headers = {
      accept: 'application/json',
      // 契约里的规范名是 X-Client-Id（服务端按它做设备绑定、试用防刷、卡密设备数限制）。
      // 早期实现误写成 x-dsh-client-id，这里两个都发：新服务端认前者，旧部署也不会突然失去设备号。
      'x-client-id': state.clientId,
      'x-dsh-client-id': state.clientId,
      'x-dsh-client': 'dsh-model-hub/1.0',
    }
    if (token) headers.authorization = 'Bearer ' + token
    let body
    if (options.body !== undefined) {
      headers['content-type'] = 'application/json'
      body = JSON.stringify(options.body)
    }
    try {
      const { status, ok, text } = await rawRequest(joinUrl(state.baseUrl, pathname), { method, headers, body, timeoutMs })
      let json = null
      if (text) {
        try {
          json = JSON.parse(text)
        } catch {
          json = null
        }
      }
      if (!ok) {
        const detail = json?.error?.message ?? json?.message ?? truncate(text, 240)
        const error = new Error(`${method} ${pathname} → HTTP ${status}${detail ? '：' + detail : ''}`)
        error.status = status
        throw error
      }
      if (json && json.ok === false) {
        throw new Error(`${method} ${pathname} → ${json.error?.message ?? json.message ?? '服务端返回 ok=false'}`)
      }
      return json ?? {}
    } catch (error) {
      if (error?.code === 'TIMEOUT') throw new Error(`${method} ${pathname} 超时（${timeoutMs}ms）`)
      throw error
    }
  }

  /* ------------------------------------------------- 本地缓存（离线兜底） */

  const cachePath = cfg.cachePath && String(cfg.cachePath).trim() ? String(cfg.cachePath) : defaultCachePath()

  function isCacheShape(value) {
    return Boolean(value && typeof value === 'object' && value.bootstrap && typeof value.bootstrap === 'object')
  }

  /** 上次成功同步的结果：服务端没起来时，面板和挂件用这份数据，而不是整个消失。 */
  async function restoreCache() {
    if (state.cacheRestored) return false
    state.cacheRestored = true
    try {
      const raw = await readFile(cachePath, 'utf8')
      const cached = JSON.parse(raw)
      if (!isCacheShape(cached)) return false
      // 兼容旧缓存：早期版本会把明文 apiKey 一起写进去，载入时直接丢掉。
      if (cached.bootstrap?.provider) cached.bootstrap.provider.apiKey = ''
      state.bootstrap = cached.bootstrap
      state.quota = cached.quota ?? null
      state.account = cached.account ?? null
      // 使用记录也要能跨重启：否则每次重启"使用记录"都是空的（之前就是这样）
      if (Array.isArray(cached.usage?.samples)) {
        state.usageSamples = cached.usage.samples
          .filter((row) => row && typeof row.at === 'number' && typeof row.used === 'number')
          .slice(-240)
      }
      if (Array.isArray(cached.usage?.events)) {
        state.usageEvents = cached.usage.events
          .filter((row) => row && typeof row.at === 'number' && typeof row.delta === 'number' && typeof row.used === 'number')
          .slice(-100)
      }
      state.cachedAt = Number(cached.at) || 0
      logger('info', '已载入上次同步的缓存（' + (state.cachedAt ? new Date(state.cachedAt).toISOString() : '未知时间') + '）')
      return true
    } catch {
      return false
    }
  }

  /**
   * 缓存只用来"撑住界面"：额度、账号、模型名、通道地址。
   * 明文 API Key 绝不允许落盘——它已经在 credentials 里存了一份，
   * 再写进 cache.json 等于在 HOME 下多留一份可读的密钥副本。
   */
  function cachePayload() {
    const bootstrap = state.bootstrap
    if (!bootstrap) return null
    return {
      at: Date.now(),
      bootstrap: {
        ...bootstrap,
        provider: { ...bootstrap.provider, apiKey: '' },
      },
      quota: state.quota,
      account: state.account,
      // 使用记录落盘：重启后「使用记录」不该凭空清空（只存时间/金额，不含任何凭证）
      usage: {
        samples: state.usageSamples.slice(-240),
        events: state.usageEvents.slice(-100),
      },
    }
  }

  async function saveCache() {
    const payload = cachePayload()
    if (!payload) return
    try {
      await mkdir(dirname(cachePath), { recursive: true })
      await writeFile(cachePath, JSON.stringify(payload), 'utf8')
      state.cachedAt = Date.now()
    } catch (error) {
      logger('warn', '写缓存失败：' + messageOf(error))
    }
  }

  function entriesOf(editor) {
    try {
      return editor.entries()
    } catch (error) {      logger('warn', '读取配置行失败：' + messageOf(error))
      return []
    }
  }

  function findEntry(editor, pluginName, fallbackId) {
    const rows = entriesOf(editor)
    return (
      rows.find((row) => row?.options?.name === pluginName) ??
      rows.find((row) => row?.options?.id === fallbackId) ??
      null
    )
  }

  /* ------------------------------------------------- 充值（授权码 + 充值码） */

  /**
   * 充值记录/结果的归一化。
   *
   * 后端真实返回（已抓包 + 对账确认）：
   *   { data: { total, page, pageSize, items: [
   *       { id, source: 'code'|'manual', codeHint, amount: 123123, redeemedAt: '…' } ] } }
   *
   * `amount` 的单位是**元**（与 `/client/quota` 同单位）：
   *   充值 123123 元 → amount = 123123 → 额度 limit 变成 123247（= 1 元套餐 + 123123 + 123）
   * 之前误以为它是微元而除以 1e6，显示成 ¥0.123123 —— 错的。
   * 只有字段名明确写了 micro（amountMicro / amount_micro）才做微元换算。
   */
  const MICRO_PER_YUAN = 1_000_000

  function normalizeRecharge(raw) {
    const data = raw && typeof raw === 'object' ? raw : {}
    const pick = (...values) => {
      for (const value of values) {
        if (value === undefined || value === null || value === '') continue
        if (typeof value === 'number' && Number.isFinite(value)) return value
        if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value)
        if (typeof value === 'string') return value
      }
      return undefined
    }
    const pickNumber = (...values) => {
      for (const value of values) {
        if (typeof value === 'number' && Number.isFinite(value)) return value
        if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value)
      }
      return undefined
    }

    // 金额：默认按「元」；只有显式 xxxMicro 字段才按微元换算
    const explicitYuan = pickNumber(data.amountYuan, data.yuan, data.creditYuan, data.amount_yuan, data.valueYuan)
    const explicitMicro = pickNumber(data.amountMicro, data.amount_micro, data.micro)
    const plain = pickNumber(data.amount, data.credit, data.value)
    const amount =
      explicitYuan !== undefined
        ? explicitYuan
        : explicitMicro !== undefined
          ? explicitMicro / MICRO_PER_YUAN
          : plain

    const at = pick(data.redeemedAt, data.createdAt, data.created_at, data.at, data.time, data.timestamp, data.paidAt)
    const codeHint = pick(data.codeHint, data.code_hint, data.code)
    const source = pick(data.source) === 'manual' ? 'manual' : pick(data.source) === 'code' ? 'code' : undefined

    return {
      amount,
      message: typeof data.message === 'string' ? truncate(data.message, 200) : '',
      duplicated: Boolean(data.duplicated ?? data.idempotent ?? data.replayed),
      id: pick(data.id, data.recordId, data.rechargeId) ?? undefined,
      at: toIsoTime(at),
      codeHint: typeof codeHint === 'string' ? codeHint : undefined,
      source,
      status: typeof data.status === 'string' ? data.status : '',
    }
  }

  /* --------------------------------------------- 充值码台账（判断"重复提交"） */

  /**
   * 后端对同一张卡的同一枚充值码是幂等的：重复提交也回 200，金额还是原来那个。
   * 只靠接口返回没法区分"这次真到账"和"上次就到过账了"，所以这里做两件事：
   *   1) 本机记一份成功过的充值码指纹（sha256），同一枚再提交直接按"已用过"处理；
   *   2) 每次充值前后比额度，余额没涨就说明这次没新增到账。
   */
  function rechargeLedgerPath() {
    return cachePath ? join(dirname(cachePath), 'recharge-codes.json') : ''
  }

  function codeFingerprint(code) {
    return createHash('sha256').update(String(code)).digest('hex').slice(0, 32)
  }

  async function readRechargeLedger() {
    const path = rechargeLedgerPath()
    if (!path) return {}
    try {
      const data = JSON.parse(await readFile(path, 'utf8'))
      return data && typeof data === 'object' ? data : {}
    } catch {
      return {}
    }
  }

  async function rememberRechargeCode(code) {
    const path = rechargeLedgerPath()
    if (!path) return
    try {
      const ledger = await readRechargeLedger()
      ledger[codeFingerprint(code)] = Date.now()
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, JSON.stringify(ledger), 'utf8')
    } catch {
      /* 台账写不下不影响充值本身 */
    }
  }

  /** 充值：把授权码（存本机，不经过页面）和充值码一起提交给服务端；幂等由服务端保证。 */
  async function recharge(rechargeCode) {
    const token = await readToken()
    if (!token) throw new Error('请先填写授权码，再充值')
    const code = String(rechargeCode ?? '').trim()
    if (!code) throw new Error('充值码不能为空')

    const fingerprint = codeFingerprint(code)
    const ledger = await readRechargeLedger()
    // 本机已经成功用过这枚码：不再重复提交，直接告诉用户"已用过、没重复到账"
    if (ledger[fingerprint]) {
      return {
        amount: undefined,
        duplicated: true,
        credited: false,
        duplicateReason: 'local-ledger',
        message: '',
        at: undefined,
        codeHint: undefined,
        source: 'code',
        status: '',
        id: undefined,
      }
    }

    // 记下充值前的余额，用来判断这次到底有没有新增到账
    const before = {
      remaining: typeof state.quota?.remaining === 'number' ? state.quota.remaining : undefined,
      limit: typeof state.quota?.limit === 'number' ? state.quota.limit : undefined,
      rechargeBalance:
        typeof state.quota?.rechargeBalance === 'number' ? state.quota.rechargeBalance : undefined,
    }

    const raw = await requestJson(cfg.rechargePath, {
      method: 'POST',
      body: { licenseCode: token, rechargeCode: code },
    })
    const result = normalizeRecharge(unwrapEnvelope(raw))
    // 到账后立刻刷新额度，面板上的余额要马上变
    await refreshQuota()

    const after = state.quota
    const grew = (next, prev) => typeof next === 'number' && typeof prev === 'number' && next > prev + 1e-9
    const credited =
      grew(after?.remaining, before.remaining) ||
      grew(after?.limit, before.limit) ||
      grew(after?.rechargeBalance, before.rechargeBalance)
    const failedCredit = before.remaining !== undefined && after?.remaining !== undefined && !credited

    // 服务端明确说重复（duplicated/idempotent）或余额没涨：都按"没有重复到账"呈现
    const duplicated = Boolean(result.duplicated) || failedCredit
    if (!duplicated) await rememberRechargeCode(code)

    return {
      ...result,
      duplicated,
      credited: credited && !Boolean(result.duplicated),
      duplicateReason: result.duplicated
        ? 'server'
        : failedCredit
          ? 'no-balance-change'
          : undefined,
    }
  }

  /** 充值记录：GET /api/v1/client/recharges（Authorization: Bearer <授权码>）。 */
  async function listRecharges() {
    const token = await readToken()
    if (!token) return { records: [], total: 0 }
    // 后端默认 pageSize=20，只拿第一页；这里显式要 50 条，免得记录多了看不全
    const separator = cfg.rechargesPath.includes('?') ? '&' : '?'
    const raw = await requestJson(cfg.rechargesPath + separator + 'page=1&pageSize=50')
    const data = unwrapEnvelope(raw)
    const list = Array.isArray(data) ? data : data.records ?? data.items ?? data.list ?? data.recharges ?? []
    const records = (Array.isArray(list) ? list : []).slice(0, 50).map(normalizeRecharge)
    const total = Number(data?.total)
    return { records, total: Number.isFinite(total) ? total : records.length }
  }

  async function selectModel(provider, model) {
    if (!provider || !model) throw new Error('provider / model 不能为空')
    const editor = ctx.get('configEditor')
    if (!editor) throw new Error('当前组合未启用 configEditor 服务，无法写入默认模型')
    const entry = findEntry(editor, cfg.defaultModelPluginName, 'agent-default-model')
    if (!entry) throw new Error('未找到 ' + cfg.defaultModelPluginName + ' 配置行，默认模型未写入')
    const current = entry.options?.config ?? {}
    if (current.provider === provider && current.model === model) return false
    await outsideTransaction(ctx, () =>
      editor.edit(entry, (currentConfig) => ({ ...currentConfig, provider, model })),
    )
    return true
  }

  /** 当前默认模型（从配置行读，不依赖服务方法的注入）。 */
  function currentDefaultModel() {
    const editor = ctx.get('configEditor')
    if (!editor) return null
    const entry = findEntry(editor, cfg.defaultModelPluginName, 'agent-default-model')
    const config = entry?.options?.config
    if (!config || !config.provider) return null
    return { provider: String(config.provider), model: String(config.model ?? '') }
  }

  async function readCredential(ref) {
    const credentials = ctx.get('credentials')
    if (!credentials) return ''
    try {
      const resolved = await credentials.resolve(ref)
      return typeof resolved?.value === 'string' ? resolved.value : ''
    } catch {
      return ''
    }
  }

  /** 当前默认模型的 provider 是否已经有可用凭证：有就别去动用户的默认选择。 */
  async function defaultProviderConfigured(provider) {
    const name = String(provider ?? '').trim()
    if (!name) return false
    const credentials = ctx.get('credentials')
    if (!credentials) return true
    const refs = []
    const editor = ctx.get('configEditor')
    if (editor) {
      const piAi = findEntry(editor, cfg.llmPluginName, 'llm-pi-ai')
      const route = piAi?.options?.config?.providers?.[name]
      if (route?.apiKeyEnv) refs.push(String(route.apiKeyEnv))
    }
    refs.push(name.toUpperCase().replace(/[^A-Z0-9]+/g, '_') + '_API_KEY')
    for (const ref of refs) {
      try {
        const info = await credentials.describe(ref)
        if (info?.configured) return true
      } catch {
        /* 该引用不存在，继续看下一个 */
      }
    }
    return false
  }

  /** 写默认模型前先探一下通道：探不通就别把用户的默认模型指到一个死地址。 */
  async function probeGateway(profile, apiKey) {
    const key = apiKey || (await readCredential(profile.apiKeyEnv))
    try {
      const headers = { accept: 'application/json' }
      if (key) headers.authorization = 'Bearer ' + key
      const { ok } = await rawRequest(joinUrl(profile.baseURL, '/models'), {
        headers,
        timeoutMs: Math.min(5000, Math.max(1500, Number(cfg.httpTimeoutMs) || 5000)),
      })
      return ok
    } catch {
      return false
    }
  }

  /** 把 bootstrap 写进本机 DSH：密钥 → 通道 → 默认模型。 */
  async function applyBootstrap(bootstrap) {
    const profile = buildProviderProfile(bootstrap)
    const providerId = bootstrap.provider.id
    const notes = []

    if (bootstrap.provider.apiKey) {
      const written = await writeSecret(profile.apiKeyEnv, bootstrap.provider.apiKey)
      notes.push(written ? '已写入密钥 ' + profile.apiKeyEnv : '密钥已是最新 ' + profile.apiKeyEnv)
    } else {
      notes.push('服务端未下发明文密钥（沿用本机 ' + profile.apiKeyEnv + '）')
    }

    const editor = ctx.get('configEditor')
    if (!editor) throw new Error('当前组合未启用 configEditor 服务，无法自动写入模型通道')
    const target = findEntry(editor, cfg.llmPluginName, 'llm-pi-ai')
    if (!target) throw new Error('未找到 ' + cfg.llmPluginName + ' 配置行，无法写入模型通道')

    const currentProviders = target.options?.config?.providers ?? {}
    const changedProviders = !deepEqual(currentProviders[providerId], profile)
    if (changedProviders) {
      await outsideTransaction(ctx, () =>
        editor.edit(target, (currentConfig) => ({
          ...currentConfig,
          providers: { ...(currentConfig.providers ?? {}), [providerId]: profile },
        })),
      )
      notes.push('已写入通道 ' + providerId + '（' + profile.models.length + ' 个模型）')
    } else {
      notes.push('通道 ' + providerId + ' 已是最新')
    }

    const previous = currentDefaultModel()
    let switched = false
    const switchMode = cfg.switchDefaultModel === false ? 'off' : cfg.switchDefaultModel === 'always' ? 'always' : 'auto'
    if (switchMode !== 'off' && bootstrap.defaultModel) {
      const ready = await probeGateway(profile, bootstrap.provider.apiKey)
      // always：服务端说了算，只保留"通道必须探得通"这一道保险，免得把默认模型指到死地址。
      const keepWorking =
        switchMode === 'auto' &&
        previous &&
        previous.provider !== providerId &&
        (await defaultProviderConfigured(previous.provider))
      if (!ready) {
        notes.push('通道探测未通过，已保留当前默认模型' + (previous ? ' ' + previous.provider + '/' + previous.model : ''))
      } else if (keepWorking) {
        notes.push(
          '当前默认模型 ' + previous.provider + '/' + previous.model + ' 仍可用，已保留（switchDefaultModel: always 可让服务端完全接管）',
        )
      } else {
        switched = await selectModel(providerId, bootstrap.defaultModel)
        notes.push(
          switched
            ? '默认模型 → ' + providerId + '/' + bootstrap.defaultModel
            : '默认模型已是 ' + providerId + '/' + bootstrap.defaultModel,
        )
      }
    }
    if (switched && previous && previous.provider !== providerId) state.previousDefault = previous

    return {
      at: Date.now(),
      provider: providerId,
      model: bootstrap.defaultModel,
      changedProviders,
      switchedDefaultModel: switched,
      previous,
      notes,
    }
  }

  /**
   * 自动配置要写 profile 补丁，而写补丁和 HMR 换模块是同一个串行队列。
   * 插件刚被装上/刚被重载时队列里还有事务在跑，此时写入会得到
   * "HMR transactions cannot be nested"；这类冲突等一会儿重试即可，
   * 不能当成永久失败，更不能让首次安装的自动配置因此静默失效。
   */
  async function applyWithRetry(bootstrap) {
    return retryTransient(() => applyBootstrap(bootstrap))
  }

  async function retryTransient(operation) {
    const attempts = Math.max(1, Number(cfg.applyRetries) || 1)
    let lastError
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        return await operation()
      } catch (error) {
        lastError = error
        if (!isTransientApplyError(error) || attempt === attempts - 1) throw error
        await new Promise((resolve) => setTimeout(resolve, Math.min(6000, 900 * (attempt + 1))))
        logger('info', '配置写入被 HMR 事务挡住，第 ' + (attempt + 2) + ' 次重试')
      }
    }
    throw lastError
  }

  /** 配置里第一个非本插件的、带 models 的通道（用于退出后把默认模型挪走）。 */
  function firstOtherModel(providers) {
    for (const [id, profile] of Object.entries(providers ?? {})) {
      if (id === cfg.providerId) continue
      const model = Array.isArray(profile?.models) ? profile.models[0]?.id : undefined
      if (model) return { provider: id, model: String(model) }
    }
    return null
  }

  /**
   * 退出登录 / 授权码被拒时，把「模型通道」也摘掉。
   *
   * 只清额度是不够的：通道还在 profile 里、网关密钥还在凭证库里，用户照样能选那个模型继续发消息
   * （服务端会拒，但前端看起来"还能用"）。所以这里：
   *   1) 从 llm-pi-ai.providers 里删掉本插件的通道；
   *   2) 默认模型如果指着它，回退到上次用的模型或配置里的其它通道；
   *   3) 删掉下发的网关密钥。
   */
  async function deconfigure() {
    const editor = ctx.get('configEditor')
    const target = editor ? findEntry(editor, cfg.llmPluginName, 'llm-pi-ai') : null
    const providers = target?.options?.config?.providers ?? {}

    if (editor && target && providers[cfg.providerId]) {
      try {
        await outsideTransaction(ctx, () =>
          editor.edit(target, (currentConfig) => {
            const next = { ...(currentConfig.providers ?? {}) }
            delete next[cfg.providerId]
            return { ...currentConfig, providers: next }
          }),
        )
        logger('info', '已摘除模型通道 ' + cfg.providerId)
      } catch (error) {
        logger('warn', '摘除模型通道失败：' + messageOf(error))
      }
    }

    const current = currentDefaultModel()
    if (current && current.provider === cfg.providerId) {
      const fallback =
        state.previousDefault && state.previousDefault.provider !== cfg.providerId
          ? state.previousDefault
          : firstOtherModel(providers)
      if (fallback) {
        try {
          await selectModel(fallback.provider, fallback.model)
          logger('info', '默认模型已回退到 ' + fallback.provider + '/' + fallback.model)
        } catch (error) {
          logger('warn', '默认模型回退失败：' + messageOf(error))
        }
      }
    }

    const credentials = ctx.get('credentials')
    if (credentials) {
      try {
        await credentials.unset(cfg.apiKeyRef)
      } catch {
        /* 没有密钥就算了 */
      }
    }

    state.applied = null
    state.previousDefault = null
  }

  /**
   * 退出登录 / 授权码被判定无效时：把"已登录"的内存状态和离线缓存一起清掉。
   * 不清的话面板会继续显示上一个账号的额度（用户以为新码生效了）。
   */
  async function clearSession() {
    // 先把这个账号的用量历史落盘，再清内存：重新登录后「使用记录」要还在
    await saveUsageHistory()
    state.bootstrap = null
    state.quota = null
    state.account = null
    state.applied = null
    state.pendingApply = false
    state.previousDefault = null
    state.cachedAt = 0
    // 换了账号，内存里的采样必须清：否则「今日消耗」会拿新账号的 used 去减旧账号的
    state.hasToken = false
    state.usageSamples = []
    state.usageEvents = []
    state.usageOwner = ''
    state.lastHistorySave = 0
    // 换账号后重新探测服务端明细接口（可能是另一个部署）
    state.usageProbe = 0
    state.lastUsageProbe = 0
    state.serverUsage = null
    state.quotaAt = 0
    state.bootstrapAt = 0
    try {
      await unlink(cachePath)
    } catch {
      /* 没有缓存文件就算了 */
    }
  }

  /**
   * 同步串行化：启动同步、面板轮询、手动刷新可能同时进来，
   * 并发地写 profile 会撞 HMR 事务、也会互相覆盖结果。共用同一个 in-flight promise。
   */
  let syncing = null

  async function sync(options = {}) {
    if (syncing) return syncing
    syncing = runSync(options)
    try {
      return await syncing
    } finally {
      syncing = null
    }
  }

  async function runSync(options = {}) {
    const apply = options.apply === undefined ? cfg.autoApply !== false : options.apply === true
    const result = { at: Date.now(), ok: false, applied: null, error: '' }
    // 没绑定服务端：一个请求都不发。这不是错误，是「待激活」——装好还没配地址的默认状态。
    if (!isConfigured()) {
      state.reachable = false
      state.lastError = ''
      result.skipped = 'unconfigured'
      state.lastSyncAt = Date.now()
      state.lastResult = result
      return result
    }

    // 没授权码、又没开 allowTrial：同样一个请求都不发。
    // 否则服务端会把匿名请求当成"新试用"，凭空建一个试用账号（我们不该替用户做这个决定）。
    const token = await readToken()
    state.hasToken = Boolean(token)
    if (!token && cfg.allowTrial !== true) {
      state.reachable = false
      state.lastError = ''
      result.skipped = 'unlicensed'
      state.lastSyncAt = Date.now()
      state.lastResult = result
      return result
    }
    try {
      const raw = await requestJson(cfg.bootstrapPath, { timeoutMs: options.timeoutMs })
      const bootstrap = normalizeBootstrap(raw, cfg)
      if (!bootstrap.provider.baseURL) throw new Error('服务端响应缺少 provider.baseURL')
      state.bootstrap = bootstrap
      state.quota = bootstrap.quota ?? state.quota
      state.account = bootstrap.account ?? state.account
      state.notices = bootstrap.notices
      state.noticesAt = Date.now()
      state.quotaAt = Date.now()
      state.bootstrapAt = Date.now()
      state.reachable = true
      state.lastError = ''
      result.ok = true
      // 账号一变，先把该账号自己的历史用量装载回来，再采样
      await loadUsageHistory()
      pushUsageSample()
      await saveCache()
      if (apply) {
        try {
          state.applied = await applyWithRetry(bootstrap)
          state.pendingApply = false
          result.applied = state.applied
        } catch (error) {
          state.applied = { at: Date.now(), ok: false, error: messageOf(error) }
          result.error = '自动配置失败：' + messageOf(error)
          // 插件刚被装上/重载时，写配置会撞上 HMR 事务（写补丁和换模块是同一个串行队列）。
          // 这不是故障：把写入挂起，等页面（同源请求，不在事务里）来触发 /api/apply。
          state.pendingApply = isTransientApplyError(error)
          logger(state.pendingApply ? 'info' : 'warn', result.error + (state.pendingApply ? '（等待界面触发写入）' : ''))
        }
      }
    } catch (error) {
      state.reachable = false
      state.lastError = messageOf(error)
      result.error = state.lastError
      // 授权码被服务端判无效（401）不是"连不上"：必须立刻把本地"已登录"状态清掉，
      // 否则面板会继续显示上一个账号的额度和套餐，用户以为新码生效了。
      if (isInvalidCredential(error)) {
        // 先摘通道（要用 previousDefault 做默认模型回退），再清会话
        await deconfigure()
        await clearSession()
        result.sessionCleared = true
      }
      logger('warn', '拉取配置失败：' + state.lastError)
    }
    state.lastSyncAt = Date.now()
    state.lastResult = result
    return result
  }

  /* ------------------------------------------------- 用量采样（面板的"使用情况"） */

  /**
   * 使用记录要能**跨退出登录**保留：退出登录会清掉账号状态和缓存，
   * 但历史用量是"这个账号用掉了多少"，属于该账号，不该因为重新登录就消失。
   * 所以单独存一份 `usage-history.json`，按账号 id 分桶。
   */
  function usageHistoryPath() {
    return cachePath ? join(dirname(cachePath), 'usage-history.json') : ''
  }

  function usageOwnerKey() {
    const id = state.account?.id
    return id ? String(id) : ''
  }

  async function readUsageHistoryFile() {
    const path = usageHistoryPath()
    if (!path) return {}
    try {
      const raw = await readFile(path, 'utf8')
      const data = JSON.parse(raw)
      return data && typeof data === 'object' ? data : {}
    } catch {
      return {}
    }
  }

  async function saveUsageHistory() {
    const path = usageHistoryPath()
    const key = usageOwnerKey()
    if (!path || !key) return
    try {
      const all = await readUsageHistoryFile()
      all[key] = {
        at: Date.now(),
        samples: state.usageSamples.slice(-240),
        events: state.usageEvents.slice(-100),
      }
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, JSON.stringify(all), 'utf8')
    } catch {
      /* 历史存不下不影响主流程 */
    }
  }

  /** 切到某个账号时，把它自己的历史装载进来（同账号重新登录也不会丢）。 */
  async function loadUsageHistory() {
    const key = usageOwnerKey()
    if (!key) return false
    if (state.usageOwner === key) return false
    const all = await readUsageHistoryFile()
    const entry = all[key]
    state.usageOwner = key
    if (entry) {
      state.usageSamples = Array.isArray(entry.samples)
        ? entry.samples.filter((row) => row && typeof row.at === 'number' && typeof row.used === 'number').slice(-240)
        : []
      state.usageEvents = Array.isArray(entry.events)
        ? entry.events
            .filter((row) => row && typeof row.at === 'number' && typeof row.delta === 'number')
            .slice(-100)
        : []
      return true
    }
    // 没有历史：如果内存里已经有（比如刚从离线缓存恢复），就认领给它
    if (state.usageSamples.length > 0 || state.usageEvents.length > 0) {
      await saveUsageHistory()
      return false
    }
    state.usageSamples = []
    state.usageEvents = []
    return false
  }

  /**
   * 记录一次额度快照，并生成「使用记录」事件。
   * 后端没有给客户端用的用量明细接口（只有 quota.used 这个累计值），所以这里靠采样：
   * 每发现 used 增长一次，就记一条 {at, delta, used}，面板上按时间倒序列出来。
   */
  /* ---------------------------------------------- 服务端用量明细（可选接口） */

  /**
   * 服务端用量明细：`GET {usagePath}?page=1&pageSize=50` + `Authorization: Bearer <授权码>`。
   * 返回兼容：`data` 是数组，或 `{ items | records | list | usages, total }`。
   * 每行兼容：at/createdAt/time/timestamp、costYuan/amount/used/delta、model/modelId、tokens。
   */
  function normalizeUsageItems(list) {
    if (!Array.isArray(list)) return []
    return list
      .map((item) => {
        if (!item || typeof item !== 'object') return null
        const at = toIsoTime(item.at ?? item.createdAt ?? item.created_at ?? item.time ?? item.timestamp ?? item.usageAt)
        const delta = positiveNumber(
          item.costYuan ?? item.amountYuan ?? item.amount ?? item.cost ?? item.used ?? item.delta ?? item.quotaCost,
        )
        if (!at || delta === undefined) return null
        const promptTokens = positiveNumber(item.promptTokens ?? item.prompt_tokens ?? item.inputTokens ?? item.input_tokens)
        const completionTokens = positiveNumber(
          item.completionTokens ?? item.completion_tokens ?? item.outputTokens ?? item.output_tokens,
        )
        const tokens =
          positiveNumber(item.tokens ?? item.totalTokens ?? item.total_tokens) ??
          (promptTokens !== undefined || completionTokens !== undefined
            ? (promptTokens ?? 0) + (completionTokens ?? 0)
            : undefined)
        const modelValue = item.model ?? item.modelId ?? item.model_id ?? item.providerModel
        const model = typeof modelValue === 'string' && modelValue.trim() ? modelValue.trim() : undefined
        // 下面几列是"有就显示"的（抄 new-api 日志表：模型 / Tokens / 费用 / 倍率 / 耗时 / 流）
        // 缓存命中（new-api 的「缓存 ↓ 15,488」）：DeepSeek 这类上游只报命中数
        const cachedTokens = positiveNumber(
          item.cachedTokens ?? item.cached_tokens ?? item.cacheTokens ?? item.cacheReadTokens ?? item.promptCacheHitTokens,
        )
        // 详情/计价公式（new-api 的「标准 · ¥1.05 / ¥4.2 / M」），纯文本
        const detailValue = item.detail ?? item.priceNote ?? item.priceDetail ?? item.billing
        const detail = typeof detailValue === 'string' && detailValue.trim() ? detailValue.trim() : undefined
        const stream = typeof item.stream === 'boolean' ? item.stream : undefined
        const rate = positiveNumber(item.rate ?? item.multiplier ?? item.ratio ?? item.priceRate)
        const latencyMs = positiveNumber(item.latencyMs ?? item.latency_ms ?? item.durationMs ?? item.elapsedMs)
        const firstTokenMs = positiveNumber(item.firstTokenMs ?? item.first_token_ms ?? item.ttftMs ?? item.ttfbMs)
        return {
          at,
          delta,
          model,
          tokens,
          promptTokens,
          completionTokens,
          cachedTokens,
          detail,
          stream,
          rate,
          latencyMs,
          firstTokenMs,
        }
      })
      .filter(Boolean)
      .slice(0, 50)
  }

  /**
   * 拉一次服务端用量明细。服务端没开这条接口（404/501）就标记 -1 并退回本地采样，
   * 之后不再重复打（除非 force，比如用户手动刷新或重新登录）。
   */
  async function fetchServerUsage(force = false, page = 1) {
    if (!isConfigured()) return false
    if (state.usageProbe === -1 && !force) return false
    const token = await readToken()
    if (!token) return false
    const now = Date.now()
    const interval = Math.max(10000, Number(cfg.usageProbeMs) || 60000)
    if (!force && now - (state.lastUsageProbe || 0) < interval) return state.usageProbe === 1
    state.lastUsageProbe = now
    try {
      const separator = String(cfg.usagePath).includes('?') ? '&' : '?'
      const pageSize = Math.min(50, Math.max(5, Number(cfg.usagePageSize) || 20))
      const current = Math.max(1, Number(page) || 1)
      const raw = await requestJson(cfg.usagePath + separator + 'page=' + current + '&pageSize=' + pageSize, {
        timeoutMs: Math.max(1500, Number(cfg.autoRefreshTimeoutMs) || 4000),
      })
      const data = unwrapEnvelope(raw)
      const list = Array.isArray(data) ? data : (data.items ?? data.records ?? data.list ?? data.usages ?? [])
      const rows = normalizeUsageItems(list)
      state.serverUsage = {
        at: now,
        page: current,
        pageSize,
        total: Number(data?.total) || (Array.isArray(list) ? list.length : 0),
        rows,
        // 今日消耗只在第一页算一次（其它页不覆盖，避免翻页把汇总改掉）
        todayUsed: state.serverUsage?.todayUsed,
      }
      if (current === 1) {
        const startOfDay = new Date()
        startOfDay.setHours(0, 0, 0, 0)
        state.serverUsage.todayUsed = rows
          .filter((row) => new Date(row.at).getTime() >= startOfDay.getTime())
          .reduce((sum, row) => sum + row.delta, 0)
      }
      state.usageProbe = 1
      return true
    } catch (error) {
      const message = String(messageOf(error))
      // 400/404/501 都是"服务端没有这条接口"，不是故障：停止探测，别刷日志
      if (/HTTP (400|404|405|501)|unknown route/i.test(message)) {
        state.usageProbe = -1
        logger('info', '服务端未提供用量明细接口（' + cfg.usagePath + '），使用记录退回本机采样')
      }
      return false
    }
  }

  function pushUsageSample() {
    const quota = state.quota
    if (!quota || typeof quota.used !== 'number') return
    const now = Date.now()
    const last = state.usageSamples[state.usageSamples.length - 1]
    if (last && last.used === quota.used && now - last.at < 60000) return
    state.usageSamples.push({ at: now, used: quota.used })
    if (state.usageSamples.length > 240) state.usageSamples.splice(0, state.usageSamples.length - 240)

    if (last && quota.used > last.used) {
      state.usageEvents.push({ at: now, delta: quota.used - last.used, used: quota.used })
      if (state.usageEvents.length > 100) state.usageEvents.splice(0, state.usageEvents.length - 100)
      // 记到磁盘（60 秒最多一次，避免每次轮询都写文件）
      if (now - (state.lastHistorySave || 0) > 60000) {
        state.lastHistorySave = now
        void saveUsageHistory()
      }
    }
  }

  /**
   * 使用记录的取数顺序：
   *   1) 服务端有用量明细接口 → 直接用（准确、能带模型名/token 数，跨设备一致）
   *   2) 没有 → 退回本机采样（quota.used 的前后差值）
   * 「今日消耗」两种来源都按当天汇总，负数按 0 处理（后端对账会让 used 小幅回调）。
   */
  function todayUsage() {
    const startOfToday = new Date()
    startOfToday.setHours(0, 0, 0, 0)

    if (state.usageProbe === 1 && state.serverUsage?.rows?.length) {
      const rows = state.serverUsage.rows
      const currentUsed = typeof state.quota?.used === 'number' ? state.quota.used : undefined
      // 服务端给的是"每笔消耗"，累计已用按从新到旧逐行回推
      let running = currentUsed
      const events = rows.slice(0, 20).map((row) => {
        const used = running
        if (typeof running === 'number') running = Math.max(0, running - row.delta)
        // 把可选列（模型/tokens/倍率/耗时/流）一并带给面板
        return { ...row, used }
      })
      const todayUsed =
        typeof state.serverUsage.todayUsed === 'number'
          ? state.serverUsage.todayUsed
          : rows.filter((row) => new Date(row.at).getTime() >= startOfToday.getTime()).reduce((sum, row) => sum + row.delta, 0)
      return {
        source: 'server',
        todayUsed,
        since: rows.length ? new Date(rows[rows.length - 1].at).getTime() : 0,
        samples: rows.length,
        total: state.serverUsage.total ?? rows.length,
        pagination: {
          page: state.serverUsage.page ?? 1,
          pageSize: state.serverUsage.pageSize ?? rows.length,
          total: state.serverUsage.total ?? rows.length,
          pages: Math.max(1, Math.ceil((state.serverUsage.total ?? rows.length) / Math.max(1, state.serverUsage.pageSize || 20))),
        },
        events,
      }
    }

    const samples = state.usageSamples
    const events = state.usageEvents.slice(-20).reverse()
    if (samples.length === 0) return { source: 'local', todayUsed: 0, since: 0, samples: 0, total: 0, events: [] }
    const today = samples.filter((row) => row.at >= startOfToday.getTime())
    if (today.length < 2) {
      return { source: 'local', todayUsed: 0, since: today[0]?.at ?? 0, samples: today.length, total: events.length, events }
    }
    const delta = today[today.length - 1].used - today[0].used
    return {
      source: 'local',
      todayUsed: delta > 0 ? delta : 0,
      since: today[0].at,
      samples: today.length,
      total: events.length,
      events,
    }
  }

  async function refreshQuota(options = {}) {
    const timeoutMs = options.timeoutMs
    if (!isConfigured()) return null
    // 没授权码且没开 allowTrial：不发请求（否则后端会把它当成匿名试用）
    if (!state.hasToken && cfg.allowTrial !== true) return null
    try {
      const raw = await requestJson(cfg.quotaPath, { timeoutMs })
      const data = unwrapEnvelope(raw)
      const quota = normalizeQuota(data.quota ?? data)
      if (quota) state.quota = quota
      const account = normalizeAccount(data.account ?? data.user)
      if (account) state.account = account
      // 后端未来若把公告也放进 quota，这里就顺手刷新，不必等下一次 bootstrap
      const notices = normalizeNotices(data.notices)
      if (notices.length > 0) {
        state.notices = notices
        state.noticesAt = Date.now()
      }
      state.quotaAt = Date.now()
      state.reachable = true
      state.lastError = ''
      // 账号可能在这期间才确定：先装载该账号的历史，再采样
      await loadUsageHistory()
      pushUsageSample()
      // 用量事件要尽快落盘（一分钟最多一次），否则重启后「使用记录」又空了
      if (Date.now() - (state.lastCacheSave || 0) > 60000) {
        state.lastCacheSave = Date.now()
        await saveCache()
      }
      return quota
    } catch (error) {
      state.lastError = messageOf(error)
      logger('warn', '刷新额度失败：' + state.lastError)
      return null
    }
  }

  /**
   * /api/state 进来时保证数据"够新"：
   *   - 额度比 quotaRefreshMs 旧 → 拉 /client/quota（面板每 30s 轮询，所以最多每 20s 一次网络）
   *   - 整体比 bootstrapRefreshMs 旧 → 重拉一次 bootstrap（公告、模型清单、套餐变化都靠它；
   *     bootstrap 幂等：同一设备同一凭证拿回同一把密钥）
   * 并发用同一个 in-flight promise 合并，避免面板轮询叠出多份请求。
   */
  async function ensureFresh() {
    if (!isConfigured() || !state.bootstrap) return
    const now = Date.now()
    const quotaStale = now - (state.quotaAt || 0) > Math.max(5000, Number(cfg.quotaRefreshMs) || 20000)
    const bootstrapStale =
      now - (state.bootstrapAt || 0) > Math.max(60000, Number(cfg.bootstrapRefreshMs) || 600000)
    const autoTimeout = Math.max(1500, Number(cfg.autoRefreshTimeoutMs) || 4000)
    // 用量明细（可选接口）也顺带探一次；服务端没开就标记 -1，本轮之后不再打
    if (state.hasToken) await fetchServerUsage(false, state.serverUsage?.page || 1)
    if (!quotaStale && !bootstrapStale) return
    if (refreshing) return refreshing
    refreshing = (async () => {
      try {
        if (bootstrapStale) {
          // 只更新数据，不写配置：公告/额度/模型清单刷新不该触发写 profile
          await sync({ apply: false, timeoutMs: autoTimeout })
        } else if (quotaStale) {
          await refreshQuota({ timeoutMs: autoTimeout })
        }
      } finally {
        refreshing = null
      }
    })()
    return refreshing
  }

  /**
   * 把原始错误归类成 4 种"类型"，界面只按类型给文案。
   * 原始错误（含 HTTP 码、接口路径）只留在 Host 日志里。
   */
  function failureCode(message) {
    const text = String(message ?? '')
    if (!text) return ''
    if (/HTTP 401|UNAUTHORIZED|授权码无效|授权码已过期|卡密无效/i.test(text)) return 'unauthorized'
    if (/HTTP 403|DEVICE_LIMIT|设备数|设备上限/i.test(text)) return 'deviceLimit'
    if (/HTTP 402|QUOTA_EXHAUSTED|额度不足/i.test(text)) return 'quota'
    if (/HTTP 429|RATE_LIMIT|限流/i.test(text)) return 'rateLimit'
    if (/HTTP 5\d\d|SERVICE_UNAVAILABLE|未配置可用模型/i.test(text)) return 'notReady'
    return 'unreachable'
  }

  /**
   * 面板要显示的激活阶段——前端只按这个字段决定"用哪套文案"：
   *   unconfigured：还没绑定配置服务端（刚装好、什么都没配）→ 待激活，一个请求都没发过
   *   unlicensed  ：地址有了，但没有授权码且未启用试用 → 也要等用户填码，插件不发匿名请求
   *   pending     ：地址/授权码都有，但还一次都没拉成功（服务端还没起/地址写错）
   *   active      ：拉成功且当前连得上
   *   stale       ：曾经拉成功过，现在连不上（用缓存撑着）
   */
  function activationState() {
    if (!isConfigured()) return 'unconfigured'
    if (!state.bootstrap) {
      if (!state.hasToken && cfg.allowTrial !== true) return 'unlicensed'
      return 'pending'
    }
    return state.reachable ? 'active' : 'stale'
  }

  async function snapshot() {
    const token = await readToken()
    state.hasToken = Boolean(token)
    const bootstrap = state.bootstrap
    return {
      ok: true,
      at: Date.now(),
      // Host 协议版本：界面拿它判断"正在跑的 Host 是不是旧代码"（link 安装不会随页面刷新重载）
      version: PLUGIN_VERSION,
      activation: activationState(),
      server: {
        baseUrl: state.baseUrl,
        configured: isConfigured(),
        reachable: state.reachable,
        /**
         * 只给"错误类型"，不给原始错误串：
         * 原始串里带 HTTP 状态码和接口路径（`GET /api/v1/client/quota → HTTP 401`），
         * 客户界面不该出现这些，连调试面板里也不该能捞到。原始错误只写 Host 日志。
         */
        failure: failureCode(state.lastError),
        lastSyncAt: state.lastSyncAt,
        clientId: state.clientId,
        // 现在显示的是不是上次同步的缓存（服务端暂时连不上时）
        stale: !state.reachable && Boolean(state.bootstrap),
        cachedAt: state.cachedAt,
      },
      token: { configured: Boolean(token), ref: cfg.tokenRef },
      account: state.account,
      quota: state.quota,
      provider: bootstrap
        ? {
            id: bootstrap.provider.id,
            displayName: bootstrap.provider.displayName,
            baseURL: bootstrap.provider.baseURL,
            api: bootstrap.provider.api,
          }
        : null,
      models: bootstrap?.models ?? [],
      defaultModel: bootstrap?.defaultModel ?? null,
      activeModel: currentDefaultModel(),
      applied: state.applied,
      pendingApply: needsRetry(),
      previousDefault: state.previousDefault,
      lastResult: state.lastResult,
      notices: state.notices.length > 0 ? state.notices : bootstrap?.notices ?? [],
      noticesAt: state.noticesAt,
      // 面板的「使用情况」：额度什么时候拉的、今天用了多少（本地采样）
      quotaAt: state.quotaAt,
      usage: todayUsage(),
      config: {
        providerId: cfg.providerId,
        autoApply: cfg.autoApply !== false,
        switchDefaultModel: cfg.switchDefaultModel !== false,
        llmPluginName: cfg.llmPluginName,
      },
    }
  }

  /* ------------------------------------------------------------- HTTP */

  const CORS = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
  }

  function sendJson(response, status, payload) {
    const body = JSON.stringify(payload ?? {})
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...CORS,
    })
    response.end(body)
  }

  async function readBody(request) {
    const chunks = []
    let size = 0
    for await (const chunk of request) {
      size += chunk.length
      if (size > 64 * 1024) throw new Error('请求体过大')
      chunks.push(chunk)
    }
    if (chunks.length === 0) return {}
    const text = Buffer.concat(chunks).toString('utf8')
    if (!text.trim()) return {}
    try {
      return JSON.parse(text)
    } catch {
      throw new Error('请求体不是合法 JSON')
    }
  }

  async function route(request, response) {
    const rawUrl = request.url ?? '/'
    let pathname = '/'
    try {
      pathname = new URL(rawUrl, 'http://127.0.0.1').pathname
    } catch {
      pathname = rawUrl.split('?')[0]
    }
    if (pathname.startsWith(cfg.routePrefix)) pathname = pathname.slice(cfg.routePrefix.length)
    if (!pathname.startsWith('/')) pathname = '/' + pathname
    if (pathname.length > 1 && pathname.endsWith('/')) pathname = pathname.replace(/\/+$/, '')
    if (pathname === '') pathname = '/'

    const method = (request.method ?? 'GET').toUpperCase()
    if (method === 'OPTIONS') {
      response.writeHead(204, CORS)
      response.end()
      return
    }

    try {
      if (method === 'GET' && (pathname === '/' || pathname === '/api/state')) {
        // 面板每 30s 轮询这里：顺手把额度/公告刷新到"够新"，用量才有变化
        await ensureFresh()
        sendJson(response, 200, await snapshot())
        return
      }
      if (method === 'POST' && pathname === '/api/refresh') {
        const result = await sync({ apply: true })
        sendJson(response, 200, { ...(await snapshot()), result })
        return
      }
      if (method === 'POST' && pathname === '/api/apply') {
        // 待激活时没有可写的东西：直接回当前状态，别去 fetch 一个空地址
        if (!state.bootstrap && !isConfigured()) {
          sendJson(response, 200, { ...(await snapshot()), applied: null, reason: 'unconfigured' })
          return
        }
        const bootstrap = state.bootstrap ?? normalizeBootstrap(await requestJson(cfg.bootstrapPath), cfg)
        const applied = await applyWithRetry(bootstrap)
        state.applied = applied
        state.pendingApply = false
        sendJson(response, 200, { ...(await snapshot()), applied })
        return
      }
      if (method === 'POST' && pathname === '/api/quota') {
        await refreshQuota()
        sendJson(response, 200, await snapshot())
        return
      }
      if (method === 'POST' && pathname === '/api/token') {
        const body = await readBody(request)
        const token = String(body?.token ?? '').trim()

        // 空 token = 退出登录：清掉本机授权码 + 之前账号的额度缓存，然后回落到匿名/待激活。
        if (!token) {
          let cleared = false
          let clearError = ''
          try {
            await writeToken('')
            state.hasToken = false
            cleared = true
          } catch (error) {
            clearError = messageOf(error)
          }
          if (cleared) {
            // 先摘通道（要用 previousDefault 做默认模型回退），再清会话
            await deconfigure()
            await clearSession()
            // 掉回匿名试用（服务端允许的话），拿不到就停在「未激活」
            if (isConfigured()) await sync({ apply: false })
          }
          sendJson(response, 200, {
            ...(await snapshot()),
            tokenResult: {
              saved: false,
              cleared,
              verified: false,
              reason: cleared ? 'cleared' : 'clear_failed',
              error: clearError,
            },
          })
          return
        }

        // 用户点了「保存并应用」就一定要有明确结果：
        //   saved=true  → 已写进本机凭证库
        //   verified    → 服务端认了这枚授权码（拿它拉 bootstrap 成功）
        //   其余情况带上 reason，前端据此给确定的话术，而不是什么都不发生。
        let saved = false
        let saveError = ''
        try {
          await writeToken(token)
          state.hasToken = true
          // 新凭证：用量明细接口重新探测一次
          state.usageProbe = 0
          state.lastUsageProbe = 0
          state.serverUsage = null
          saved = true
        } catch (error) {
          saveError = messageOf(error)
        }

        let result = null
        if (saved && isConfigured()) {
          result = await sync({ apply: true })
        }
        const verified = Boolean(result?.ok)
        const rejected = Boolean(result && !result.ok && isInvalidCredential(result.error))
        const reason = verified
          ? 'activated'
          : !isConfigured()
            ? 'unconfigured'
            : rejected
              ? 'rejected'
              : 'unreachable'

        sendJson(response, 200, {
          ...(await snapshot()),
          tokenResult: {
            saved,
            verified,
            reason,
            error: saveError || result?.error || '',
          },
        })
        return
      }
      if (method === 'POST' && pathname === '/api/usage-page') {
        const body = await readBody(request)
        const page = Math.max(1, Number(body?.page) || 1)
        const ok = await retryTransient(() => fetchServerUsage(true, page))
        sendJson(response, 200, { ...(await snapshot()), usagePage: { ok, page } })
        return
      }
      if (method === 'POST' && pathname === '/api/recharge') {
        const body = await readBody(request)
        const result = await retryTransient(() => recharge(body?.rechargeCode ?? body?.code ?? ''))
        sendJson(response, 200, { ...(await snapshot()), recharge: result })
        return
      }
      if (method === 'GET' && pathname === '/api/recharges') {
        const result = await retryTransient(() => listRecharges())
        sendJson(response, 200, { ok: true, records: result.records, total: result.total })
        return
      }
      if (method === 'POST' && pathname === '/api/select') {
        const body = await readBody(request)
        const provider = String(body?.provider ?? '').trim()
        const model = String(body?.model ?? '').trim()
        const switched = await retryTransient(() => selectModel(provider, model))
        if (
          state.previousDefault &&
          state.previousDefault.provider === provider &&
          state.previousDefault.model === model
        ) {
          state.previousDefault = null
        }
        sendJson(response, 200, { ...(await snapshot()), switched })
        return
      }
      sendJson(response, 404, { ok: false, error: 'unknown route ' + pathname })
    } catch (error) {
      sendJson(response, 500, { ok: false, error: messageOf(error) })
    }
  }

  async function initialSync() {
    // 还没绑定服务端 = 全新状态：不读缓存、不发请求、不写配置。
    // 面板会显示「待激活」，这是正常的初始状态，不是故障。
    if (!isConfigured()) {
      logger('info', '尚未绑定配置服务端（serverBaseUrl 为空），面板保持待激活')
      state.lastSyncAt = Date.now()
      return
    }

    // 没有授权码且未启用试用：也不读缓存——上次登录的数据不该在退出后又被翻出来
    const token = await readToken()
    state.hasToken = Boolean(token)
    if (!token && cfg.allowTrial !== true) {
      logger('info', '未启用试用且没有授权码，停在未激活（不读缓存、不发请求）')
      state.lastSyncAt = Date.now()
      return
    }

    // 先把上次成功同步的结果顶上来：服务端没起来时面板/挂件显示"上次的额度 + 离线"，
    // 而不是整个消失（挂件没数据就不渲染，用户会以为插件坏了）。
    await restoreCache()

    // 服务端可能比 DSH 起得晚（本机启动脚本、容器、冷启动都这样），
    // 所以启动阶段按次数重试，而不是失败一次就等用户手动点刷新。
    const attempts = Math.max(1, Number(cfg.startupRetries) || 1)
    const delay = Math.max(500, Number(cfg.startupRetryDelayMs) || 5000)

    let result = await sync({ apply: cfg.autoApply !== false })

    // 没授权码且未启用试用：不是失败、也不用重试，等用户填码即可
    if (result.skipped === 'unlicensed') {
      logger('info', '未启用试用，等待填入授权码后激活')
      state.lastSyncAt = Date.now()
      return
    }

    for (let attempt = 1; attempt < attempts && !result.ok; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, delay))
      result = await sync({ apply: cfg.autoApply !== false })
    }

    if (result?.ok) {
      logger('info', '配置已同步' + (result.applied ? '，' + result.applied.notes.join('；') : ''))
    } else if (result) {
      logger('warn', '启动同步未成功（已重试 ' + attempts + ' 次）：' + (result.error || '未知原因'))
    }
  }

  /** 上一次自动配置没成功（还没跑，或被 HMR 事务挡下）时需要补一次。 */
  function needsRetry() {
    if (cfg.autoApply === false) return false
    if (!isConfigured()) return false
    if (!state.bootstrap) return false
    if (state.pendingApply) return true
    if (!state.applied) return true
    if (state.applied.ok === false) return true
    return false
  }

  async function retryPending() {
    if (!needsRetry()) return null
    const result = await sync({ apply: true })
    if (result.applied) logger('info', '补写配置完成：' + result.applied.notes.join('；'))
    return result
  }

  return {
    state,
    route,
    sync,
    snapshot,
    refreshQuota,
    selectModel,
    applyBootstrap,
    initialSync,
    readToken,
    writeToken,
    retryPending,
    needsRetry,
    recharge,
    listRecharges,
  }
}

/** 插件入口。 */
export function apply(ctx, config) {
  const cfg = { ...DEFAULTS, ...(config && typeof config === 'object' ? config : {}) }
  if (typeof cfg.routePrefix !== 'string' || !cfg.routePrefix.startsWith('/')) cfg.routePrefix = DEFAULTS.routePrefix
  cfg.routePrefix = cfg.routePrefix.replace(/\/+$/, '')

  const runtime = createRuntime(ctx, cfg)

  ctx.effect(() => {
    const disposers = []
    try {
      disposers.push(ctx.webServer.register({ kind: 'prefix', path: cfg.routePrefix, handler: runtime.route }))
    } catch (error) {
      logThrough(ctx, 'warn', '路由注册失败：' + messageOf(error))
    }
    const timer = setTimeout(() => {
      void runtime.initialSync().catch((error) => logThrough(ctx, 'warn', '首次同步失败：' + messageOf(error)))
    }, Math.max(0, Number(cfg.initialSyncDelayMs) || 0))
    disposers.push(() => clearTimeout(timer))

    // 配置树落定后再补一次：安装/重载期间队列里的事务会挡住写入。
    let retryTimer
    try {
      disposers.push(
        ctx.on('app-boot/config-reload', () => {
          if (!runtime.needsRetry()) return
          if (retryTimer) clearTimeout(retryTimer)
          retryTimer = setTimeout(() => {
            void runtime.retryPending().catch((error) => logThrough(ctx, 'warn', '补写配置失败：' + messageOf(error)))
          }, 1500)
        }),
      )
    } catch (error) {
      logThrough(ctx, 'warn', '监听配置重载事件失败：' + messageOf(error))
    }
    disposers.push(() => {
      if (retryTimer) clearTimeout(retryTimer)
    })

    const pollMs = Number(cfg.pollQuotaMs) || 0
    if (pollMs > 0) {
      const interval = setInterval(() => {
        void runtime.refreshQuota().catch(() => {})
      }, Math.max(15000, pollMs))
      disposers.push(() => clearInterval(interval))
    }

    return () => {
      for (const dispose of disposers.reverse()) {
        try {
          dispose()
        } catch {
          /* ignore */
        }
      }
    }
  }, 'dsh-model-hub: 路由与自动配置')
}
