/**
 * dsh-model-hub · Client 半边
 *
 * 产品形态很窄，只有三块 UI：
 *   1. 侧边栏「模型额度」面板（sidebar.panellist 图标 + main 页）——额度、账号、授权码。
 *   2. 输入框下方的额度小挂件（conversation.composer.dock），点一下打开面板。
 *   3. 首装补写触发器（shell.overlay，渲染 null，用户不可见）。
 *
 * 数据一律经 Host 同源接口取得（/dsh-model-hub/api/*）：浏览器不直连配置服务端，
 * 不出现跨域，密钥也不进页面。
 *
 * 视觉约定（改样式前先读仓库根的《前端修改指南.md》）：
 *   - 颜色只用宿主设计令牌 var(--dsw-alias-…)，不写死色值：宿主亮/暗主题是两套值，
 *     面板里写死 #fff 在暗色下会瞎；需要"淡一点的底色"一律用 color-mix 混合 label-primary。
 *   - 控件尺寸对齐宿主：按钮 30px / 圆角 8px，输入框 36px / 圆角 12px，卡片圆角 16px。
 *   - 强调色用 --dsw-alias-link（DeepSeek 蓝），主按钮用 --dsw-alias-button-primary-fill
 *     （宿主是黑白主按钮，不要改成彩色）。
 *   - 类名一律 dsmh- 前缀；样式由每个可见组件自己渲染 <Styles/>（挂件先于面板出现）。
 *   - 数字走 tabular-nums，指标用「万/亿」压缩，绝不出现 200.0 万或裸 0%。
 */

window.__ModuleLoader__.load({
  id: 'dsh-model-hub',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useCallback } = React

    const NS = 'dsh-model-hub'
    const PANEL_ID = 'model-hub'
    /** 与 Host 的 PLUGIN_VERSION 保持一致：不一致说明 Host 还是旧代码 */
    const CLIENT_VERSION = '1.3.0'
    const API_ROOT = '/dsh-model-hub/api/'

    /** 额度告警阈值：>=80% 提醒，>=95% 视为告急。 */
    const WARN_RATIO = 0.8
    const DANGER_RATIO = 0.95

    /** 面板数据轮询（10s：额度/用量要能"看着在动"）；挂件比面板慢，因为它一直挂在输入框上。 */
    const PAGE_POLL_MS = 10000
    const CHIP_POLL_MS = 60000

    /* ------------------------------------------------------------ 文案 */

    const ZH = {
      'panel.title': '模型额度',
      'panel.subtitle': '模型通道由服务端自动下发，装好就能直接用',
      'panel.refresh': '刷新',
      'panel.reapply': '重新应用配置',
      'panel.loading': '正在读取额度…',
      'err.unauthorized': '授权码已失效，请重新填写',
      'err.device': '可登录的设备数已满，请联系客服调整',
      'err.quota': '额度已经用完，充值后再试',
      'err.rate': '操作太频繁，稍等一下再试',
      'err.unsupported': '这个功能服务端暂未开放，请稍后再试',
      'err.unavailable': '暂时连不上服务端，请稍后再试',
      'err.generic': '这次没成功，请稍后再试',
      'err.apply': '自动配置没生效，点右上角「重新应用配置」再试一次',
      'panel.error': '读取失败',
      'panel.retry': '重试',
      'panel.stale': '服务端暂时连不上，下面是 {time} 的缓存数据',
      'panel.busy.refresh': '同步中',
      'panel.busy.apply': '写入中',
      'panel.busy.quota': '刷新中',
      'panel.busy.token': '校验中',
      'panel.busy.select': '切换中',

      'quota.title': '额度',
      'quota.remaining': '剩余额度',
      'quota.used': '已用',
      'quota.limit': '总量',
      'quota.reset': '重置',
      'quota.none': '服务端暂未返回额度数据',
      'quota.noneHint': '确认配置服务端已启动，然后点右上角「刷新」重试',
      'quota.percentUsed': '已用 {percent}%',
      'quota.unlimited': '不限量',
      'quota.today': '今日消耗',
      'quota.rechargeBalance': '充值余额',
      'quota.refresh': '刷新额度',

      'usage.title': '使用记录',
      'usage.empty': '还没有用量记录',
      'usage.emptyHint': '发起一次对话后，这里会按时间列出每次消耗',
      'usage.hint': '按本机采样统计；服务端对账后可能有小幅差异。',
      'usage.hintServer': '数据来自服务端用量明细。',
      'usage.sourceServer': '服务端明细',
      'nav.quota': '额度',
      'nav.usage': '使用记录',
      'nav.recharge': '充值',
      'nav.account': '账号',
      'nav.notice': '公告',
      'usage.time': '时间',
      'usage.delta': '本次消耗',
      'usage.total': '累计已用',
      'usage.model': '模型',
      'usage.tokens': 'Tokens',
      'usage.cost': '费用',
      'usage.rate': '倍率',
      'usage.latency': '耗时',
      'usage.stream': '流',
      'usage.streamOn': '流',
      'usage.cache': '缓存 ↓',
      'usage.prev': '上一页',
      'usage.next': '下一页',
      'usage.pageInfo': '第 {page} / {pages} 页 · 共 {total} 条',
      'usage.firstToken': '首字',
      'usage.totalTime': '总',

      'recharge.title': '充值',
      'recharge.placeholder': '粘贴充值码',
      'recharge.submit': '立即充值',
      'recharge.busy': '充值中…',
      'recharge.needLicense': '先填写授权码才能充值',
      'recharge.empty': '暂无充值记录',
      'recharge.ok': '充值成功',
      'recharge.duplicated': '这个充值码已经用过了，本次没有重复到账',
      'recharge.noCredit': '这次没有新增到账，请确认充值码是否已经用过',
      'err.duplicate': '这枚充值码已经用过了',
      'recharge.failed': '充值失败',
      'recharge.records': '充值记录',
      'recharge.amount': '金额',
      'recharge.status': '状态',
      'recharge.source': '兑换码 / 来源',
      'recharge.manual': '后台赠送',
      'notice.title': '公告',
      'notice.empty': '暂无公告',

      'pending.title': '待激活',
      'pending.desc': '插件已经装好，还没有绑定配置服务端。开通后这里会显示套餐与剩余额度。',
      'pending.hintUnconfigured': '管理员在插件配置里填入服务端地址（serverBaseUrl）后会自动开通；也可以先填授权码。',
      'pending.hintPending': '配置服务端暂时连不上，插件会自动重试；也可以点右上角「刷新」立刻重试。',
      'pending.hintUnlicensed': '本插件未启用试用：填入授权码后才会向服务端请求并激活。',
      'pending.hintRejected': '授权码被服务端拒绝，重新填一次即可；也可以清空授权码先继续用试用额度。',
      'pending.hintDevice': '这个授权码绑定的设备数已满，先让管理员解绑一台设备再试。',
      'pending.hintNotReady': '服务端已连通但还没配置可用模型，稍后会自动重试。',
      'pending.action': '填入授权码',
      'pending.retry': '立即重试',

      'banner.unconfigured': '尚未绑定配置服务端，当前为待激活状态',
      'banner.pending': '暂时连不上配置服务端，正在自动重试',
      'banner.unlicensed': '未启用试用：填入授权码后即可激活',
      'banner.versionMismatch': '本机 Host 仍是旧版本（v{host}，界面 v{client}）：新接口要重启 DSH 才生效',
      'host.outdatedHint': '（本机 Host 是旧版本，重启 DSH 后生效）',
      'banner.unauthorized': '授权码被服务端拒绝（无效或已过期），请重新填写后再试',
      'banner.deviceLimit': '该授权码绑定的设备数已达上限，请联系管理员解绑后再用',
      'banner.notReady': '配置服务端已连通，但还没准备好（未配置可用模型），稍后再试',

      'account.title': '账号',
      'account.name': '用户',
      'account.plan': '套餐',
      'account.status': '状态',
      'account.expires': '到期',
      'account.none': '未绑定账号（匿名体验）',
      'account.noneHint': '填入右侧授权码即可升级为正式套餐',
      'account.anonymous': '匿名用户',
      'account.statusActive': '正常',
      'account.statusExpired': '已过期',
      'account.statusDisabled': '已停用',
      'account.forever': '永久',
      'account.inactiveHint': '账号当前不可用，额度按 0 计算；续费或解封后会自动恢复。',

      'channel.online': '已连通',
      'channel.offline': '未连通',
      'channel.stale': '缓存数据',
      'channel.inactive': '待激活',

      'token.title': '授权码',
      'token.placeholder': '粘贴卡密 / 授权码',
      'token.show': '显示授权码',
      'token.hide': '隐藏授权码',
      'token.save': '保存并应用',
      'token.configured': '已配置',
      'token.none': '未配置',
      'token.hint': '授权码只写进本机凭证库，不落配置文件，也不回显明文。',
      'token.ref': '凭证引用',
      'token.savedVerified': '授权码已保存并生效，额度已刷新。',
      'token.savedNoServer': '已保存到本机，但还没绑定配置服务端，暂时无法校验；地址配好后会自动生效。',
      'token.savedUnverified': '已保存到本机，服务端暂时连不上，连通后会自动校验。',
      'token.saveFailed': '保存失败',
      'token.savedUnknown': '已提交，但本机 Host 没有返回结果；刷新页面确认一下。',
      'token.pendingVerify': '已保存，等待服务端连通后自动校验',
      'token.rejected': '服务端拒绝了这个授权码（无效或已过期），本地登录状态已清空，请检查后重新填写。',
      'token.clear': '清除授权码（退出登录）',
      'token.clearConfirm': '再点一次确认清除',
      'token.cleared': '授权码已清除，已回到试用 / 待激活状态。',
      'token.clearFailed': '清除失败',

      'apply.failed': '配置失败',
      'footer.server': '服务端',
      'footer.updated': '更新于',
      'footer.quotaAt': '额度更新于',
      'footer.model': '当前模型',
      'footer.restore': '恢复上次模型',
      'common.dash': '—',

      'chip.remaining': '剩余',
      'chip.used': '已用',
      'chip.exhausted': '额度已用尽',
      'chip.offline': '离线',
      'chip.title': '点击查看额度面板',
    }

    const EN = {
      'panel.title': 'Model quota',
      'panel.subtitle': 'Model routes are delivered by your server — install and chat',
      'panel.refresh': 'Refresh',
      'panel.reapply': 'Re-apply',
      'panel.loading': 'Loading usage…',
      'err.unauthorized': 'Your access key is no longer valid — please enter it again',
      'err.device': 'Device limit reached — contact support to raise it',
      'err.quota': 'Balance used up — top up and try again',
      'err.rate': 'Too many requests — try again shortly',
      'err.unsupported': 'This feature is not available on the server yet',
      'err.unavailable': 'Cannot reach the server right now — please retry',
      'err.generic': 'That did not go through — please try again',
      'err.apply': 'Auto-configuration did not apply — press Re-apply in the top right',
      'panel.error': 'Failed to load',
      'panel.retry': 'Retry',
      'panel.stale': 'Server unreachable — showing cached data from {time}',
      'panel.busy.refresh': 'Syncing',
      'panel.busy.apply': 'Applying',
      'panel.busy.quota': 'Refreshing',
      'panel.busy.token': 'Checking',
      'panel.busy.select': 'Switching',

      'quota.title': 'Quota',
      'quota.remaining': 'Remaining',
      'quota.used': 'Used',
      'quota.limit': 'Total',
      'quota.reset': 'Resets',
      'quota.none': 'The server has not returned quota data yet',
      'quota.noneHint': 'Check the config server is up, then press Refresh above',
      'quota.percentUsed': '{percent}% used',
      'quota.unlimited': 'Unlimited',
      'quota.today': 'Today',
      'quota.rechargeBalance': 'Top-up balance',
      'quota.refresh': 'Refresh quota',

      'usage.title': 'Usage',
      'usage.empty': 'No usage recorded yet',
      'usage.emptyHint': 'Each chat will be listed here with its cost',
      'usage.hint': 'Sampled locally; may differ slightly after server reconciliation.',
      'usage.hintServer': 'Sourced from the server usage log.',
      'usage.sourceServer': 'Server log',
      'nav.quota': 'Balance',
      'nav.usage': 'Usage',
      'nav.recharge': 'Top up',
      'nav.account': 'Account',
      'nav.notice': 'Notices',
      'usage.time': 'Time',
      'usage.delta': 'Cost',
      'usage.total': 'Total used',
      'usage.model': 'Model',
      'usage.tokens': 'Tokens',
      'usage.cost': 'Cost',
      'usage.rate': 'Rate',
      'usage.latency': 'Latency',
      'usage.stream': 'Stream',
      'usage.streamOn': 'stream',
      'usage.cache': 'cache ↓',
      'usage.prev': 'Prev',
      'usage.next': 'Next',
      'usage.pageInfo': 'Page {page} / {pages} · {total} total',
      'usage.firstToken': 'first',
      'usage.totalTime': 'total',

      'recharge.title': 'Top up',
      'recharge.placeholder': 'Paste a top-up code',
      'recharge.submit': 'Top up now',
      'recharge.busy': 'Topping up…',
      'recharge.needLicense': 'Set an access key before topping up',
      'recharge.empty': 'No top-ups yet',
      'recharge.ok': 'Top-up added',
      'recharge.duplicated': 'This code was already used — nothing was added twice',
      'recharge.noCredit': 'Nothing was added this time — the code may already be used',
      'err.duplicate': 'That top-up code has already been used',
      'recharge.failed': 'Top-up failed',
      'recharge.records': 'Top-up history',
      'recharge.amount': 'Amount',
      'recharge.status': 'Status',
      'recharge.source': 'Code / Source',
      'recharge.manual': 'Granted by admin',
      'notice.title': 'Announcements',
      'notice.empty': 'No announcements',

      'pending.title': 'Not activated',
      'pending.desc': 'The plugin is installed but not bound to a config server yet. Plan and remaining quota appear here once activated.',
      'pending.hintUnconfigured': 'An admin sets serverBaseUrl in the plugin config and activation happens automatically; you can also paste an access key first.',
      'pending.hintPending': 'The config server cannot be reached; the plugin keeps retrying. You can also press Refresh.',
      'pending.hintUnlicensed': 'Trials are disabled: paste an access key and the plugin will call the server and activate.',
      'pending.hintRejected': 'The server rejected this access key — paste a valid one, or clear it to keep using the trial.',
      'pending.hintDevice': 'This key has already used all of its device slots; ask an admin to unbind one.',
      'pending.hintNotReady': 'The server is reachable but has no models configured yet; it will retry automatically.',
      'pending.action': 'Enter access key',
      'pending.retry': 'Retry now',

      'banner.unconfigured': 'No config server bound yet — waiting for activation',
      'banner.pending': 'Config server unreachable, retrying automatically',
      'banner.unlicensed': 'Trials are disabled — paste an access key to activate',
      'banner.versionMismatch': 'The local Host is outdated (Host v{host}, UI v{client}) — restart DSH to enable new endpoints',
      'host.outdatedHint': ' (the local Host is outdated; restart DSH)',
      'banner.unauthorized': 'The server rejected the access key (invalid or expired) — paste a valid one',
      'banner.deviceLimit': 'This key has reached its device limit — ask an admin to unbind a device',
      'banner.notReady': 'The config server is reachable but not ready yet (no models configured)',

      'account.title': 'Account',
      'account.name': 'User',
      'account.plan': 'Plan',
      'account.status': 'Status',
      'account.expires': 'Expires',
      'account.none': 'No account bound (anonymous trial)',
      'account.noneHint': 'Paste an access key on the right to upgrade the plan',
      'account.anonymous': 'Anonymous',
      'account.statusActive': 'Active',
      'account.statusExpired': 'Expired',
      'account.statusDisabled': 'Disabled',
      'account.forever': 'Never expires',
      'account.inactiveHint': 'This account is not usable right now, so quota reads 0. It recovers after renewal.',

      'channel.online': 'Online',
      'channel.offline': 'Offline',
      'channel.stale': 'Cached',
      'channel.inactive': 'Not activated',

      'token.title': 'Access key',
      'token.placeholder': 'Paste your key',
      'token.show': 'Show key',
      'token.hide': 'Hide key',
      'token.save': 'Save and apply',
      'token.configured': 'Configured',
      'token.none': 'Not configured',
      'token.hint': 'The key is stored in the local credential store only — never in the config file.',
      'token.ref': 'Credential ref',
      'token.savedVerified': 'Access key saved and verified — quota refreshed.',
      'token.savedNoServer': 'Saved locally, but no config server is bound yet, so it cannot be verified. It applies once the address is set.',
      'token.savedUnverified': 'Saved locally; the server is unreachable, so it will be verified once it connects.',
      'token.saveFailed': 'Save failed',
      'token.savedUnknown': 'Submitted, but the local Host returned no result — reload the page to confirm.',
      'token.pendingVerify': 'Saved — waiting for the server to verify',
      'token.rejected': 'The server rejected this key (invalid or expired); local sign-in state was cleared — check the key and try again.',
      'token.clear': 'Clear key (sign out)',
      'token.clearConfirm': 'Click again to confirm',
      'token.cleared': 'Key cleared — back to trial / not-activated.',
      'token.clearFailed': 'Clear failed',

      'apply.failed': 'Configuration failed',
      'footer.server': 'Server',
      'footer.updated': 'Updated',
      'footer.quotaAt': 'Quota updated',
      'footer.model': 'Active model',
      'footer.restore': 'Restore previous model',
      'common.dash': '—',

      'chip.remaining': 'left',
      'chip.used': 'used',
      'chip.exhausted': 'Quota exhausted',
      'chip.offline': 'offline',
      'chip.title': 'Open the quota panel',
    }

    /* ------------------------------------------------------------ 工具 */

    function textOf(t, key) {
      try {
        if (typeof t === 'function') {
          const value = t(key)
          if (typeof value === 'string' && value && value !== key) return value
        }
      } catch {
        /* locale 没就绪就用中文兜底 */
      }
      return ZH[key] !== undefined ? ZH[key] : key
    }

    /** 带占位符的文案：fill('a {x} b', { x: 1 })。 */
    function fill(template, values) {
      let out = typeof template === 'string' ? template : ''
      for (const [key, value] of Object.entries(values ?? {})) {
        out = out.split('{' + key + '}').join(String(value))
      }
      return out
    }

    function apiPath(route) {
      try {
        return window.location.origin + API_ROOT + route
      } catch {
        return API_ROOT + route
      }
    }

    async function api(route, body) {
      const init =
        body === undefined
          ? { method: 'GET', headers: { accept: 'application/json' } }
          : {
              method: 'POST',
              headers: { 'content-type': 'application/json', accept: 'application/json' },
              body: JSON.stringify(body ?? {}),
            }
      let response
      try {
        response = await fetch(apiPath(route), init)
      } catch (error) {
        throw new Error('无法连接本机插件接口：' + String(error?.message ?? error))
      }
      const raw = await response.text()
      let json = null
      if (raw) {
        try {
          json = JSON.parse(raw)
        } catch {
          json = null
        }
      }
      if (!response.ok) throw new Error(json?.error ?? 'HTTP ' + response.status)
      if (json && json.ok === false) throw new Error(json.error ?? '接口返回失败')
      return json ?? {}
    }

    /** 紧凑数字：2000000 → 200万；1816667 → 181.7万；1234 → 1,234；不补无意义的 .0 */
    function formatNumber(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      const trim = (text) => text.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1')
      const abs = Math.abs(value)
      if (abs >= 100000000) return trim((value / 100000000).toFixed(2)) + '亿'
      if (abs >= 10000) return trim((value / 10000).toFixed(1)) + '万'
      if (abs >= 1000) return Math.round(value).toLocaleString('en-US')
      return String(Math.round(value))
    }

    /** 完整数字（tooltip 用）：1,816,667 */
    function formatExact(value) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      return Math.round(value).toLocaleString('en-US')
    }

    /* ---------------------------------------------------- 额度单位（token / 钱） */

    /**
     * 契约 1.1.0 起 `quota.unit` 可能不是 tokens 而是钱（`CNY`），数值是最多 4 位小数的人民币元。
     * 这两种量纲不能共用一套格式化：
     *   - token 数用「万/亿」压缩、整数显示（200万 token）；
     *   - 钱必须带币种符号、保留 2 位小数（¥46.86），小于 1 分才保留 4 位。
     * 不认识的单位一律原样显示数值 + 单位，绝不假装成 tokens。
     */
    const MONEY_SIGNS = { CNY: '¥', RMB: '¥', USD: '$', EUR: '€', JPY: '¥', GBP: '£' }

    function moneySign(unit) {
      const key = typeof unit === 'string' ? unit.trim().toUpperCase() : ''
      return Object.prototype.hasOwnProperty.call(MONEY_SIGNS, key) ? MONEY_SIGNS[key] : null
    }

    function isMoneyUnit(unit) {
      return moneySign(unit) !== null
    }

    /**
     * 金额格式化：**固定 6 位小数**，和后端（微元，1 元 = 1e6 微元）的精度一致。
     *   0.000392 → ¥0.000392
     *   50       → ¥50.000000
     *   1234.5   → ¥1,234.500000
     * 不做四舍五入，不省略尾随 0 —— 显示的就是账面上的数。
     */
    const MONEY_DP = 6

    function formatMoney(value, unit, digits) {
      if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
      const sign = moneySign(unit) ?? ''
      const dp = typeof digits === 'number' ? digits : MONEY_DP
      const text = Math.abs(value).toFixed(dp)
      const [intPart, fracPart] = text.split('.')
      const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
      return sign + (value < 0 ? '-' : '') + grouped + (fracPart ? '.' + fracPart : '')
    }

    /** 按单位选格式化：钱走 formatMoney（8 位小数），其余走 formatNumber（token 的万/亿规则） */
    function formatQuota(value, unit) {
      return isMoneyUnit(unit) ? formatMoney(value, unit) : formatNumber(value)
    }

    /** tooltip 用：钱同样 8 位小数，token 给千分位整数 */
    function formatQuotaExact(value, unit) {
      return isMoneyUnit(unit) ? formatMoney(value, unit) : formatExact(value)
    }

    /** 耗时：3.04s / 812ms（new-api 日志那一列的风格） */
    function formatDuration(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return null
      return ms >= 1000 ? (ms / 1000).toFixed(2) + 's' : Math.round(ms) + 'ms'
    }

    /** 倍率：×1 / ×1.05 / ×0.5（new-api 里的"倍率"列） */
    function formatRate(rate) {
      if (typeof rate !== 'number' || !Number.isFinite(rate)) return null
      const text = rate.toFixed(2).replace(/\.?0+$/, '')
      return '×' + (text || '0')
    }

    /** 宽表用的短时间：MM-DD HH:mm:ss（使用记录里很少跨年，省掉年份腾出列宽） */
    function formatTimeShort(value) {
      if (!value) return '—'
      const date = typeof value === 'number' ? new Date(value) : new Date(String(value))
      if (Number.isNaN(date.getTime())) return String(value)
      const pad = (n) => String(n).padStart(2, '0')
      return (
        pad(date.getMonth() + 1) +
        '-' +
        pad(date.getDate()) +
        ' ' +
        pad(date.getHours()) +
        ':' +
        pad(date.getMinutes()) +
        ':' +
        pad(date.getSeconds())
      )
    }

    /**
     * 百分比：极小比例不能四舍五入成 0（0.000392/50 = 0.000784%）。
     * ≥1% 取整；0.01%~1% 给 2 位；更小的给 4 位；真为 0 才写 0。
     */
    function formatPercentText(ratio) {
      if (typeof ratio !== 'number' || !Number.isFinite(ratio)) return null
      const value = ratio * 100
      if (value === 0) return '0'
      if (value >= 1) return String(Math.round(value))
      const dp = value >= 0.01 ? 2 : 4
      return value.toFixed(dp).replace(/(\.\d{2}\d*?)0+$/, '$1').replace(/\.$/, '')
    }

    /** 数值后面跟的单位文字：钱已经有 ¥，就不再重复写 CNY */
    function quotaUnitLabel(unit) {
      if (isMoneyUnit(unit)) return ''
      return typeof unit === 'string' && unit.trim() ? unit.trim() : 'tokens'
    }

    /**
     * 服务端"明确拒绝"和"根本没连上"是两回事，文案不能混：
     *   401 = 授权码无效/过期；403 DEVICE_LIMIT = 设备数超限；503 = 服务端在但没准备好。
     */
    function classifyFailure(message) {
      const text = String(message ?? '')
      if (/HTTP 401|UNAUTHORIZED|授权码无效|授权码已过期|卡密/i.test(text)) return 'unauthorized'
      if (/HTTP 403|DEVICE_LIMIT|设备数|设备上限/i.test(text)) return 'deviceLimit'
      if (/HTTP 503|SERVICE_UNAVAILABLE|未配置可用模型|服务端暂未配置/i.test(text)) return 'notReady'
      return 'unreachable'
    }

    /**
     * 面向客户的错误文案：**任何原始错误都不许原样显示**。
     * 原始串里通常带 HTTP 状态码、接口路径（/api/v1/...）、`unknown route` 这类技术细节，
     * 客户看不懂也不该看到。这里只按类型给一句人话，实在归不了类就给中性兜底。
     */
    function friendlyError(t, raw) {
      const text = String(raw ?? '')
      if (/HTTP 401|UNAUTHORIZED|授权码无效|授权码已过期|卡密无效/i.test(text)) return textOf(t, 'err.unauthorized')
      if (/HTTP 403|DEVICE_LIMIT|设备数|设备上限/i.test(text)) return textOf(t, 'err.device')
      if (/HTTP 409|DUPLICAT|已经用过|已使用/i.test(text)) return textOf(t, 'err.duplicate')
      if (/HTTP 402|QUOTA_EXHAUSTED|额度不足|额度已用完/i.test(text)) return textOf(t, 'err.quota')
      if (/HTTP 429|RATE_LIMIT|限流|太频繁/i.test(text)) return textOf(t, 'err.rate')
      if (/HTTP 40[045]|HTTP 501|unknown route|not implemented/i.test(text)) return textOf(t, 'err.unsupported')
      if (/HTTP 5\d\d|fetch failed|ECONN|ETIMEDOUT|aborted|timeout|network|连不上/i.test(text)) {
        return textOf(t, 'err.unavailable')
      }
      return textOf(t, 'err.generic')
    }

    /** 账号状态是枚举（active/expired/disabled），展示成中文；未知值原样显示。 */
    const ACCOUNT_STATUS_KEYS = {
      active: 'account.statusActive',
      expired: 'account.statusExpired',
      disabled: 'account.statusDisabled',
    }

    function formatTime(value) {
      if (!value) return '—'
      const date = typeof value === 'number' ? new Date(value) : new Date(String(value))
      if (Number.isNaN(date.getTime())) return String(value)
      const pad = (n) => String(n).padStart(2, '0')
      return (
        date.getFullYear() +
        '-' +
        pad(date.getMonth() + 1) +
        '-' +
        pad(date.getDate()) +
        ' ' +
        pad(date.getHours()) +
        ':' +
        pad(date.getMinutes())
      )
    }

    /** 只保留日期（到期/重置这种按天看更舒服）。 */
    function formatDate(value) {
      if (!value) return '—'
      const date = typeof value === 'number' ? new Date(value) : new Date(String(value))
      if (Number.isNaN(date.getTime())) return String(value)
      const pad = (n) => String(n).padStart(2, '0')
      return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
    }

    /** 额度 → 展示模型：把一堆 null 判断收在一处，UI 里就不用到处 optional chain。 */
    function readQuota(quota) {
      if (!quota || typeof quota !== 'object') return null
      const limit = typeof quota.limit === 'number' && quota.limit > 0 ? quota.limit : undefined
      const used = typeof quota.used === 'number' && quota.used >= 0 ? quota.used : 0
      const remaining =
        typeof quota.remaining === 'number' && quota.remaining >= 0
          ? quota.remaining
          : limit !== undefined
            ? Math.max(0, limit - used)
            : undefined
      if (limit === undefined && remaining === undefined) return null
      const ratio = limit !== undefined ? Math.min(1, Math.max(0, used / limit)) : undefined
      const percent = ratio === undefined ? undefined : Math.round(ratio * 100)
      const exhausted = (percent !== undefined && percent >= 100) || (remaining !== undefined && remaining <= 0)
      const tone = exhausted || (ratio !== undefined && ratio >= DANGER_RATIO) ? 'err' : ratio !== undefined && ratio >= WARN_RATIO ? 'warn' : ''
      return {
        limit,
        used,
        remaining,
        ratio,
        percent,
        exhausted,
        tone,
        // 充值余额：Host 已经算好单位（元），这里只是透传，别再丢字段
        rechargeBalance:
          typeof quota.rechargeBalance === 'number' && Number.isFinite(quota.rechargeBalance) && quota.rechargeBalance >= 0
            ? quota.rechargeBalance
            : undefined,
        unit: typeof quota.unit === 'string' && quota.unit.trim() ? quota.unit.trim() : 'tokens',
        resetAt: typeof quota.resetAt === 'string' && quota.resetAt.trim() ? quota.resetAt.trim() : undefined,
        period: typeof quota.period === 'string' && quota.period.trim() ? quota.period.trim() : undefined,
      }
    }

    function useHubState(pollMs) {
      const [state, setState] = useState({ status: 'loading', data: null, error: '' })
      const [tick, setTick] = useState(0)
      const mounted = useRef(true)
      // 上一次拿到的数据是不是缓存；上一次是缓存就改走整同步，否则只刷额度。
      const stale = useRef(false)
      // 首屏只读内存（GET /api/state），不让"服务端慢"拖住第一帧。
      const first = useRef(true)

      useEffect(() => {
        mounted.current = true
        return () => {
          mounted.current = false
        }
      }, [])

      useEffect(() => {
        let cancelled = false
        // Host 的 /api/state 只是读内存，不会去问服务端：
        // 面板要"每 30s 刷新额度"，就必须打 /api/quota（顺带返回完整快照）；
        // 掉线时（server.stale）改打 /api/refresh，服务端回来了连模型清单一起自愈，
        // 不需要用户去点「刷新」。
        const load = async () => {
          const route = first.current ? 'state' : stale.current ? 'refresh' : 'quota'
          first.current = false
          const data = route === 'state' ? await api('state') : await api(route, {})
          stale.current = Boolean(data?.server?.stale)
          return data
        }
        load()
          .then((data) => {
            if (!cancelled && mounted.current) setState({ status: 'ready', data, error: '' })
          })
          .catch((error) => {
            if (cancelled || !mounted.current) return
            setState((prev) => ({
              status: prev.data ? 'ready' : 'error',
              data: prev.data,
              error: String(error?.message ?? error),
            }))
          })
        return () => {
          cancelled = true
        }
      }, [tick])

      useEffect(() => {
        const period = typeof pollMs === 'number' && pollMs > 0 ? pollMs : 0
        if (period <= 0) return undefined
        const timer = setInterval(() => {
          // 面板在后台时不轮询：省请求，也避免无谓的网络抖动
          if (typeof document !== 'undefined' && document.hidden) return
          setTick((value) => value + 1)
        }, period)
        return () => clearInterval(timer)
      }, [pollMs])

      const reload = useCallback(() => setTick((value) => value + 1), [])
      return [state, reload, setState]
    }

    /* ------------------------------------------------------------ 样式 */

    const CSS = String.raw`
.dsmh-page {
  font-size: 1em;
  /* 强调色：宿主亮/暗主题里都是 DeepSeek 蓝，额度图形用它。 */
  --dsmh-accent: var(--dsw-alias-link, #4176e6);
  --dsmh-tone: var(--dsmh-accent);
  /* 卡片面/描边：宿主亮色下 bg-layer 全是白，所以分隔靠 1px 描边 + 极淡投影。 */
  --dsmh-card-bg: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-1, #ffffff));
  --dsmh-line: var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l2, #0000001a));
  --dsmh-hairline: var(--dsw-alias-border-l1, #0000000a);
  --dsmh-line-strong: var(--dsw-alias-border-l3, #0000001f);
  --dsmh-ink: var(--dsw-alias-label-primary, #0f1115);
  --dsmh-ink-2: var(--dsw-alias-label-secondary, #61666b);
  --dsmh-ink-3: var(--dsw-alias-label-tertiary, #81858c);
  --dsmh-ok: var(--dsw-alias-state-success-primary, #22c55e);
  --dsmh-warn: var(--dsw-alias-state-warn-primary, #f59e0b);
  --dsmh-err: var(--dsw-alias-state-error-primary, #ec1313);
  --dsmh-soft: color-mix(in srgb, var(--dsw-alias-label-primary, #0f1115) 5%, transparent);
  --dsmh-track: color-mix(in srgb, var(--dsw-alias-label-primary, #0f1115) 9%, transparent);
  box-sizing: border-box;
  width: 100%;
  min-height: 100%;
  max-height: 100%;
  /* 宿主把主区域给了固定高度：这里自己滚动，否则底部的充值卡会被裁掉 */
  overflow-y: auto;
  overflow-x: hidden;
  padding: 26px clamp(16px, 3.2vw, 40px) 52px;
  background-color: var(--dsw-alias-bg-base, #ffffff);
  background-image: radial-gradient(
    760px 300px at 12% -16%,
    color-mix(in srgb, var(--dsmh-accent) 9%, transparent),
    transparent 70%
  );
  color: var(--dsmh-ink);
  font-family: inherit;
  font-size: 14px;
  line-height: 1.55;
  overflow-wrap: break-word;
  -webkit-font-smoothing: antialiased;
}
.dsmh-page * { box-sizing: border-box; }
.dsmh-shell {
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 100%;
  max-width: 1180px;
  margin: 0 auto;
}

/* ------------------------------------------------------------- 页头 */
.dsmh-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  padding: 4px 2px 8px;
}
.dsmh-head-main { min-width: 0; }
.dsmh-title {
  margin: 0;
  font-size: 20px;
  font-weight: 620;
  letter-spacing: -0.012em;
  line-height: 1.3;
}
.dsmh-subtitle {
  margin: 5px 0 0;
  color: var(--dsmh-ink-2);
  font-size: 12.5px;
  line-height: 1.5;
}
.dsmh-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }

/* ------------------------------------------------------------- 按钮（对齐宿主 30px / 8px） */
.dsmh-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 30px;
  padding: 0 11px;
  border: 1px solid var(--dsmh-line-strong);
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent;
  color: var(--dsmh-ink);
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color .15s ease, border-color .15s ease, opacity .15s ease, transform .12s ease;
}
.dsmh-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, rgba(38, 49, 72, .06));
}
.dsmh-btn:active:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-active, rgba(38, 49, 72, .1));
  transform: translateY(.5px);
}
.dsmh-btn:disabled { cursor: not-allowed; opacity: .4; }
.dsmh-btn:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsmh-accent));
  outline-offset: 1px;
}
.dsmh-btn .dsmh-ico { flex: none; opacity: .9; }
.dsmh-btn.is-primary {
  border-color: transparent;
  background: var(--dsw-alias-button-primary-fill, var(--dsmh-ink));
  color: var(--dsw-alias-label-primary-foreground, #ffffff);
}
.dsmh-btn.is-primary:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-hover, var(--dsmh-ink-2));
}
/* 禁用的主按钮不要变成"褪色的黑块"：换中性底，安静但一眼看得出不可点。 */
.dsmh-btn.is-primary:disabled {
  background: var(--dsmh-soft);
  border-color: transparent;
  color: var(--dsmh-ink-3);
  opacity: 1;
}
.dsmh-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--dsmh-accent);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
}
.dsmh-link:hover { text-decoration: underline; }
.dsmh-link:disabled { cursor: default; opacity: .5; text-decoration: none; }

/* 忙碌时的顶部进度条：比整页 loading 更不打断阅读 */
.dsmh-busybar {
  position: relative;
  height: 2px;
  border-radius: 999px;
  overflow: hidden;
  background: var(--dsmh-soft);
}
.dsmh-busybar i {
  position: absolute;
  inset: 0;
  width: 34%;
  border-radius: 999px;
  background: linear-gradient(90deg, transparent, var(--dsmh-accent), transparent);
  animation: dsmh-slide 1.15s ease-in-out infinite;
}
@keyframes dsmh-slide {
  0% { transform: translateX(-120%); }
  100% { transform: translateX(330%); }
}

/* ------------------------------------------------------------- 卡片 */
.dsmh-card {
  position: relative;
  padding: 16px 18px 18px;
  border: 1px solid var(--dsmh-line);
  border-radius: var(--dsw-radius-lg, 16px);
  background: var(--dsmh-card-bg);
  box-shadow: var(--dsw-shadow-lv1, 0 2px 4px 0 rgba(0, 0, 0, .05));
}
.dsmh-card-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 20px;
  margin-bottom: 12px;
}
.dsmh-card-head h2 {
  margin: 0;
  color: var(--dsmh-ink-2);
  font-size: 12.5px;
  font-weight: 600;
  letter-spacing: .01em;
}
.dsmh-card-extra { margin-left: auto; display: flex; align-items: center; gap: 8px; }
.dsmh-quota-head { display: flex; align-items: center; gap: 8px; }
/* 额度卡右上角的小按钮：和状态胶囊同高，不抢主数字的视觉 */
.dsmh-btn.is-compact { height: 26px; padding: 0 9px; font-size: 11.5px; gap: 4px; }

/* ------------------------------------------------------------- 额度（主卡） */
.dsmh-card.dsmh-hero {
  overflow: hidden;
  padding-top: 18px;
  border-color: color-mix(in srgb, var(--dsmh-tone) 22%, var(--dsmh-line));
  background-image: linear-gradient(
    180deg,
    color-mix(in srgb, var(--dsmh-tone) 6%, transparent),
    transparent 58%
  );
}
.dsmh-card.dsmh-hero::before {
  content: '';
  position: absolute;
  inset: 0 0 auto;
  height: 1px;
  background: linear-gradient(
    90deg,
    transparent,
    color-mix(in srgb, var(--dsmh-tone) 55%, transparent),
    transparent
  );
}
.dsmh-card.dsmh-hero.is-warn { --dsmh-tone: var(--dsmh-warn); }
.dsmh-card.dsmh-hero.is-err { --dsmh-tone: var(--dsmh-err); }
.dsmh-hero-body {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
}
.dsmh-hero-main { min-width: 0; flex: 1 1 auto; }
.dsmh-eyebrow {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--dsmh-ink-3);
  font-size: 11.5px;
  letter-spacing: .02em;
}
.dsmh-eyebrow-tag {
  max-width: 220px;
  padding-left: 7px;
  margin-left: 1px;
  border-left: 1px solid var(--dsmh-line-strong);
  color: var(--dsmh-ink-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dsmh-amount {
  display: flex;
  align-items: baseline;
  gap: 7px;
  margin: 5px 0 0;
  font-size: clamp(28px, 4.6vw, 38px);
  font-weight: 640;
  letter-spacing: -0.028em;
  line-height: 1.12;
  font-variant-numeric: tabular-nums;
  font-feature-settings: "tnum" 1;
}
.dsmh-amount span { color: var(--dsmh-ink-2); font-size: 12.5px; font-weight: 500; letter-spacing: 0; }
.dsmh-amount.is-exhausted { color: var(--dsmh-err); }
.dsmh-meter {
  position: relative;
  height: 6px;
  margin: 14px 0 9px;
  border-radius: 999px;
  background: var(--dsmh-track);
  overflow: hidden;
}
.dsmh-meter i {
  display: block;
  height: 100%;
  min-width: 3px;
  border-radius: 999px;
  background-image: linear-gradient(
    90deg,
    color-mix(in srgb, var(--dsmh-tone) 55%, transparent),
    var(--dsmh-tone)
  );
  transition: width .35s cubic-bezier(.2, .8, .2, 1);
}
.dsmh-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 20px;
  margin-top: 12px;
  padding-top: 11px;
  border-top: 1px solid var(--dsmh-hairline);
}
.dsmh-stat { display: flex; flex-direction: column; gap: 1px; min-width: 0; flex: 1 1 88px; }
.dsmh-stat-k { color: var(--dsmh-ink-3); font-size: 10.5px; letter-spacing: .02em; }
.dsmh-stat-v {
  font-size: 13.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  line-height: 1.4;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dsmh-stat-v small { margin-left: 3px; color: var(--dsmh-ink-3); font-size: 10.5px; font-weight: 500; }

/* 环形仪表 */
.dsmh-donut {
  position: relative;
  flex: none;
  width: 104px;
  height: 104px;
}
.dsmh-donut svg { display: block; width: 100%; height: 100%; transform: rotate(-90deg); }
.dsmh-donut-track { stroke: var(--dsmh-track); }
.dsmh-donut-fill {
  stroke: var(--dsmh-tone);
  transition: stroke-dashoffset .45s cubic-bezier(.2, .8, .2, 1);
}
.dsmh-donut-centre {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1px;
  pointer-events: none;
}
.dsmh-donut-value {
  font-size: 19px;
  font-weight: 640;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}
.dsmh-donut-label { color: var(--dsmh-ink-3); font-size: 10px; }

/* ------------------------------------------------------------- 胶囊/状态点 */
.dsmh-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--dsmh-soft);
  color: var(--dsmh-ink-2);
  font-size: 11px;
  font-weight: 500;
  line-height: 17px;
  white-space: nowrap;
}
.dsmh-pill.ok { background: color-mix(in srgb, var(--dsmh-ok) 14%, transparent); color: var(--dsmh-ok); }
.dsmh-pill.warn { background: color-mix(in srgb, var(--dsmh-warn) 16%, transparent); color: var(--dsmh-warn); }
.dsmh-pill.err { background: color-mix(in srgb, var(--dsmh-err) 13%, transparent); color: var(--dsmh-err); }
.dsmh-dot {
  width: 5px;
  height: 5px;
  flex: none;
  border-radius: 50%;
  background: currentColor;
}

/* ------------------------------------------------------------- 账号 / 授权码 */
.dsmh-split {
  display: grid;
  grid-template-columns: minmax(0, 1.05fr) minmax(0, 1fr);
  gap: 14px;
  align-items: stretch;
}
/* 两列卡片等高：内容少的右列底部留白，而不是参差不齐的下沿。 */
.dsmh-split > .dsmh-card { display: flex; flex-direction: column; }
.dsmh-ref {
  margin: 8px 0 0;
  color: var(--dsmh-ink-3);
  font-size: 10.5px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.dsmh-ref b {
  margin-left: 5px;
  font-family: var(--dsw-font-family-code, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-weight: 500;
  color: var(--dsmh-ink-2);
}
.dsmh-ident { display: flex; align-items: center; gap: 11px; min-width: 0; }
.dsmh-avatar {
  display: grid;
  place-items: center;
  flex: none;
  width: 40px;
  height: 40px;
  border-radius: var(--dsw-radius-md, 12px);
  background-image: linear-gradient(
    140deg,
    color-mix(in srgb, var(--dsmh-accent) 20%, transparent),
    color-mix(in srgb, var(--dsmh-accent) 5%, transparent)
  );
  color: var(--dsmh-accent);
  font-size: 15px;
  font-weight: 660;
  letter-spacing: 0;
  text-transform: uppercase;
}
.dsmh-ident-main { min-width: 0; }
.dsmh-ident-name {
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dsmh-ident-sub {
  margin-top: 1px;
  color: var(--dsmh-ink-3);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsmh-kv { display: flex; flex-direction: column; margin: 12px 0 0; }
.dsmh-kv-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 14px;
  padding: 6px 0;
  border-top: 1px solid var(--dsmh-hairline);
}
.dsmh-kv dt { margin: 0; flex: none; color: var(--dsmh-ink-3); font-size: 11.5px; }
.dsmh-kv dd {
  margin: 0;
  min-width: 0;
  font-size: 12px;
  text-align: right;
  overflow-wrap: anywhere;
  font-variant-numeric: tabular-nums;
}

.dsmh-token-form { display: flex; align-items: center; gap: 8px; }
.dsmh-field {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: 1;
  min-width: 0;
  height: 36px;
  padding: 0 3px 0 10px;
  border: 1px solid var(--dsmh-line-strong);
  border-radius: var(--dsw-radius-md, 12px);
  background: var(--dsw-alias-bg-base, #ffffff);
  transition: border-color .15s ease, box-shadow .15s ease;
}
.dsmh-field:focus-within {
  border-color: color-mix(in srgb, var(--dsmh-accent) 60%, var(--dsmh-line-strong));
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsmh-accent) 12%, transparent);
}
.dsmh-field .dsmh-ico { flex: none; color: var(--dsmh-ink-3); }
.dsmh-field input {
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0;
  border: 0;
  background: none;
  color: var(--dsmh-ink);
  font: inherit;
  font-size: 13px;
  letter-spacing: .01em;
  outline: none;
}
.dsmh-field input::placeholder { color: var(--dsmh-ink-3); font-size: 12.5px; }
.dsmh-field.is-disabled { opacity: .55; }
.dsmh-iconbtn {
  display: grid;
  place-items: center;
  flex: none;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-xs, 6px);
  background: none;
  color: var(--dsmh-ink-3);
  cursor: pointer;
}
.dsmh-iconbtn:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(38, 49, 72, .06));
  color: var(--dsmh-ink);
}
.dsmh-iconbtn:focus-visible { outline: 2px solid var(--dsmh-accent); outline-offset: 1px; }
.dsmh-btn.is-tall { height: 36px; padding: 0 13px; }

.dsmh-hint { margin: 10px 0 0; color: var(--dsmh-ink-3); font-size: 11px; line-height: 1.6; }

/* 授权码保存结果：点了按钮就一定要看到一句话 */
.dsmh-token-status {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin: 10px 0 0;
  font-size: 11.5px;
  line-height: 1.55;
  overflow-wrap: anywhere;
}
.dsmh-token-status .dsmh-ico { flex: none; margin-top: 2px; }
.dsmh-token-status.is-ok { color: var(--dsmh-ok); }
.dsmh-token-status.is-warn { color: var(--dsmh-warn); }
.dsmh-token-status.is-err { color: var(--dsmh-err); }
.dsmh-token-actions { display: flex; align-items: center; gap: 12px; margin-top: 8px; }
.dsmh-token-actions .dsmh-link { color: var(--dsmh-ink-3); }
.dsmh-token-actions .dsmh-link:hover:not(:disabled) { color: var(--dsmh-err); }

/* ------------------------------------------------------------- 提示条 */
.dsmh-alert,
.dsmh-notice,
.dsmh-warnbar,
.dsmh-info {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 10px 12px;
  border-radius: var(--dsw-radius-md, 12px);
  font-size: 12px;
  line-height: 1.55;
}
.dsmh-alert {
  border: 1px solid color-mix(in srgb, var(--dsmh-err) 30%, transparent);
  background: color-mix(in srgb, var(--dsmh-err) 7%, transparent);
  color: var(--dsmh-err);
}
.dsmh-notice,
.dsmh-warnbar {
  border: 1px solid color-mix(in srgb, var(--dsmh-warn) 26%, transparent);
  background: color-mix(in srgb, var(--dsmh-warn) 8%, transparent);
  color: var(--dsmh-ink-2);
}
.dsmh-alert .dsmh-ico { color: var(--dsmh-err); margin-top: 1px; }
.dsmh-notice .dsmh-ico,
.dsmh-warnbar .dsmh-ico { color: var(--dsmh-warn); margin-top: 1px; }
/* 「待激活」用中性提示，不用报警色：这不是故障，是装好还没开通 */
.dsmh-info {
  border: 1px solid color-mix(in srgb, var(--dsmh-accent) 24%, transparent);
  background: color-mix(in srgb, var(--dsmh-accent) 7%, transparent);
  color: var(--dsmh-ink-2);
}
.dsmh-info .dsmh-ico { color: var(--dsmh-accent); margin-top: 1px; }
.dsmh-alert-main { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.dsmh-notice-line + .dsmh-notice-line { margin-top: 5px; }

/* ------------------------------------------------------------- 使用记录 */
.dsmh-usage { display: flex; flex-direction: column; }
.dsmh-usage-head,
.dsmh-usage-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  gap: 14px;
  align-items: baseline;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.dsmh-usage-head {
  padding-bottom: 6px;
  border-bottom: 1px solid var(--dsmh-hairline);
  color: var(--dsmh-ink-3);
  font-size: 10.5px;
}
.dsmh-usage-row { padding: 7px 0; border-top: 1px solid var(--dsmh-hairline); }
.dsmh-usage-row:first-of-type { border-top: 0; }
.dsmh-usage-time { color: var(--dsmh-ink-2); }
.dsmh-usage-model {
  margin-left: 6px;
  color: var(--dsmh-ink-3);
  font-size: 10.5px;
  font-style: normal;
}
.dsmh-usage-delta { color: var(--dsmh-warn); font-weight: 600; text-align: right; }
.dsmh-usage-total { color: var(--dsmh-ink-2); text-align: right; min-width: 68px; }

/* 服务端明细：仿 new-api 日志表（时间 / 模型 / Tokens / 费用 / 倍率 / 耗时 / 流） */
.dsmh-usage-wide {
  display: flex;
  flex-direction: column;
  overflow-x: auto;
}
.dsmh-usage-wide .dsmh-usage-row {
  display: grid;
  grid-template-columns: 104px minmax(120px, 1.5fr) 96px 100px 52px 116px 34px;
  gap: 10px;
  align-items: baseline;
  padding: 7px 0;
  border-top: 1px solid var(--dsmh-hairline);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.dsmh-usage-wide .dsmh-usage-row:first-child { border-top: 0; }
.dsmh-usage-wide .dsmh-usage-row.is-head {
  padding: 0 0 6px;
  border-top: 0;
  border-bottom: 1px solid var(--dsmh-hairline);
  color: var(--dsmh-ink-3);
  font-size: 10.5px;
}
.dsmh-usage-wide .dsmh-usage-time { color: var(--dsmh-ink-2); }
.dsmh-usage-model-cell {
  color: var(--dsmh-ink);
  overflow: hidden;
  text-overflow: ellipsis;
}
.dsmh-usage-cost { color: var(--dsmh-ink); font-weight: 600; }
.dsmh-usage-latency { color: var(--dsmh-ink-2); font-size: 10.5px; }
.dsmh-usage-wide .is-num { text-align: right; }
.dsmh-usage-tokens { display: flex; flex-direction: column; align-items: flex-end; gap: 1px; }
.dsmh-usage-cache { color: var(--dsmh-ink-3); font-size: 10px; font-style: normal; }
.dsmh-tabs { display: grid; grid-template-columns: 128px minmax(0, 1fr); gap: 16px; align-items: start; }
.dsmh-nav { display: flex; flex-direction: column; gap: 2px; }
.dsmh-nav-item {
  display: flex; align-items: center; justify-content: space-between; gap: 6px;
  padding: 8px 10px; border: 0; border-radius: 8px;
  background: none; color: var(--dsmh-ink-2);
  font: inherit; font-size: 12.5px; text-align: left; cursor: pointer;
}
.dsmh-nav-item:hover { background: color-mix(in srgb, var(--dsmh-ink) 5%, transparent); color: var(--dsmh-ink); }
.dsmh-nav-item.is-active { background: color-mix(in srgb, var(--dsmh-ink) 8%, transparent); color: var(--dsmh-ink); font-weight: 600; }
.dsmh-nav-item[disabled] { opacity: 0.45; cursor: not-allowed; }
.dsmh-nav-count { color: var(--dsmh-ink-3); font-size: 10.5px; font-variant-numeric: tabular-nums; }
.dsmh-panes { min-width: 0; }
.dsmh-offscreen { display: none; }
@media (max-width: 720px) {
  .dsmh-tabs { grid-template-columns: 1fr; gap: 10px; }
  .dsmh-nav { flex-direction: row; flex-wrap: wrap; }
}
.dsmh-pager { display: flex; align-items: center; justify-content: flex-end; gap: 10px; margin-top: 10px; }
.dsmh-pager-info { color: var(--dsmh-ink-3); font-size: 11px; font-variant-numeric: tabular-nums; }
.dsmh-usage-wide .is-center { text-align: center; }
.dsmh-usage-flag {
  padding: 0 5px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsmh-accent) 14%, transparent);
  color: var(--dsmh-accent);
  font-size: 10px;
  font-style: normal;
  line-height: 16px;
}

/* ------------------------------------------------------------- 充值记录 */
.dsmh-recharge { display: flex; flex-direction: column; }
.dsmh-recharge-section {
  margin-top: 16px;
  padding-top: 13px;
  border-top: 1px solid var(--dsmh-hairline);
}
.dsmh-recharge-section-head {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 8px;
}
.dsmh-recharge-section-title {
  color: var(--dsmh-ink-2);
  font-size: 12px;
  font-weight: 600;
}
.dsmh-recharge-count {
  padding: 0 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsmh-ink) 6%, transparent);
  color: var(--dsmh-ink-3);
  font-size: 10.5px;
  line-height: 15px;
  font-variant-numeric: tabular-nums;
}
.dsmh-recharge-table { display: flex; flex-direction: column; }
.dsmh-recharge-row {
  display: grid;
  grid-template-columns: 104px 124px minmax(0, 1fr);
  gap: 16px;
  align-items: baseline;
  padding: 7px 0;
  border-top: 1px solid var(--dsmh-hairline);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.dsmh-recharge-row:first-child { border-top: 0; }
.dsmh-recharge-row.is-head {
  padding: 0 0 6px;
  border-top: 0;
  border-bottom: 1px solid var(--dsmh-hairline);
  color: var(--dsmh-ink-3);
  font-size: 10.5px;
}
.dsmh-recharge-time { color: var(--dsmh-ink-2); white-space: nowrap; }
.dsmh-recharge-amount { color: var(--dsmh-ok); font-weight: 600; }
.dsmh-recharge-code {
  color: var(--dsmh-ink-2);
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dsmh-recharge-row .is-num { text-align: right; }

/* ------------------------------------------------------------- 公告 */
.dsmh-notices {
  display: flex;
  flex-direction: column;
  gap: 7px;
  margin: 0;
  padding-left: 18px;
  color: var(--dsmh-ink-2);
  font-size: 12.5px;
  line-height: 1.6;
}
.dsmh-notices li { overflow-wrap: anywhere; }
.dsmh-notices li::marker { color: var(--dsmh-accent); }
.dsmh-alert .dsmh-btn { height: 26px; padding: 0 9px; font-size: 12px; flex: none; }

/* ------------------------------------------------------------- 待激活 */
.dsmh-pending {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 4px 2px 2px;
  flex-wrap: wrap;
}
.dsmh-pending-badge {
  display: grid;
  place-items: center;
  flex: none;
  width: 40px;
  height: 40px;
  border-radius: var(--dsw-radius-md, 12px);
  background: color-mix(in srgb, var(--dsmh-accent) 12%, transparent);
  color: var(--dsmh-accent);
}
.dsmh-pending-main { flex: 1 1 300px; min-width: 0; }
.dsmh-pending-title {
  font-size: 15px;
  font-weight: 620;
  letter-spacing: -0.01em;
  line-height: 1.4;
}
.dsmh-pending-desc { margin-top: 4px; color: var(--dsmh-ink-2); font-size: 12.5px; line-height: 1.6; }
.dsmh-pending-hint { margin-top: 6px; color: var(--dsmh-ink-3); font-size: 11.5px; line-height: 1.6; }
.dsmh-pending-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-left: auto;
}

/* ------------------------------------------------------------- 空态 / 骨架 */
.dsmh-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 7px;
  padding: 22px 12px 18px;
  text-align: center;
}
.dsmh-empty-ico {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  background: var(--dsmh-soft);
  color: var(--dsmh-ink-3);
}
.dsmh-empty-title { color: var(--dsmh-ink-2); font-size: 12.5px; font-weight: 550; }
.dsmh-empty-hint { max-width: 300px; color: var(--dsmh-ink-3); font-size: 11px; line-height: 1.6; }
.dsmh-sk {
  border-radius: var(--dsw-radius-sm, 8px);
  background-color: var(--dsw-alias-bg-skeleton, rgba(0, 0, 0, .04));
  background-image: linear-gradient(
    90deg,
    transparent 25%,
    color-mix(in srgb, var(--dsmh-ink) 7%, transparent) 37%,
    transparent 63%
  );
  background-size: 400% 100%;
  animation: dsmh-shimmer 1.5s ease infinite;
}
.dsmh-sk-line { height: 10px; }
.dsmh-sk-amount { height: 32px; width: 42%; border-radius: 10px; }
@keyframes dsmh-shimmer {
  0% { background-position: 100% 50%; }
  100% { background-position: 0 50%; }
}
.dsmh-skeleton { display: flex; flex-direction: column; gap: 11px; }

/* ------------------------------------------------------------- 页脚 */
.dsmh-status {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 7px 12px;
  padding: 2px 4px;
  color: var(--dsmh-ink-3);
  font-size: 11px;
}
.dsmh-status .dsmh-mono {
  font-family: var(--dsw-font-family-code, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-size: 10.5px;
  color: var(--dsmh-ink-2);
  overflow-wrap: anywhere;
}
.dsmh-status .dsmh-sep { width: 1px; height: 10px; background: var(--dsmh-line-strong); opacity: .6; }
.dsmh-status .dsmh-link { font-size: 11px; }

/* ------------------------------------------------------------- 输入框挂件
   宿主在输入框下方有一行统计条（tok/s、缓存命中等），挂件必须是同量级的安静文字，
   不加边框、不用大字、不换行。 */
.dsmh-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin: 0;
  padding: 0 2px;
  border: 0;
  background: none;
  color: var(--dsw-alias-label-secondary, #61666b);
  font-family: inherit;
  font-size: 12px;
  font-weight: 400;
  line-height: 18px;
  letter-spacing: 0;
  white-space: nowrap;
  cursor: pointer;
}
.dsmh-chip:hover { color: var(--dsw-alias-label-primary, #0f1115); }
.dsmh-chip:focus-visible {
  outline: 1px solid var(--dsw-focus-ring-color, var(--dsw-alias-link, #4176e6));
  outline-offset: 2px;
  border-radius: var(--dsw-radius-xs, 4px);
}
.dsmh-chip .dsmh-chip-dot {
  width: 5px;
  height: 5px;
  flex: none;
  border-radius: 50%;
  background: var(--dsw-alias-state-success-primary, #22c55e);
}
.dsmh-chip.warn .dsmh-chip-dot { background: var(--dsw-alias-state-warn-primary, #f59e0b); }
.dsmh-chip.err .dsmh-chip-dot { background: var(--dsw-alias-state-error-primary, #ec1313); }
.dsmh-chip.err { color: var(--dsw-alias-state-error-primary, #ec1313); }
.dsmh-chip .dsmh-chip-meter {
  width: 24px;
  height: 3px;
  flex: none;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #0f1115) 12%, transparent);
  overflow: hidden;
}
.dsmh-chip .dsmh-chip-meter i {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: currentColor;
  opacity: .7;
}
.dsmh-chip .dsmh-chip-sep { color: var(--dsw-alias-border-l3, rgba(0, 0, 0, .12)); }
.dsmh-chip .dsmh-chip-value { color: inherit; font-variant-numeric: tabular-nums; }
.dsmh-chip .dsmh-chip-offline { color: var(--dsw-alias-state-warn-primary, #f59e0b); }

/* ------------------------------------------------------------- 响应式 */
@media (max-width: 760px) {
  .dsmh-split { grid-template-columns: minmax(0, 1fr); }
  .dsmh-hero-body { flex-direction: column; align-items: flex-start; gap: 14px; }
  .dsmh-donut { align-self: center; }
  .dsmh-head { flex-direction: column; align-items: stretch; }
  .dsmh-actions { justify-content: flex-start; }
}
@media (prefers-reduced-motion: reduce) {
  .dsmh-busybar i,
  .dsmh-sk { animation: none; }
  .dsmh-meter i,
  .dsmh-donut-fill { transition: none; }
}
`

    /* ------------------------------------------------------------ 基础件 */

    /**
     * 样式必须由「每个可见组件自己渲染」，不能只挂在面板页里：
     * 额度挂件渲染在输入框下方、面板可能还没被打开过，页面上没有 <style> 时
     * 挂件会退回宿主字号（偏大偏粗），非常突兀。重复插入同一份规则是无害的。
     */
    function Styles() {
      return h('style', { 'data-dsh-model-hub': 'styles' }, CSS)
    }

    const ICON_PATHS = {
      refresh: ['M20 11.2a8 8 0 1 0-.7 4.1', 'M20 5.2v6h-6'],
      shield: ['M12 3.4 18.8 6v5.5c0 4.1-2.9 7.2-6.8 9-3.9-1.8-6.8-4.9-6.8-9V6z', 'M9.3 12.1l1.9 1.9 3.4-3.5'],
      key: ['M15.2 8.6a3.4 3.4 0 1 1-3.4 3.4', 'M11.8 12h-7.4', 'M7.6 12v2.4'],
      gauge: ['M4 17.4a8 8 0 1 1 16 0', 'M12 17.4l3.9-4.9', 'M12 17.4h.01'],
      clock: ['M12 20.6a8.6 8.6 0 1 0 0-17.2 8.6 8.6 0 0 0 0 17.2z', 'M12 7.8V12l2.9 1.7'],
      user: ['M12 12.1a3.9 3.9 0 1 0 0-7.8 3.9 3.9 0 0 0 0 7.8z', 'M4.8 19.7c.8-3.4 3.7-5.4 7.2-5.4s6.4 2 7.2 5.4'],
      alert: ['M12 4.6 20.7 19.4H3.3z', 'M12 10.1v4', 'M12 16.9v.2'],
      info: ['M12 20.6a8.6 8.6 0 1 0 0-17.2 8.6 8.6 0 0 0 0 17.2z', 'M12 11.2v5', 'M12 8.1v.2'],
      eye: ['M2.8 12S6.5 6 12 6s9.2 6 9.2 6-3.7 6-9.2 6-9.2-6-9.2-6z', 'M12 14.4a2.4 2.4 0 1 0 0-4.8 2.4 2.4 0 0 0 0 4.8z'],
      eyeOff: ['M4.2 4.2l15.6 15.6', 'M9.9 6.4A9.5 9.5 0 0 1 12 6.2c5.5 0 9.2 5.8 9.2 5.8a17.6 17.6 0 0 1-3 3.4', 'M6.4 8.2A17.4 17.4 0 0 0 2.8 12s3.7 5.8 9.2 5.8c1.2 0 2.3-.2 3.3-.7'],
      undo: ['M9.4 14.2 4.8 9.6l4.6-4.6', 'M4.8 9.6h8.4a5.4 5.4 0 0 1 0 10.8H8.6'],
      cloudOff: ['M4.2 4.2l15.6 15.6', 'M18 15.4a4.8 4.8 0 0 0-1.3-9.2 5.8 5.8 0 0 0-10.3 1.9', 'M6.4 8.5A5.2 5.2 0 0 0 7.7 18.6h8.6'],
      wallet: [
        'M3.2 8.4A2.6 2.6 0 0 1 5.8 5.8h12.4a2.6 2.6 0 0 1 2.6 2.6v7.2a2.6 2.6 0 0 1-2.6 2.6H5.8a2.6 2.6 0 0 1-2.6-2.6z',
        'M3.2 10.6h17.6',
        'M16.2 14.4h1.4',
      ],
    }

    /** 统一图标：stroke 用 currentColor，尺寸跟字号走。 */
    function Icon(props) {
      const paths = ICON_PATHS[props.name] ?? ICON_PATHS.info
      const size = typeof props.size === 'number' && props.size > 0 ? props.size : 14
      return h(
        'svg',
        {
          className: 'dsmh-ico',
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: props.width ?? 1.7,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          focusable: 'false',
        },
        ...paths.map((d, index) => h('path', { key: 'p' + index, d })),
      )
    }

    function Card(props) {
      const cls = ['dsmh-card'].concat(props.className ? [props.className] : []).join(' ')
      return h(
        'section',
        { className: cls, 'aria-labelledby': props.titleId },
        h(
          'header',
          { className: 'dsmh-card-head' },
          h('h2', { id: props.titleId }, props.title),
          props.extra ? h('div', { className: 'dsmh-card-extra' }, props.extra) : null,
        ),
        props.children,
      )
    }

    function Pill(props) {
      const cls = 'dsmh-pill' + (props.tone ? ' ' + props.tone : '')
      return h('span', { className: cls, title: props.title }, h('span', { className: 'dsmh-dot' }), props.text)
    }

    function KeyValues(props) {
      const items = props.items.filter(
        (item) => item && item.value !== undefined && item.value !== null && item.value !== '',
      )
      if (items.length === 0) return props.empty ?? null
      return h(
        'dl',
        { className: 'dsmh-kv' },
        ...items.map((item) =>
          h('div', { className: 'dsmh-kv-row', key: item.key }, h('dt', null, item.label), h('dd', null, item.value)),
        ),
      )
    }

    function Empty(props) {
      return h(
        'div',
        { className: 'dsmh-empty' },
        h('span', { className: 'dsmh-empty-ico' }, h(Icon, { name: props.icon ?? 'info', size: 16 })),
        h('div', { className: 'dsmh-empty-title' }, props.title),
        props.hint ? h('div', { className: 'dsmh-empty-hint' }, props.hint) : null,
      )
    }

    /** 环形仪表：percent 是「已用」比例，缺省时画一圈底色。 */
    function Donut(props) {
      const radius = 44
      const circumference = 2 * Math.PI * radius
      const rawPercent = typeof props.percent === 'number' ? Math.min(100, Math.max(0, props.percent)) : 0
      // 极小额度（0.0008%）也要看得见一小段弧，否则和「完全没用量」看起来一样
      const percent = rawPercent > 0 ? Math.max(rawPercent, 0.6) : 0
      return h(
        'div',
        { className: 'dsmh-donut', role: 'img', 'aria-label': props.label },
        h(
          'svg',
          { viewBox: '0 0 104 104' },
          h('circle', {
            className: 'dsmh-donut-track',
            cx: 52,
            cy: 52,
            r: radius,
            fill: 'none',
            strokeWidth: 8,
          }),
          h('circle', {
            className: 'dsmh-donut-fill',
            cx: 52,
            cy: 52,
            r: radius,
            fill: 'none',
            strokeWidth: 8,
            strokeLinecap: 'round',
            strokeDasharray: String(circumference),
            strokeDashoffset: String(circumference * (1 - percent / 100)),
          }),
        ),
        h(
          'div',
          { className: 'dsmh-donut-centre' },
          h('span', { className: 'dsmh-donut-value' }, props.percentText !== undefined ? props.percentText + '%' : typeof props.percent === 'number' ? percent + '%' : '—'),
          h('span', { className: 'dsmh-donut-label' }, props.caption),
        ),
      )
    }

    /* ------------------------------------------------------------ 额度卡 */

    /**
     * 「待激活」：刚装好、还没绑定配置服务端时该有的样子。
     * 这不是故障——不发请求、不报错、不显示任何数字，只说明现在该做什么。
     */
    function PendingView(props) {
      const t = props.t
      const unconfigured = props.activation === 'unconfigured'
      const unlicensed = props.activation === 'unlicensed'
      const hintKey = unconfigured
        ? 'pending.hintUnconfigured'
        : unlicensed
          ? 'pending.hintUnlicensed'
          : props.failure === 'unauthorized'
            ? 'pending.hintRejected'
            : props.failure === 'deviceLimit'
              ? 'pending.hintDevice'
              : props.failure === 'notReady'
                ? 'pending.hintNotReady'
                : 'pending.hintPending'
      return h(
        'div',
        { className: 'dsmh-pending' },
        h('span', { className: 'dsmh-pending-badge' }, h(Icon, { name: 'shield', size: 17 })),
        h(
          'div',
          { className: 'dsmh-pending-main' },
          h('div', { className: 'dsmh-pending-title' }, textOf(t, 'pending.title')),
          h('div', { className: 'dsmh-pending-desc' }, textOf(t, 'pending.desc')),
          h('div', { className: 'dsmh-pending-hint' }, textOf(t, hintKey)),
        ),
        h(
          'div',
          { className: 'dsmh-pending-actions' },
          h(
            'button',
            { type: 'button', className: 'dsmh-btn is-primary', onClick: props.onFocusToken },
            h(Icon, { name: 'key', size: 12 }),
            textOf(t, 'pending.action'),
          ),
          unconfigured || unlicensed
            ? null
            : h(
                'button',
                { type: 'button', className: 'dsmh-btn', disabled: Boolean(props.busy), onClick: props.onRetry },
                textOf(t, 'pending.retry'),
              ),
        ),
      )
    }

    function QuotaCard(props) {
      const t = props.t
      const quota = readQuota(props.quota)
      const inactive =
        props.activation === 'unconfigured' || props.activation === 'unlicensed' || props.activation === 'pending'
      // 待激活优先于一切：没开通就一个数字都不显示（哪怕手里有旧缓存）
      if (inactive) {
        return h(
          Card,
          {
            title: textOf(t, 'quota.title'),
            titleId: 'dsmh-quota',
            extra: h(Pill, { text: textOf(t, 'pending.title'), tone: 'warn' }),
          },
          h(PendingView, {
            t,
            activation: props.activation,
            failure: props.failure,
            busy: props.busy,
            onRetry: props.onRetry,
            onFocusToken: props.onFocusToken,
          }),
        )
      }
      if (!quota) {
        return h(
          Card,
          { title: textOf(t, 'quota.title'), titleId: 'dsmh-quota' },
          h(Empty, { icon: 'gauge', title: textOf(t, 'quota.none'), hint: textOf(t, 'quota.noneHint') }),
        )
      }

      const toneClass = quota.tone === 'err' ? ' is-err' : quota.tone === 'warn' ? ' is-warn' : ''
      const percentText = formatPercentText(quota.ratio)
      const percentLabel = percentText === null ? null : fill(textOf(t, 'quota.percentUsed'), { percent: percentText })

      return h(
        Card,
        {
          title: textOf(t, 'quota.title'),
          titleId: 'dsmh-quota',
          className: 'dsmh-hero' + toneClass,
          extra: h(
            'div',
            { className: 'dsmh-quota-head' },
            percentLabel ? h(Pill, { text: percentLabel, tone: quota.tone }) : null,
            h(
              'button',
              {
                type: 'button',
                className: 'dsmh-btn is-compact',
                title: textOf(t, 'quota.refresh'),
                disabled: Boolean(props.busy),
                onClick: () => props.onRefreshQuota && props.onRefreshQuota(),
              },
              h(Icon, { name: 'refresh', size: 12 }),
              props.busyQuota ? textOf(t, 'panel.busy.quota') : textOf(t, 'quota.refresh'),
            ),
          ),
        },
        h(
          'div',
          { className: 'dsmh-hero-body' },
          h(
            'div',
            { className: 'dsmh-hero-main' },
            h(
              'div',
              { className: 'dsmh-eyebrow' },
              h(Icon, { name: 'gauge', size: 12 }),
              textOf(t, 'quota.remaining'),
              props.providerName ? h('span', { className: 'dsmh-eyebrow-tag' }, props.providerName) : null,
            ),
            h(
              'div',
              { className: 'dsmh-amount' + (quota.exhausted ? ' is-exhausted' : '') },
              formatQuota(quota.remaining, quota.unit),
              quotaUnitLabel(quota.unit) ? h('span', null, quotaUnitLabel(quota.unit)) : null,
            ),
            h(
              'div',
              { className: 'dsmh-meter' },
              h('i', {
                // 极小额度的进度条也要有一点点宽度，否则看起来像根本没用量
                style: { width: Math.max(quota.percent ?? 0, quota.used > 0 ? 0.5 : 0) + '%' },
              }),
            ),
            h(
              'div',
              { className: 'dsmh-stats' },
              h(
                'div',
                { className: 'dsmh-stat' },
                h('span', { className: 'dsmh-stat-k' }, textOf(t, 'quota.used')),
                h(
                  'span',
                  { className: 'dsmh-stat-v' },
                  formatQuota(quota.used, quota.unit),
                  quotaUnitLabel(quota.unit) ? h('small', null, quotaUnitLabel(quota.unit)) : null,
                ),
              ),
              typeof props.usage?.todayUsed === 'number'
                ? h(
                    'div',
                    { className: 'dsmh-stat' },
                    h('span', { className: 'dsmh-stat-k' }, textOf(t, 'quota.today')),
                    h(
                      'span',
                      { className: 'dsmh-stat-v' },
                      formatQuota(props.usage.todayUsed, quota.unit),
                      quotaUnitLabel(quota.unit) ? h('small', null, quotaUnitLabel(quota.unit)) : null,
                    ),
                  )
                : null,
              quota.limit !== undefined
                ? h(
                    'div',
                    { className: 'dsmh-stat' },
                    h('span', { className: 'dsmh-stat-k' }, textOf(t, 'quota.limit')),
                    h(
                      'span',
                      { className: 'dsmh-stat-v' },
                      formatQuota(quota.limit, quota.unit),
                      quotaUnitLabel(quota.unit) ? h('small', null, quotaUnitLabel(quota.unit)) : null,
                    ),
                  )
                : null,
              quota.rechargeBalance !== undefined
                ? h(
                    'div',
                    { className: 'dsmh-stat' },
                    h('span', { className: 'dsmh-stat-k' }, textOf(t, 'quota.rechargeBalance')),
                    h('span', { className: 'dsmh-stat-v' }, formatQuota(quota.rechargeBalance, quota.unit)),
                  )
                : null,
              h(
                'div',
                { className: 'dsmh-stat' },
                h('span', { className: 'dsmh-stat-k' }, textOf(t, 'quota.reset')),
                h('span', { className: 'dsmh-stat-v' }, quota.resetAt ? formatDate(quota.resetAt) : textOf(t, 'common.dash')),
              ),
            ),
          ),
          h(Donut, {
            percent: quota.percent,
            percentText,
            caption: textOf(t, 'quota.used'),
            label:
              textOf(t, 'quota.remaining') +
              ' ' +
              formatQuotaExact(quota.remaining, quota.unit) +
              ' / ' +
              formatQuotaExact(quota.limit, quota.unit),
          }),
        ),
      )
    }

    /* ------------------------------------------------------------ 使用记录卡 */

    /**
     * 使用记录：按时间倒序列出每次消耗。
     * 数据来自 Host 的本地采样（后端只有 quota.used 这个累计值，没有客户端用量明细接口）。
     */
    function UsageCard(props) {
      const t = props.t
      const unit = props.unit
      const usage = props.usage
      const events = Array.isArray(usage?.events) ? usage.events : []
      const fromServer = usage?.source === 'server'
      const paging = usage?.pagination && usage.pagination.pages > 1 ? usage.pagination : null
      // 服务端明细带模型/tokens/倍率/耗时；本机采样只有时间与差值
      const hasRate = events.some((event) => typeof event?.rate === 'number')
      const hasLatency = events.some((event) => typeof event?.latencyMs === 'number' || typeof event?.firstTokenMs === 'number')
      const hasStream = events.some((event) => typeof event?.stream === 'boolean')
      const tokensOf = (event) => {
        const prompt = typeof event?.promptTokens === 'number' ? event.promptTokens : undefined
        const completion = typeof event?.completionTokens === 'number' ? event.completionTokens : undefined
        if (prompt !== undefined || completion !== undefined) {
          return formatExact(prompt ?? 0) + ' / ' + formatExact(completion ?? 0)
        }
        return typeof event?.tokens === 'number' ? formatExact(event.tokens) : textOf(t, 'common.dash')
      }
      const latencyOf = (event) => {
        const parts = []
        if (typeof event?.firstTokenMs === 'number') parts.push(textOf(t, 'usage.firstToken') + ' ' + formatDuration(event.firstTokenMs))
        if (typeof event?.latencyMs === 'number') parts.push(textOf(t, 'usage.totalTime') + ' ' + formatDuration(event.latencyMs))
        return parts.length > 0 ? parts.join(' · ') : textOf(t, 'common.dash')
      }

      const wideTable = h(
        'div',
        { className: 'dsmh-usage-wide' },
        h(
          'div',
          { className: 'dsmh-usage-row is-head' },
          h('span', null, textOf(t, 'usage.time')),
          h('span', null, textOf(t, 'usage.model')),
          h('span', { className: 'is-num' }, textOf(t, 'usage.tokens')),
          h('span', { className: 'is-num' }, textOf(t, 'usage.cost')),
          hasRate ? h('span', { className: 'is-num' }, textOf(t, 'usage.rate')) : null,
          hasLatency ? h('span', null, textOf(t, 'usage.latency')) : null,
          hasStream ? h('span', { className: 'is-center' }, textOf(t, 'usage.stream')) : null,
        ),
        ...events.map((event) =>
          h(
            'div',
            { className: 'dsmh-usage-row', key: String(event.at), title: event?.detail || undefined },
            h('span', { className: 'dsmh-usage-time' }, formatTimeShort(event.at)),
            h('span', { className: 'dsmh-usage-model-cell', title: event?.model || '' }, event?.model || textOf(t, 'common.dash')),
            h(
              'span',
              { className: 'is-num dsmh-usage-tokens' },
              h('span', null, tokensOf(event)),
              typeof event?.cachedTokens === 'number' && event.cachedTokens > 0
                ? h('em', { className: 'dsmh-usage-cache' }, textOf(t, 'usage.cache') + ' ' + formatExact(event.cachedTokens))
                : null,
            ),
            h('span', { className: 'is-num dsmh-usage-cost' }, formatQuota(event.delta, unit)),
            hasRate ? h('span', { className: 'is-num' }, formatRate(event.rate)) : null,
            hasLatency ? h('span', { className: 'dsmh-usage-latency' }, latencyOf(event)) : null,
            hasStream
              ? h(
                  'span',
                  { className: 'is-center' },
                  event?.stream === true
                    ? h('em', { className: 'dsmh-usage-flag' }, textOf(t, 'usage.streamOn'))
                    : textOf(t, 'common.dash'),
                )
              : null,
          ),
        ),
      )

      const compactTable = h(
        'div',
        { className: 'dsmh-usage' },
        h(
          'div',
          { className: 'dsmh-usage-head' },
          h('span', null, textOf(t, 'usage.time')),
          h('span', { className: 'dsmh-usage-delta' }, textOf(t, 'usage.delta')),
          h('span', { className: 'dsmh-usage-total' }, textOf(t, 'usage.total')),
        ),
        ...events.map((event) =>
          h(
            'div',
            { className: 'dsmh-usage-row', key: String(event.at), title: event?.detail || undefined },
            h('span', { className: 'dsmh-usage-time' }, formatTime(event.at)),
            h('span', { className: 'dsmh-usage-delta' }, '−' + formatQuota(event.delta, unit)),
            h(
              'span',
              { className: 'dsmh-usage-total' },
              typeof event?.used === 'number' ? formatQuota(event.used, unit) : textOf(t, 'common.dash'),
            ),
          ),
        ),
      )

      return h(
        Card,
        {
          title: textOf(t, 'usage.title'),
          titleId: 'dsmh-usage',
          extra: fromServer ? h(Pill, { text: textOf(t, 'usage.sourceServer'), tone: 'ok' }) : null,
        },
        events.length === 0
          ? h(Empty, { icon: 'clock', title: textOf(t, 'usage.empty'), hint: textOf(t, 'usage.emptyHint') })
          : fromServer
            ? wideTable
            : compactTable,
        fromServer && paging && paging.pages > 1
          ? h(
              'div',
              { className: 'dsmh-pager' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsmh-btn is-sm',
                  disabled: paging.page <= 1,
                  onClick: () => props.onUsagePage(paging.page - 1),
                },
                '‹ ' + textOf(t, 'usage.prev'),
              ),
              h(
                'span',
                { className: 'dsmh-pager-info' },
                fill(textOf(t, 'usage.pageInfo'), { page: paging.page, pages: paging.pages, total: paging.total }),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsmh-btn is-sm',
                  disabled: paging.page >= paging.pages,
                  onClick: () => props.onUsagePage(paging.page + 1),
                },
                textOf(t, 'usage.next') + ' ›',
              ),
            )
          : null,
        events.length > 0
          ? h('p', { className: 'dsmh-hint' }, textOf(t, fromServer ? 'usage.hintServer' : 'usage.hint'))
          : null,
      )
    }

    /* ------------------------------------------------------------ 公告卡 */

    function NoticeCard(props) {
      const t = props.t
      const notices = Array.isArray(props.notices) ? props.notices : []
      return h(
        Card,
        { title: textOf(t, 'notice.title'), titleId: 'dsmh-notices' },
        notices.length === 0
          ? h('div', { className: 'dsmh-empty' }, h('div', { className: 'dsmh-empty-title' }, textOf(t, 'notice.empty')))
          : h(
              'ul',
              { className: 'dsmh-notices' },
              ...notices.map((line, index) => h('li', { key: 'notice-' + index }, String(line))),
            ),
      )
    }

    /* ------------------------------------------------------------ 充值卡 */

    /**
     * 充值：输入充值码 → 提交给 Host → Host 用本机保存的授权码调
     * `POST /api/v1/client/recharge { licenseCode, rechargeCode }`。
     * 授权码始终留在 Host，不经过页面。充值记录走 `GET /api/v1/client/recharges`。
     */
    function RechargeCard(props) {
      const t = props.t
      const unit = props.unit
      const configured = Boolean(props.data?.token?.configured)
      const [code, setCode] = useState('')
      const [busy, setBusy] = useState(false)
      const [status, setStatus] = useState(null)
      const [records, setRecords] = useState([])
      const [total, setTotal] = useState(0)

      const load = useCallback(async () => {
        try {
          const data = await api('recharges')
          if (Array.isArray(data?.records)) {
            setRecords(data.records)
            setTotal(typeof data.total === 'number' ? data.total : data.records.length)
          }
        } catch {
          /* 记录拉不到不影响充值本身 */
        }
      }, [])

      useEffect(() => {
        if (configured) void load()
      }, [configured, load])

      const submit = async () => {
        const text = typeof code === 'string' ? code.trim() : ''
        if (!text || busy) return
        setBusy(true)
        setStatus(null)
        try {
          const res = await props.onRecharge(text)
          if (!res?.ok) {
            setStatus({ tone: 'err', text: textOf(t, 'recharge.failed') + '：' + friendlyError(t, res?.error) })
            return
          }
          const result = res.data?.recharge
          if (result?.duplicated) {
            // 重复提交：不能报成功。区分"这枚码本机已经用过"和"服务端没新增到账"
            setStatus({
              tone: 'warn',
              text:
                result.duplicateReason === 'local-ledger' || result.duplicateReason === 'server'
                  ? textOf(t, 'recharge.duplicated')
                  : textOf(t, 'recharge.noCredit'),
            })
          } else {
            const amountText =
              typeof result?.amount === 'number' ? ' '+ formatQuota(result.amount, unit) : ''
            setStatus({ tone: 'ok', text: textOf(t, 'recharge.ok') + amountText })
          }
          setCode('')
          await load()
        } finally {
          setBusy(false)
        }
      }

      const recordsBlock =
        records.length === 0
          ? h('div', { className: 'dsmh-hint' }, textOf(t, 'recharge.empty'))
          : h(
              'div',
              { className: 'dsmh-recharge-table' },
              h(
                'div',
                { className: 'dsmh-recharge-row is-head' },
                h('span', null, textOf(t, 'usage.time')),
                h('span', { className: 'is-num' }, textOf(t, 'recharge.amount')),
                h('span', { className: 'is-code' }, textOf(t, 'recharge.source')),
              ),
              ...records.map((record, index) =>
                h(
                  'div',
                  { className: 'dsmh-recharge-row', key: String(record?.id ?? record?.at ?? index) },
                  h('span', { className: 'dsmh-recharge-time' }, record?.at ? formatTime(record.at) : '—'),
                  h('span', { className: 'dsmh-recharge-amount is-num' }, '+ ' + formatQuota(record?.amount, unit)),
                  h(
                    'span',
                    { className: 'dsmh-recharge-code is-code', title: record?.codeHint || '' },
                    record?.codeHint || (record?.source === 'manual' ? textOf(t, 'recharge.manual') : textOf(t, 'common.dash')),
                  ),
                ),
              ),
            )

      return h(
        Card,
        {
          title: textOf(t, 'recharge.title'),
          titleId: 'dsmh-recharge',
        },
        !configured
          ? h(Empty, { icon: 'wallet', title: textOf(t, 'recharge.needLicense') })
          : h(
              'div',
              { className: 'dsmh-recharge' },
              h(
                'div',
                { className: 'dsmh-token-form' },
                h(
                  'div',
                  { className: 'dsmh-field' + (busy ? ' is-disabled' : '') },
                  h(Icon, { name: 'wallet', size: 13 }),
                  h('input', {
                    type: 'text',
                    value: code,
                    placeholder: textOf(t, 'recharge.placeholder'),
                    autoComplete: 'off',
                    spellCheck: false,
                    'aria-label': textOf(t, 'recharge.title'),
                    disabled: busy,
                    onChange: (event) => setCode(String(event?.target?.value ?? '')),
                    onKeyDown: (event) => {
                      if (event?.key === 'Enter') void submit()
                    },
                  }),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsmh-btn is-primary is-tall',
                    disabled: busy || !(typeof code === 'string' && code.trim()),
                    onClick: () => void submit(),
                  },
                  busy ? textOf(t, 'recharge.busy') : textOf(t, 'recharge.submit'),
                ),
              ),
              status
                ? h(
                    'p',
                    { className: 'dsmh-token-status is-' + status.tone },
                    h(Icon, { name: status.tone === 'err' ? 'alert' : status.tone === 'ok' ? 'shield' : 'info', size: 12 }),
                    h('span', null, status.text),
                  )
                : null,
              h(
                'div',
                { className: 'dsmh-recharge-section' },
                h(
                  'div',
                  { className: 'dsmh-recharge-section-head' },
                  h('span', { className: 'dsmh-recharge-section-title' }, textOf(t, 'recharge.records')),
                  total > 0 ? h('span', { className: 'dsmh-recharge-count' }, String(total)) : null,
                ),
                recordsBlock,
              ),
            ),
      )
    }

    /* ------------------------------------------------------------ 账号卡 */

    function AccountCard(props) {
      const t = props.t
      const account = props.account
      const name = account ? String(account.name ?? account.id ?? '').trim() : ''
      const initial = name ? name.slice(0, 1) : '?'
      const headExtra = account?.plan ? h(Pill, { text: String(account.plan).toUpperCase(), tone: 'ok' }) : null

      // 状态是枚举（active / expired / disabled）：显示成中文，非 active 时额度会按 0 计，得说明一句
      const rawStatus = account?.status ? String(account.status).trim() : ''
      const statusKey = ACCOUNT_STATUS_KEYS[rawStatus.toLowerCase()]
      const statusText = statusKey ? textOf(t, statusKey) : rawStatus || undefined
      const inactive = Boolean(rawStatus) && rawStatus.toLowerCase() !== 'active'
      // expiresAt 为 null 表示永不过期（契约允许）
      const expiresText = account
        ? account.expiresAt
          ? formatDate(account.expiresAt)
          : textOf(t, 'account.forever')
        : undefined

      return h(
        Card,
        { title: textOf(t, 'account.title'), titleId: 'dsmh-account', extra: headExtra },
        account
          ? h(
              'div',
              null,
              h(
                'div',
                { className: 'dsmh-ident' },
                h('span', { className: 'dsmh-avatar', 'aria-hidden': true }, initial || '?'),
                h(
                  'div',
                  { className: 'dsmh-ident-main' },
                  h('div', { className: 'dsmh-ident-name', title: name }, name || textOf(t, 'account.anonymous')),
                  h('div', { className: 'dsmh-ident-sub' }, account.id ? String(account.id) : textOf(t, 'common.dash')),
                ),
              ),
              h(KeyValues, {
                items: [
                  { key: 'plan', label: textOf(t, 'account.plan'), value: account.plan },
                  { key: 'status', label: textOf(t, 'account.status'), value: statusText },
                  { key: 'expires', label: textOf(t, 'account.expires'), value: expiresText },
                ],
              }),
              inactive
                ? h(
                    'p',
                    { className: 'dsmh-token-status is-warn' },
                    h(Icon, { name: 'alert', size: 12 }),
                    h('span', null, textOf(t, 'account.inactiveHint')),
                  )
                : null,
            )
          : h(Empty, { icon: 'user', title: textOf(t, 'account.none'), hint: textOf(t, 'account.noneHint') }),
      )
    }

    /* ------------------------------------------------------------ 授权码卡 */

    function TokenCard(props) {
      const t = props.t
      const [draft, setDraft] = useState('')
      const [reveal, setReveal] = useState(false)
      const [status, setStatus] = useState(null)
      const [confirmClear, setConfirmClear] = useState(false)
      const configured = Boolean(props.data?.token?.configured)
      const draftText = typeof draft === 'string' ? draft.trim() : ''
      const busy = Boolean(props.busy)

      /** 用户常把卡密连引号一起粘进来（"MH-XXX" 也被后端当合法，但存着难看），统一去掉首尾空白与成对引号 */
      const normalizeTokenText = (value) =>
        String(value ?? '')
          .trim()
          .replace(/^["'“”‘’`]+/, '')
          .replace(/["'“”‘’`]+$/, '')
          .trim()

      /**
       * 保存授权码必须有明确结果：点了按钮一定要看到一句话（成功/已保存未校验/失败）。
       * 之前这里只是"发出去就不管了"，服务端没绑的时候看起来就像按钮坏了。
       */
      const submit = async () => {
        const text = normalizeTokenText(draftText)
        if (!text || busy) return
        setStatus(null)
        let res = null
        try {
          res = await props.onSave(text)
        } catch (error) {
          res = { ok: false, error: String(error?.message ?? error) }
        }
        if (!res) return
        if (!res.ok) {
          setStatus({ tone: 'err', text: textOf(t, 'token.saveFailed') + '：' + friendlyError(t, res.error) })
          return
        }
        const tokenResult = res.data?.tokenResult
        if (tokenResult?.verified) {
          setStatus({ tone: 'ok', text: textOf(t, 'token.savedVerified') })
          setDraft('')
          setReveal(false)
          return
        }
        if (tokenResult?.reason === 'rejected') {
          // 服务端明确拒绝：Host 已清空本地登录状态，这里必须说清楚而不是"连不上"
          setStatus({ tone: 'err', text: textOf(t, 'token.rejected') })
          setDraft('')
          setReveal(false)
          return
        }
        if (tokenResult?.saved) {
          // 存进本机了，但还没有服务端可校验——说清楚，别让人以为成功或失败
          setStatus({
            tone: 'warn',
            text: textOf(t, tokenResult.reason === 'unconfigured' ? 'token.savedNoServer' : 'token.savedUnverified'),
          })
          setDraft('')
          setReveal(false)
          return
        }
        if (!tokenResult) {
          // 老版本 Host 不返回 tokenResult：至少别假装成功
          setStatus({ tone: 'warn', text: textOf(t, 'token.savedUnknown') })
          return
        }
        setStatus({
          tone: 'err',
          text: textOf(t, 'token.saveFailed') + '：' + friendlyError(t, tokenResult?.error),
        })
      }

      /** 退出登录：两段式确认，避免手滑把卡密清掉。 */
      const clear = async () => {
        if (busy) return
        if (!confirmClear) {
          setConfirmClear(true)
          return
        }
        setConfirmClear(false)
        setStatus(null)
        let res = null
        try {
          res = await props.onClear()
        } catch (error) {
          res = { ok: false, error: String(error?.message ?? error) }
        }
        if (!res) return
        const tokenResult = res.data?.tokenResult
        if (!res.ok || !tokenResult) {
          setStatus({ tone: 'err', text: textOf(t, 'token.clearFailed') + '：' + friendlyError(t, res.error) })
          return
        }
        if (tokenResult.cleared) {
          setStatus({ tone: 'warn', text: textOf(t, 'token.cleared') })
          return
        }
        setStatus({
          tone: 'err',
          text: textOf(t, 'token.clearFailed') + '：' + friendlyError(t, tokenResult.error),
        })
      }

      const pendingVerify = configured && props.activation !== 'active'

      return h(
        Card,
        {
          title: textOf(t, 'token.title'),
          titleId: 'dsmh-token',
          extra: h(Pill, {
            text: configured ? textOf(t, 'token.configured') : textOf(t, 'token.none'),
            tone: configured ? (pendingVerify ? 'warn' : 'ok') : 'warn',
          }),
        },
        h(
          'div',
          { className: 'dsmh-token-form' },
          h(
            'div',
            { className: 'dsmh-field' + (busy ? ' is-disabled' : '') },
            h(Icon, { name: 'key', size: 13 }),
            h('input', {
              id: 'dsmh-token-input',
              type: reveal ? 'text' : 'password',
              value: draft,
              placeholder: textOf(t, 'token.placeholder'),
              autoComplete: 'off',
              spellCheck: false,
              'aria-label': textOf(t, 'token.title'),
              disabled: busy,
              onChange: (event) => setDraft(String(event?.target?.value ?? '')),
              onKeyDown: (event) => {
                if (event?.key === 'Enter') submit()
              },
            }),
            h(
              'button',
              {
                type: 'button',
                className: 'dsmh-iconbtn',
                title: reveal ? textOf(t, 'token.hide') : textOf(t, 'token.show'),
                'aria-label': reveal ? textOf(t, 'token.hide') : textOf(t, 'token.show'),
                onClick: () => setReveal((value) => !value),
              },
              h(Icon, { name: reveal ? 'eyeOff' : 'eye', size: 13 }),
            ),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'dsmh-btn is-primary is-tall',
              disabled: busy || !draftText,
              onClick: submit,
            },
            h(Icon, { name: 'shield', size: 12 }),
            busy ? textOf(t, 'panel.busy.token') : textOf(t, 'token.save'),
          ),
        ),
        status
          ? h(
              'p',
              { className: 'dsmh-token-status is-' + status.tone, role: status.tone === 'err' ? 'alert' : 'status' },
              h(Icon, { name: status.tone === 'err' ? 'alert' : status.tone === 'ok' ? 'shield' : 'info', size: 12 }),
              h('span', null, status.text),
            )
          : null,
        !status && pendingVerify
          ? h(
              'p',
              { className: 'dsmh-token-status is-warn' },
              h(Icon, { name: 'info', size: 12 }),
              h('span', null, textOf(t, 'token.pendingVerify')),
            )
          : null,
        configured
          ? h(
              'div',
              { className: 'dsmh-token-actions' },
              h(
                'button',
                { type: 'button', className: 'dsmh-link', disabled: busy, onClick: clear },
                confirmClear ? textOf(t, 'token.clearConfirm') : textOf(t, 'token.clear'),
              ),
            )
          : null,
        h('p', { className: 'dsmh-hint' }, textOf(t, 'token.hint')),
        props.data?.token?.ref
          ? h(
              'p',
              { className: 'dsmh-ref' },
              textOf(t, 'token.ref'),
              h('b', null, String(props.data.token.ref)),
            )
          : null,
      )
    }

    /* ------------------------------------------------------------ 骨架屏 */

    function Skeleton(props) {
      const t = props.t
      return h(
        'div',
        { className: 'dsmh-card', 'aria-busy': 'true', 'aria-label': textOf(t, 'panel.loading') },
        h(
          'div',
          { className: 'dsmh-skeleton' },
          h('div', { className: 'dsmh-sk dsmh-sk-line', style: { width: '20%' } }),
          h('div', { className: 'dsmh-sk dsmh-sk-amount' }),
          h('div', { className: 'dsmh-sk', style: { height: 6, width: '100%' } }),
          h('div', { className: 'dsmh-sk dsmh-sk-line', style: { width: '48%' } }),
        ),
      )
    }

    /* ------------------------------------------------------------ 主面板 */

    function HubPage(props) {
      const t = props.t
      const [state, reload, setState] = useHubState(PAGE_POLL_MS)
      const [busy, setBusy] = useState('')
      const [tab, setTab] = useState(() => {
        try {
          return window?.localStorage?.getItem('dsmh-tab') || 'quota'
        } catch {
          return 'quota'
        }
      })
      const [actionError, setActionError] = useState('')
      const mounted = useRef(true)

      useEffect(() => {
        mounted.current = true
        return () => {
          mounted.current = false
        }
      }, [])

      /**
       * 统一动作入口：把结果返回给调用方（授权码卡要据此显示"已保存但没服务端"这类话术），
       * 同时更新页面数据。授权码卡自己显示结果，所以不再走顶部红条。
       */
      const run = useCallback(
        async (route, body, label) => {
          setBusy(label)
          if (label !== 'token') setActionError('')
          try {
            const data = await api(route, body ?? {})
            if (mounted.current) setState({ status: 'ready', data, error: '' })
            return { ok: true, data }
          } catch (error) {
            // 旧 Host 会把新接口回成 `unknown route`：直接附上"重启 DSH"的提示
            const raw = String(error?.message ?? error)
            const message = /unknown route/i.test(raw) ? raw + '（本机 Host 是旧版本，重启 DSH 后生效）' : raw
            if (mounted.current && label !== 'token') setActionError(message)
            return { ok: false, error: message }
          } finally {
            if (mounted.current) setBusy('')
          }
        },
        [setState],
      )

      const data = state.data
      // 激活阶段由 Host 给出；字段缺失时按现有字段回退（老 Host 也能跑）
      const activation =
        data?.activation ??
        (data == null
          ? 'unconfigured'
          : data.server?.configured === false
            ? 'unconfigured'
            : data.server?.reachable
              ? 'active'
              : data.server?.stale
                ? 'stale'
                : 'pending')
      const unconfigured = activation === 'unconfigured'
      const unlicensed = activation === 'unlicensed'
      const pending = activation === 'pending'
      const stale = activation === 'stale'
      const online = activation === 'active'
      // 拉取失败时进一步分诊：Host 只给类型码（failure），旧 Host 才给原始串，用它兜底分类
      const locked = unconfigured || unlicensed
      const TAB_ITEMS = [
        { key: 'quota', label: 'nav.quota' },
        { key: 'usage', label: 'nav.usage', count: data?.usage?.total },
        { key: 'recharge', label: 'nav.recharge' },
        { key: 'account', label: 'nav.account' },
        { key: 'notice', label: 'nav.notice', count: data?.notices?.length },
      ]
      // 夹具/旧版可能把 tab 种成空值：回退到「额度」，避免整块不渲染
      const activeTab = TAB_ITEMS.some((item) => item.key === tab) ? tab : 'quota'
      const failureKind = pending
        ? String(data?.server?.failure || classifyFailure(data?.server?.lastError) || '')
        : ''
      // Host 版本与界面不一致 = 正在跑的是旧 Host（link 安装不会随页面刷新重载）
      const hostVersion = typeof data?.version === 'string' ? data.version : ''
      const versionMismatch = Boolean(hostVersion) && hostVersion !== CLIENT_VERSION
      const cachedAt = data?.server?.cachedAt || data?.server?.lastSyncAt
      const appliedError = data?.applied?.error
      const activeModel = data?.activeModel
      const activeModelText =
        activeModel && activeModel.provider
          ? String(activeModel.provider) + (activeModel.model ? '/' + String(activeModel.model) : '')
          : ''

      /**
       * 顶部只留一条提示，按阶段给不同语气：
       *   待激活 → 中性蓝（不是故障）；连不上 → 琥珀；真错误 → 红。
       */
      let banner = null
      if (actionError) {
        // 客户只看到一句人话；原始错误（HTTP 码 / 接口路径）只写控制台
        banner = { kind: 'error', text: friendlyError(t, actionError), retry: true }
      } else if (versionMismatch) {
        // 版本不一致是开发者问题：只在控制台提示，界面不出现"重启 DSH"这类字眼
        try {
          console.warn('[dsh-model-hub] Host v' + hostVersion + ' 与界面 v' + CLIENT_VERSION + ' 不一致')
        } catch {
          /* ignore */
        }
      } else if (unconfigured) {
        banner = { kind: 'info', text: textOf(t, 'banner.unconfigured') }
      } else if (unlicensed) {
        // 未启用试用：插件不会发匿名请求，所以只提示填码
        banner = { kind: 'info', text: textOf(t, 'banner.unlicensed') }
      } else if (pending) {
        // 服务端"拒绝"和"连不上"要分开说：401 是卡密问题，503 是服务端没备好
        if (failureKind === 'unauthorized') {
          banner = { kind: 'error', text: textOf(t, 'banner.unauthorized') }
        } else if (failureKind === 'deviceLimit') {
          banner = { kind: 'error', text: textOf(t, 'banner.deviceLimit') }
        } else if (failureKind === 'notReady') {
          banner = { kind: 'warn', text: textOf(t, 'banner.notReady'), retry: true }
        } else {
          banner = { kind: 'warn', text: textOf(t, 'banner.pending'), retry: true }
        }
      } else if (stale) {
        banner = { kind: 'warn', text: fill(textOf(t, 'panel.stale'), { time: formatTime(cachedAt) }) }
      } else if (state.error) {
        banner = { kind: 'error', text: friendlyError(t, state.error), retry: true }
      }

      /** 切模块：记住上次停留的模块；切到「使用记录」时立刻拉一次最新明细 */
      const switchTab = (key) => {
        setTab(key)
        try {
          window?.localStorage?.setItem('dsmh-tab', key)
        } catch {
          /* 隐私模式下 localStorage 不可用，忽略 */
        }
        if (key === 'usage' && data?.usage?.source === 'server') {
          void run('usage-page', { page: 1 }, 'usage-page')
        }
      }

      const focusToken = () => {
        try {
          if (typeof document === 'undefined') return
          const input = document.getElementById('dsmh-token-input')
          if (!input) return
          if (input.scrollIntoView) input.scrollIntoView({ block: 'center', behavior: 'smooth' })
          if (input.focus) input.focus()
        } catch {
          /* 拿不到焦点不影响功能 */
        }
      }

      return h(
        'div',
        { className: 'dsmh-page' },
        h(Styles),
        h(
          'div',
          { className: 'dsmh-shell' },
          h(
            'header',
            { className: 'dsmh-head' },
            h(
              'div',
              { className: 'dsmh-head-main' },
              h('h1', { className: 'dsmh-title' }, textOf(t, 'panel.title')),
              h('p', { className: 'dsmh-subtitle' }, textOf(t, 'panel.subtitle')),
            ),
            h(
              'div',
              { className: 'dsmh-actions' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsmh-btn',
                  disabled: Boolean(busy) || unconfigured || unlicensed,
                  title: unconfigured ? textOf(t, 'banner.unconfigured') : unlicensed ? textOf(t, 'banner.unlicensed') : undefined,
                  onClick: () => run('refresh', {}, 'refresh'),
                },
                h(Icon, { name: 'refresh', size: 12 }),
                busy === 'refresh' ? textOf(t, 'panel.busy.refresh') : textOf(t, 'panel.refresh'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'dsmh-btn is-primary',
                  disabled: Boolean(busy) || unconfigured || unlicensed || pending,
                  title: unconfigured ? textOf(t, 'banner.unconfigured') : unlicensed ? textOf(t, 'banner.unlicensed') : undefined,
                  onClick: () => run('apply', {}, 'apply'),
                },
                busy === 'apply' ? textOf(t, 'panel.busy.apply') : textOf(t, 'panel.reapply'),
              ),
            ),
          ),

          busy ? h('div', { className: 'dsmh-busybar' }, h('i')) : null,

          state.status === 'loading' ? h(Skeleton, { t }) : null,

          banner
            ? h(
                'div',
                {
                  className:
                    banner.kind === 'error' ? 'dsmh-alert' : banner.kind === 'info' ? 'dsmh-info' : 'dsmh-warnbar',
                  role: banner.kind === 'error' ? 'alert' : undefined,
                },
                h(Icon, { name: banner.kind === 'error' ? 'alert' : banner.kind === 'info' ? 'shield' : 'cloudOff', size: 14 }),
                h('div', { className: 'dsmh-alert-main' }, banner.text),
                banner.retry
                  ? h(
                      'button',
                      { type: 'button', className: 'dsmh-btn', onClick: reload, disabled: Boolean(busy) },
                      textOf(t, 'panel.retry'),
                    )
                  : null,
              )
            : null,

          h(
            'div',
            { className: 'dsmh-tabs' },
            h(
              'nav',
              { className: 'dsmh-nav', role: 'tablist' },
              ...TAB_ITEMS.map((item) =>
                h(
                  'button',
                  {
                    type: 'button',
                    key: item.key,
                    'aria-selected': activeTab === item.key ? 'true' : 'false',
                    className: 'dsmh-nav-item' + (activeTab === item.key ? ' is-active' : ''),
                    disabled: locked && item.key !== 'quota' && item.key !== 'account',
                    onClick: () => switchTab(item.key),
                  },
                  textOf(t, item.label),
                  typeof item.count === 'number' && item.count > 0
                    ? h('span', { className: 'dsmh-nav-count' }, String(item.count))
                    : null,
                ),
              ),
            ),
            h(
              'div',
              { className: 'dsmh-panes' },
          h(
            'div',
            { className: 'dsmh-offscreen', 'aria-hidden': 'true' },
            h(AccountCard, { t, account: data?.account }),
            h(TokenCard, {
              t,
              data,
              activation,
              busy: busy === 'token',
              onSave: (token) => run('token', { token }, 'token'),
              onClear: () => run('token', { token: '' }, 'token'),
            }),
            h(NoticeCard, { t, notices: data?.notices }),
            h(UsageCard, {
              t,
              usage: data?.usage,
              unit: data?.quota?.unit,
              onUsagePage: () => {},
            }),
            h(RechargeCard, {
              t,
              data,
              unit: data?.quota?.unit,
              onRecharge: (rechargeCode) => run('recharge', { rechargeCode }, 'recharge'),
            }),
          ),          activeTab === 'quota' && h(QuotaCard, {
            t,
            quota: data?.quota,
            usage: data?.usage,
            busy: Boolean(busy),
            busyQuota: busy === 'quota',
            onRefreshQuota: () => run('quota', {}, 'quota'),
            activation,
            failure: failureKind,
            onRetry: reload,
            onFocusToken: focusToken,
            providerName: data?.provider?.displayName ? String(data.provider.displayName) : '',
          }),

          // 使用记录与公告各一张卡，刻意不合并
          activeTab === 'usage' && h(UsageCard, {
            t,
            usage: data?.usage,
            unit: data?.quota?.unit,
            onUsagePage: (page) => run('usage-page', { page }, 'usage-page'),
          }),
          activeTab === 'notice' && h(NoticeCard, { t, notices: data?.notices }),

          activeTab === 'account' && h(
            'div',
            { className: 'dsmh-split' },
            h(AccountCard, { t, account: data?.account }),
            h(TokenCard, {
              t,
              data,
              activation,
              busy: busy === 'token',
              onSave: (token) => run('token', { token }, 'token'),
              onClear: () => run('token', { token: '' }, 'token'),
            }),
          ),

          // 充值单独一张卡（授权码在本机，页面不接触它）
          activeTab === 'recharge' && h(RechargeCard, {
            t,
            data,
            unit: data?.quota?.unit,
            onRecharge: (rechargeCode) => run('recharge', { rechargeCode }, 'recharge'),
          }),

          )),

          appliedError && !banner
            ? h(
                'div',
                { className: 'dsmh-notice' },
                h(Icon, { name: 'alert', size: 14 }),
                h('div', { className: 'dsmh-alert-main' }, textOf(t, 'err.apply')),
              )
            : null,

          h(
            'footer',
            { className: 'dsmh-status' },
            h(Pill, {
              text: online
                ? textOf(t, 'channel.online')
                : stale
                  ? textOf(t, 'channel.offline')
                  : textOf(t, 'channel.inactive'),
              tone: online ? 'ok' : unconfigured ? '' : 'warn',
            }),
            stale ? h(Pill, { text: textOf(t, 'channel.stale'), tone: 'warn' }) : null,
            data?.previousDefault ? h('span', { className: 'dsmh-sep', 'aria-hidden': true }) : null,

            data?.previousDefault
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'dsmh-link',
                    disabled: Boolean(busy),
                    title:
                      textOf(t, 'footer.restore') +
                      ' ' +
                      String(data.previousDefault.provider) +
                      '/' +
                      String(data.previousDefault.model),
                    onClick: () => run('select', data.previousDefault, 'select'),
                  },
                  h(Icon, { name: 'undo', size: 11 }),
                  textOf(t, 'footer.restore') +
                    ' ' +
                    String(data.previousDefault.provider) +
                    '/' +
                    String(data.previousDefault.model),
                )
              : null,
          ),
        ),
      )
    }

    /* ------------------------------------------------------------ 输入框挂件 */

    function QuotaChip(props) {
      const t = props.t
      const [state] = useHubState(CHIP_POLL_MS)
      const data = state.data
      const quota = readQuota(data?.quota)
      // 真没数据就整块隐藏：宁可不显示，也不要占位或显示 0。
      if (!quota) return null

      const offline = Boolean(data?.server?.stale)
      const toneClass = quota.exhausted ? ' err' : offline || quota.tone !== '' ? ' warn' : ''

      const unitLabel = quotaUnitLabel(quota.unit)
      const headline = quota.exhausted
        ? textOf(t, 'chip.exhausted')
        : textOf(t, 'chip.remaining') +
          ' ' +
          formatQuota(quota.remaining, quota.unit) +
          (unitLabel ? ' ' + unitLabel : '')
      const detail =
        quota.exhausted || quota.percent === undefined || quota.percent < 1
          ? null
          : textOf(t, 'chip.used') + ' ' + (formatPercentText(quota.ratio) ?? quota.percent) + '%'

      const tooltip =
        (quota.limit !== undefined
          ? formatQuotaExact(quota.remaining, quota.unit) + ' / ' + formatQuotaExact(quota.limit, quota.unit)
          : formatQuotaExact(quota.remaining, quota.unit)) +
        (quota.percent !== undefined ? ' · ' + textOf(t, 'chip.used') + ' ' + (formatPercentText(quota.ratio) ?? quota.percent) + '%' : '') +
        (quota.resetAt ? ' · ' + textOf(t, 'quota.reset') + ' ' + formatDate(quota.resetAt) : '') +
        (offline ? ' · ' + textOf(t, 'chip.offline') : '') +
        ' — ' + textOf(t, 'chip.title')

      return h(
        'div',
        {
          className: 'dsmh-chip' + toneClass,
          role: 'button',
          tabIndex: 0,
          title: tooltip,
          'aria-label': tooltip,
          onClick: () => props.openPanel && props.openPanel(),
          onKeyDown: (event) => {
            if (event?.key === 'Enter' || event?.key === ' ') {
              if (event.preventDefault) event.preventDefault()
              if (props.openPanel) props.openPanel()
            }
          },
        },
        h(Styles),
        h('span', { className: 'dsmh-chip-dot' }),
        h('span', { className: 'dsmh-chip-label' }, headline),
        quota.percent !== undefined && !quota.exhausted
          ? h(
              'span',
              { className: 'dsmh-chip-meter', 'aria-hidden': true },
              h('i', { style: { width: Math.max(3, quota.percent) + '%' } }),
            )
          : null,
        detail ? h('span', { className: 'dsmh-chip-sep' }, '·') : null,
        detail ? h('span', { className: 'dsmh-chip-value' }, detail) : null,
        offline ? h('span', { className: 'dsmh-chip-sep' }, '·') : null,
        offline ? h('span', { className: 'dsmh-chip-offline' }, textOf(t, 'chip.offline')) : null,
      )
    }

    /* ------------------------------------------------------------ 首装触发器 */

    /**
     * Host 在被 HMR 事务包裹时写不了配置，会挂起自动配置；
     * 页面这边是同源普通请求（不在事务里），所以由它来触发一次真正的写入。
     * 启动后一分钟内每 3 秒看一次，直到 Host 说「不用再写了」为止。渲染 null，用户看不到它。
     */
    function Bootstrapper() {
      const started = useRef(false)
      useEffect(() => {
        if (started.current) return undefined
        started.current = true
        let cancelled = false
        let timer
        const maxRounds = 20
        const attempt = async (round) => {
          if (cancelled || round >= maxRounds) return
          let settle = false
          try {
            const state = await api('state')
            if (cancelled) return
            if (state?.pendingApply) {
              await api('apply', {})
              settle = true
            } else if (state?.applied) {
              settle = true
            }
          } catch {
            settle = false
          }
          if (cancelled || settle) return
          timer = setTimeout(() => {
            void attempt(round + 1)
          }, 3000)
        }
        void attempt(0)
        return () => {
          cancelled = true
          if (timer) clearTimeout(timer)
        }
      }, [])
      return null
    }

    /* ------------------------------------------------------------ 侧边栏图标 */

    function SidebarIcon(props) {
      const size = typeof props.size === 'number' && props.size > 0 ? props.size : 20
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          style: { display: 'block', opacity: props.active ? 1 : 0.8 },
        },
        h('path', { d: 'M4 17.2a8 8 0 1 1 16 0' }),
        h('path', { d: 'M12 17.2l3.9-4.8' }),
        h('circle', { cx: 12, cy: 17.2, r: 1.7, fill: 'currentColor', stroke: 'none' }),
      )
    }

    /* ------------------------------------------------------------ 注册 */

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => {
          const disposers = []
          for (const [id, dict] of [
            ['zh', ZH],
            ['zh-CN', ZH],
            ['en', EN],
            ['en-US', EN],
          ]) {
            try {
              disposers.push(ctx.locale.register(NS, id, dict))
            } catch (error) {
              console.error('dsh-model-hub: locale register failed', id, error)
            }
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
        }, 'model-hub: locale')

        const t = ctx.locale.bind(NS)

        const openPanel = () => {
          try {
            const layout = ctx.get('layout')
            layout?.selectPanel?.(PANEL_ID)
          } catch (error) {
            console.error('dsh-model-hub: open panel failed', error)
          }
        }

        ctx.effect(
          () =>
            ctx.slots.inject('sidebar.panellist', () =>
              ctx.slots.register(
                {
                  name: 'sidebar.panellist',
                  id: PANEL_ID,
                  order: 25,
                  label: textOf(t, 'panel.title'),
                },
                SidebarIcon,
              ),
            ),
          'model-hub: sidebar entry',
        )

        ctx.effect(
          () =>
            ctx.slots.inject('main', () =>
              ctx.slots.register(
                {
                  name: 'main',
                  key: PANEL_ID,
                  inject: () => ({ t }),
                },
                HubPage,
              ),
            ),
          'model-hub: quota panel',
        )

        ctx.effect(
          () =>
            ctx.slots.inject('conversation.composer.dock', () =>
              ctx.slots.register(
                {
                  name: 'conversation.composer.dock',
                  id: 'model-hub-chip',
                  order: 30,
                  inject: () => ({ t, openPanel }),
                },
                QuotaChip,
              ),
            ),
          'model-hub: composer chip',
        )

        ctx.effect(
          () =>
            ctx.slots.inject('shell.overlay', () =>
              ctx.slots.register(
                {
                  name: 'shell.overlay',
                  id: 'model-hub-bootstrap',
                  order: 90,
                },
                Bootstrapper,
              ),
            ),
          'model-hub: first-run apply trigger',
        )
      },
    }
  },
})
