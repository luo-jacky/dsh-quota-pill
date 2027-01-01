/**
 * dsh-quota-pill — Client 模块。
 *
 * 在聊天输入栏下方（`conversation.composer.dock`，宿主 activity/usage pill
 * 同一排）追加一颗额度 pill：显示当前链路的额度摘要，点击在 pill 正上方
 * 弹出明细面板（视觉规格对齐宿主 Token 用量弹窗 stat-dialog）。
 * 数据来自同源 `/api/quota-pill/summary`（Host 侧 index.js）；Trae / WorkBuddy / Grok
 * 三个插件额度源由客户端同源读取各插件自己的 `/plugins/...` 路由（见 EXTRA_ROUTES）。
 *
 * ## 定位方式（重要，勿改回 portal）
 *
 * 面板是 pill 容器的内联子元素，`position:absolute; bottom:calc(100%+8px)`
 * 显示在 pill 正上方——v1 就用这个方案且显示正常。createPortal+测量定位
 * 在本宿主环境两次翻车（primitives 不可用→永久隐藏），不再使用。
 *
 * ## 展示规则
 *
 * - 只显示与当前会话模型计费链路相关的源（DeepSeek 模型只看 DeepSeek，
 *   GLM/ZCode 模型只看 GLM 体系，Trae/WorkBuddy/Grok/Gemini 各看各的路由名）；
 *   模型路由未知时退回显示全部源；
 * - 切换模型（路由变化）立即绕 Host 缓存刷新；
 * - 面板结构：标题行（标题+右侧总值）→ 分隔线 → dl 网格明细（dt 左 dd 右，
 *   窗口行附内联占用条）→ 底部更新时间+刷新；
 * - 源拉取失败 → 该源显示 ⚠ 行，不整颗消失（可感知故障）。
 *
 * ## 约束（与 dsh-zcode-startplan client.js 同款）
 *
 * - React 取自浏览器模块表（`require('react')`），不自带；
 * - 样式用宿主主题 token（--dsw-alias-* / --dsw-specific-menu），
 *   组件局部 <style>，卸载即移除；
 * - slot 注册经 `ctx.slots.inject(ownerKey, cb)`，生命周期宿主管。
 */
window.__ModuleLoader__.load({
  id: 'dsh-quota-pill',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    const SLOT = 'conversation.composer.dock'
    const API = '/api/quota-pill/summary'
    const POLL_MS = 60_000
    /** 插件侧额度路由（同源、走当前 GUI 会话认证）；由 Host summary 的 pluginSources 控制开关。 */
    const EXTRA_ROUTES = {
      trae: (region) => `/plugins/dsh-connect-trae/account-credits?region=${encodeURIComponent(region || 'cn')}`,
      workbuddy: (region) => `/plugins/dsh-connect-workbuddy/account-credits?region=${encodeURIComponent(region || 'cn')}`,
      grok: () => '/plugins/dsh-grok-kit/quota',
      agyLink: () => '/plugins/agy-link/status',
      geminiApp: () => '/plugins/agy-link/gemini-app/status',
      geminiWebStatus: () => '/api/gemini-web/status',
      geminiWebUsage: (force) => `/api/gemini-web/usage${force ? '?force=1' : ''}`,
    }
    /** 插件额度源客户端缓存时长：插件额度上游多按账号逐个回源，轮询不必每次都打。 */
    const EXTRAS_TTL_MS = 120_000

    const CSS = `
      .qpi-host{display:inline-flex;align-items:center;min-width:0}
      .qpi-anchor{position:relative;display:inline-flex;align-items:center;min-width:0}
      .qpi-pill{display:inline-flex;align-items:center;gap:6px;font:inherit;font-size:11.5px;line-height:16px;color:var(--dsw-alias-label-secondary);background:transparent;border:0;padding:2px 6px;border-radius:var(--dsw-radius-sm,6px);cursor:default;max-width:340px;min-width:0}
      .qpi-pill[data-clickable=true]{cursor:pointer}
      .qpi-pill:hover{background:var(--dsw-alias-interactive-bg-hover)}
      .qpi-pill:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
      .qpi-label{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .qpi-warn{color:var(--dsw-alias-label-danger)}
      .qpi-dot{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-label-tertiary);flex:none}
      .qpi-dot[data-ok=true]{background:var(--dsw-alias-state-success-primary)}
      .qpi-dot[data-refreshing=true]{background:var(--dsw-alias-state-business-primary);opacity:.6}
      /* ---- 面板：视觉对齐宿主 stat-dialog，内联 absolute 定位 ---- */
      /* 右对齐 pill 右缘向左展开：pill 在输入栏靠右，左对齐会向右溢出屏幕被裁。 */
      .qpi-panel{position:absolute;bottom:calc(100% + 8px);right:0;z-index:1100;box-sizing:border-box;width:360px;max-width:calc(100vw - 24px);border-radius:var(--dsw-radius-lg);background:var(--dsw-specific-menu);backdrop-filter:var(--dsw-menu-backdrop-filter);box-shadow:var(--dsw-elevation-prominent);color:var(--dsw-alias-label-secondary);cursor:default;border:0;padding:16px;font-size:12px;line-height:18px}
      .qpi-panel-title{color:var(--dsw-alias-label-primary);justify-content:space-between;gap:16px;margin-bottom:8px;font-weight:500;display:flex;align-items:center}
      .qpi-panel-title-label{align-items:center;gap:6px;min-width:0;display:inline-flex;white-space:nowrap}
      .qpi-panel-title-value{font-variant-numeric:tabular-nums;white-space:nowrap}
      .qpi-panel-rule{border-top:.5px solid var(--dsw-alias-border-l2);margin-bottom:10px}
      .qpi-details{color:var(--dsw-alias-label-tertiary);grid-template-columns:minmax(76px,auto) minmax(0,1fr);gap:6px 16px;margin:0;display:grid}
      .qpi-details dt,.qpi-details dd{min-width:0;margin:0}
      .qpi-details dd{color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;text-align:right}
      .qpi-details dd.qpi-barcell{display:flex;align-items:center;gap:8px;justify-content:flex-end}
      .qpi-seg{display:inline-block;height:6px;border-radius:3px;background:var(--dsw-alias-border-l2);overflow:hidden;width:88px;flex:none}
      .qpi-seg>span{display:block;height:100%;border-radius:3px}
      .qpi-panel-foot{margin-top:10px;font-size:11px;color:var(--dsw-alias-label-tertiary);display:flex;align-items:center;gap:8px}
      .qpi-pop-meta{white-space:nowrap}
      .qpi-refresh{font:inherit;font-size:11px;cursor:pointer;border:1px solid var(--dsw-alias-border-l3);border-radius:6px;color:var(--dsw-alias-label-secondary);background:transparent;padding:1px 8px;margin-left:auto;flex:none}
      .qpi-refresh:hover:enabled{background:var(--dsw-alias-interactive-bg-hover)}
      .qpi-refresh:disabled{opacity:.55;cursor:default}
      .qpi-source-head{grid-column:1 / -1;font-weight:600;color:var(--dsw-alias-label-primary);margin-top:4px;white-space:nowrap}
    `

    /** 窗口占用超过该百分比时数值用告警色。 */
    const WARN_AT = 80

    /** Gemini App（Task Mode）通道的模型组目录（对齐 dsh-agy-link 内置目录，上下文均为 1M）。 */
    const GEMINI_APP_MODEL_GROUPS = [
      { id: 'gemini-helium', name: 'Gemini Helium (Task)', category: '日常帮助' },
      { id: 'gemini-4-neon', name: 'Gemini 4 Neon (Task)', category: '更深入的分析' },
      { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon (Task)', category: '代码和复杂工作' },
      { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen (Task)', category: '日常帮助（旧版）' },
    ]

    function currencySymbol(currency) {
      if (currency === 'CNY') return '¥'
      if (currency === 'USD') return '$'
      return currency ? `${currency} ` : ''
    }

    /** 秒级/毫秒时间戳 → 本地短时间。 */
    function formatTime(ms) {
      if (!Number.isFinite(ms) || ms <= 0) return ''
      try {
        return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      } catch {
        return ''
      }
    }

    function formatReset(ms) {
      if (!Number.isFinite(ms) || ms <= 0) return ''
      const delta = ms - Date.now()
      if (delta <= 0) return '待刷新'
      const minutes = Math.round(delta / 60_000)
      if (minutes < 60) return `${Math.max(1, minutes)}分后重置`
      const hours = Math.floor(minutes / 60)
      if (hours < 36) return `${hours}时${minutes % 60}分后重置`
      return `${Math.round(hours / 24)}天后重置`
    }

    /** 通用积分/额度数值格式化：保留至多两位小数并去掉多余的 0。 */
    function formatCredits(value) {
      if (!Number.isFinite(value)) return ''
      const rounded = Math.round(value * 100) / 100
      return String(rounded)
    }

    async function fetchSameOriginJson(path) {
      try {
        const response = await fetch(path, { credentials: 'same-origin', headers: { accept: 'application/json' } })
        if (!response.ok) return null
        return await response.json()
      } catch {
        return null
      }
    }

    /** Trae account-credits 响应 → 内部源形状；无账号/无积分数据 → null（隐藏该源）。 */
    function normalizeTrae(payload) {
      if (payload === null || typeof payload !== 'object' || !Array.isArray(payload.accounts)) return null
      const accounts = []
      for (const account of payload.accounts) {
        if (account === null || typeof account !== 'object') continue
        accounts.push({
          name: typeof account.accountName === 'string' && account.accountName.length > 0 ? account.accountName : '账号',
          selected: account.selected === true,
          credits: typeof account.generalAvailable === 'number' && Number.isFinite(account.generalAvailable) ? account.generalAvailable : undefined,
        })
      }
      if (accounts.length === 0 || accounts.every((account) => account.credits === undefined)) return null
      return { kind: 'trae', accounts }
    }

    /** WorkBuddy account-credits 响应 → 内部源形状；无账号/无积分数据 → null。 */
    function normalizeWorkbuddy(payload) {
      if (payload === null || typeof payload !== 'object' || !Array.isArray(payload.accounts)) return null
      const accounts = []
      for (const account of payload.accounts) {
        if (account === null || typeof account !== 'object') continue
        accounts.push({
          name: typeof account.accountName === 'string' && account.accountName.length > 0 ? account.accountName : '账号',
          selected: account.selected === true,
          credits: typeof account.credits === 'number' && Number.isFinite(account.credits) ? account.credits : undefined,
          nearestExpiryMs: typeof account.nearestExpiryMs === 'number' && Number.isFinite(account.nearestExpiryMs) ? account.nearestExpiryMs : undefined,
        })
      }
      if (accounts.length === 0 || accounts.every((account) => account.credits === undefined)) return null
      return { kind: 'workbuddy', accounts }
    }

    /** dsh-grok-kit /quota 快照 → 内部源形状；未登录 → null；不可用/错误 → ⚠ 源。 */
    function normalizeGrok(payload) {
      if (payload === null || typeof payload !== 'object') return null
      const state = payload.state
      if (state === 'signed-out') return null
      const resetAt = typeof payload.resetAt === 'string' ? Date.parse(payload.resetAt) : NaN
      const base = {
        kind: 'grok',
        state,
        period: typeof payload.period === 'string' ? payload.period : undefined,
        plan: typeof payload.plan === 'string' && payload.plan.length > 0 ? payload.plan : undefined,
        prepaidBalanceUsd: typeof payload.prepaidBalanceUsd === 'number' && Number.isFinite(payload.prepaidBalanceUsd) ? payload.prepaidBalanceUsd : undefined,
        resetAt: Number.isFinite(resetAt) ? resetAt : undefined,
      }
      if (state === 'available') {
        const used = Number(payload.usedPercent)
        const remaining = Number(payload.remainingPercent)
        if (!Number.isFinite(used) || !Number.isFinite(remaining)) return null
        return { ...base, usedPercent: used, remainingPercent: remaining }
      }
      if (state === 'partial') return base
      // unavailable / error：按上游不可用展示 ⚠（不整颗消失，可感知故障）。
      return { kind: 'grok', error: typeof payload.reason === 'string' && payload.reason.length > 0 ? payload.reason : 'unavailable' }
    }

    /** dsh-agy-link /status 快照 → 内部源形状；无账号/无额度数据 → null（隐藏该源）。 */
    function normalizeAgyLink(payload) {
      if (payload === null || typeof payload !== 'object') return null
      const pool = payload.pool
      if (pool === null || typeof pool !== 'object' || !Array.isArray(pool.accounts)) return null
      const activeId = pool.resolvedActiveAccountIds?.google ?? pool.activeAccountIds?.google ?? pool.lastActiveAccountId
      const accounts = []
      for (const account of pool.accounts) {
        if (account === null || typeof account !== 'object' || account.enabled === false) continue
        const quotas = account.quotas
        if (quotas === null || typeof quotas !== 'object') continue
        const families = {}
        for (const family of ['google', 'anthropic']) {
          const raw = quotas[family]
          if (raw === null || typeof raw !== 'object') continue
          let remaining = typeof raw.remainingFraction === 'number' && Number.isFinite(raw.remainingFraction) ? raw.remainingFraction : undefined
          let resetAt = typeof raw.resetTime === 'string' ? Date.parse(raw.resetTime) : NaN
          const weekly = typeof raw.weeklyFraction === 'number' && Number.isFinite(raw.weeklyFraction) ? raw.weeklyFraction : undefined
          const weeklyResetAt = typeof raw.weeklyResetTime === 'string' ? Date.parse(raw.weeklyResetTime) : NaN
          // 只在没有顶层窗口数据时，才退回到按模型条目取最小值（仅周额度时避免误报出 5 小时额度行）。
          if (remaining === undefined && weekly === undefined && Array.isArray(raw.models)) {
            for (const model of raw.models) {
              if (model === null || typeof model !== 'object') continue
              if (typeof model.remainingFraction !== 'number' || !Number.isFinite(model.remainingFraction)) continue
              if (remaining === undefined || model.remainingFraction < remaining) {
                remaining = model.remainingFraction
                const parsed = typeof model.resetTime === 'string' ? Date.parse(model.resetTime) : NaN
                resetAt = Number.isFinite(parsed) ? parsed : NaN
              } else if (!Number.isFinite(resetAt)) {
                const parsed = typeof model.resetTime === 'string' ? Date.parse(model.resetTime) : NaN
                if (Number.isFinite(parsed)) resetAt = parsed
              }
            }
          }
          if (remaining === undefined && weekly === undefined) continue
          families[family] = {
            ...(remaining !== undefined ? { remainingFraction: remaining } : {}),
            ...(Number.isFinite(resetAt) ? { resetAt } : {}),
            ...(weekly !== undefined ? { weeklyFraction: weekly } : {}),
            ...(Number.isFinite(weeklyResetAt) ? { weeklyResetAt } : {}),
          }
        }
        if (Object.keys(families).length === 0) continue
        const name = (typeof account.email === 'string' && account.email.trim().length > 0 ? account.email.trim() : '') ||
          (typeof account.alias === 'string' && account.alias.trim().length > 0 ? account.alias.trim() : '') ||
          (typeof account.id === 'string' && account.id.length > 0 ? account.id : '账号')
        accounts.push({
          name,
          id: typeof account.id === 'string' ? account.id : undefined,
          selected: account.id === activeId,
          quotas: families,
        })
      }
      if (accounts.length === 0) return null
      return { kind: 'antigravity', accounts }
    }

    /**
     * dsh-agy-link /gemini-app/status 快照 → 内部源形状。
     * 额度在 accountCapabilities[id].usageLimits（currentPercent/weeklyPercent 为已用百分比）；
     * 通道未开启（enabled:false）或无带额度的账号 → null（隐藏该源）。
     */
    function normalizeGeminiApp(payload) {
      if (payload === null || typeof payload !== 'object' || payload.enabled !== true) return null
      const pool = payload.pool
      if (pool === null || typeof pool !== 'object' || !Array.isArray(pool.accounts)) return null
      const caps = payload.accountCapabilities !== null && typeof payload.accountCapabilities === 'object' ? payload.accountCapabilities : {}
      const accounts = []
      for (const account of pool.accounts) {
        if (account === null || typeof account !== 'object' || account.enabled === false) continue
        // 与 dsh-agy-link 客户端同规则：独立 profile 账号只认自己的 capabilities，共享账号可退回根 capabilities。
        const cap = Object.prototype.hasOwnProperty.call(caps, account.id)
          ? (caps[account.id] ?? null)
          : (account.profileDir ? null : (payload.capabilities ?? null))
        const limits = cap !== null && typeof cap === 'object' ? cap.usageLimits : undefined
        if (limits === undefined || limits === null || typeof limits !== 'object') continue
        const currentPct = typeof limits.currentPercent === 'number' && Number.isFinite(limits.currentPercent) ? limits.currentPercent : undefined
        const weeklyPct = typeof limits.weeklyPercent === 'number' && Number.isFinite(limits.weeklyPercent) ? limits.weeklyPercent : undefined
        if (currentPct === undefined && weeklyPct === undefined) continue
        const currentResetAt = Date.parse(typeof limits.currentResetText === 'string' ? limits.currentResetText : '')
        const weeklyResetAt = Date.parse(typeof limits.weeklyResetText === 'string' ? limits.weeklyResetText : '')
        const models = Array.isArray(limits.availableModels) && limits.availableModels.length > 0
          ? limits.availableModels
          : (Array.isArray(cap.availableModels) && cap.availableModels.length > 0
            ? cap.availableModels
            : (Array.isArray(account.availableModels) && account.availableModels.length > 0 ? account.availableModels : undefined))
        accounts.push({
          name: (typeof account.email === 'string' && account.email.trim().length > 0 ? account.email.trim() : '') ||
            (typeof account.alias === 'string' && account.alias.trim().length > 0 ? account.alias.trim() : '') ||
            (typeof account.id === 'string' && account.id.length > 0 ? account.id : '账号'),
          id: typeof account.id === 'string' ? account.id : undefined,
          selected: typeof account.id === 'string' && account.id === pool.activeAccountId,
          driverKind: typeof account.driverKind === 'string' ? account.driverKind : undefined,
          taskMode: cap.taskMode === true,
          quotas: {
            google: {
              ...(currentPct !== undefined ? { remainingFraction: Math.max(0, Math.min(1, (100 - currentPct) / 100)) } : {}),
              ...(Number.isFinite(currentResetAt) ? { resetAt: currentResetAt } : {}),
              ...(typeof limits.currentResetText === 'string' ? { resetText: limits.currentResetText } : {}),
              ...(weeklyPct !== undefined ? { weeklyFraction: Math.max(0, Math.min(1, (100 - weeklyPct) / 100)) } : {}),
              ...(Number.isFinite(weeklyResetAt) ? { weeklyResetAt } : {}),
              ...(typeof limits.weeklyResetText === 'string' ? { weeklyResetText: limits.weeklyResetText } : {}),
            },
          },
          models,
        })
      }
      if (accounts.length === 0) return null
      return { kind: 'geminiApp', accounts }
    }

    /** dsh-gemini-web 渠道与模型组目录（浏览器自动化路径，不依赖 Gemini.exe 桌面端）。 */
    const GEMINI_WEB_MODEL_GROUPS = [
      'AI Studio 1M：Hydrogen · Flash · Flash-Lite · Neon(PRO)',
      'Gemini 官网：Chat · Task(PRO)',
      'Flow：Nano Banana 2.1(0点) · Omni',
    ]

    /**
     * dsh-gemini-web /api/gemini-web/usage（或 /status 内的 cachedUsage）→ geminiApp 源形状。
     * geminiUsedPct / geminiWeeklyPct 为已用百分比；无有效额度数据 → null（隐藏该源）。
     */
    function normalizeGeminiWebUsage(usage, meta) {
      if (usage === null || typeof usage !== 'object' || usage.ok !== true) return null
      const usedPct = typeof usage.geminiUsedPct === 'number' && Number.isFinite(usage.geminiUsedPct) ? usage.geminiUsedPct : undefined
      const weeklyPct = typeof usage.geminiWeeklyPct === 'number' && Number.isFinite(usage.geminiWeeklyPct) ? usage.geminiWeeklyPct : undefined
      const flowCredits = typeof usage.flowCredits === 'number' && Number.isFinite(usage.flowCredits) ? usage.flowCredits : undefined
      if (usedPct === undefined && weeklyPct === undefined && flowCredits === undefined) return null
      const resetText = typeof usage.geminiResetTime === 'string' ? usage.geminiResetTime.trim() : ''
      const resetAt = Date.parse(resetText)
      return {
        kind: 'geminiApp',
        sourceLabel: 'dsh-gemini-web',
        plan: typeof usage.geminiPlan === 'string' && usage.geminiPlan.trim().length > 0 ? usage.geminiPlan.trim() : undefined,
        channel: typeof meta?.activeChannel === 'string' ? meta.activeChannel : undefined,
        flowCredits,
        flowResetText: typeof usage.flowResetTime === 'string' ? usage.flowResetTime.trim() : '',
        flowResetPeriod: typeof usage.flowResetPeriod === 'string' ? usage.flowResetPeriod.trim() : '',
        accounts: [{
          name: 'Gemini Web',
          selected: true,
          quotas: {
            google: {
              ...(usedPct !== undefined ? { remainingFraction: Math.max(0, Math.min(1, (100 - usedPct) / 100)) } : {}),
              ...(Number.isFinite(resetAt) ? { resetAt } : {}),
              ...(resetText.length > 0 ? { resetText } : {}),
              ...(weeklyPct !== undefined ? { weeklyFraction: Math.max(0, Math.min(1, (100 - weeklyPct) / 100)) } : {}),
            },
          },
        }],
      }
    }

    /** 点「刷新」时顺手让 dsh-agy-link 回源刷新一次配额（失败不阻塞读取当前快照）。 */
    async function requestAgyLinkQuotaRefresh() {
      try {
        await fetch('/plugins/agy-link/pool/refresh-quota', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', accept: 'application/json' },
          body: '{}',
        })
      } catch {
        // 忽略：仍读取当前快照。
      }
    }

    function traeLine(source) {
      const accounts = Array.isArray(source.accounts) ? source.accounts : []
      const chosen = accounts.find((account) => account.selected && Number.isFinite(account.credits)) ?? accounts.find((account) => Number.isFinite(account.credits))
      return chosen === undefined ? null : `Trae ${formatCredits(chosen.credits)}`
    }

    function workbuddyLine(source) {
      const accounts = Array.isArray(source.accounts) ? source.accounts : []
      const chosen = accounts.find((account) => account.selected && Number.isFinite(account.credits)) ?? accounts.find((account) => Number.isFinite(account.credits))
      return chosen === undefined ? null : `WorkBuddy ${formatCredits(chosen.credits)}`
    }

    function grokLine(source) {
      if (source.state === 'available' && Number.isFinite(source.remainingPercent)) {
        return `Grok 余${Math.round(source.remainingPercent)}%`
      }
      if (Number.isFinite(source.prepaidBalanceUsd)) return `Grok $${source.prepaidBalanceUsd.toFixed(2)}`
      return null
    }

    function geminiLine(source) {
      const buckets = Array.isArray(source.buckets) ? source.buckets : []
      const fractions = buckets.map((bucket) => bucket.remainingFraction).filter((value) => Number.isFinite(value))
      if (fractions.length === 0) return null
      return `Gemini 余${Math.round(Math.min(...fractions) * 100)}%`
    }

    function agyLine(source) {
      const accounts = Array.isArray(source.accounts) ? source.accounts : []
      const chosen = accounts.find((account) => account.selected) ?? accounts[0]
      if (chosen === undefined) return null
      const values = []
      for (const quota of Object.values(chosen.quotas ?? {})) {
        if (Number.isFinite(quota.remainingFraction)) values.push(quota.remainingFraction)
        if (Number.isFinite(quota.weeklyFraction)) values.push(quota.weeklyFraction)
      }
      if (values.length === 0) return null
      return `Gemini 余${Math.round(Math.min(...values) * 100)}%`
    }

    function geminiAppLine(source) {
      const accounts = Array.isArray(source.accounts) ? source.accounts : []
      const chosen = accounts.find((account) => account.selected) ?? accounts[0]
      if (chosen === undefined) return null
      const values = []
      for (const quota of Object.values(chosen.quotas ?? {})) {
        if (Number.isFinite(quota.remainingFraction)) values.push(quota.remainingFraction)
        if (Number.isFinite(quota.weeklyFraction)) values.push(quota.weeklyFraction)
      }
      if (values.length === 0) return null
      return `Gemini App 余${Math.round(Math.min(...values) * 100)}%`
    }

    const SOURCE_TITLES = {
      'zcode-free': 'ZCode 免费 plan',
      'bigmodel-coding-plan': 'GLM Coding Plan',
      'deepseek-account': 'DeepSeek 账号',
      deepseek: 'DeepSeek 开放平台',
      trae: 'Trae 额度',
      workbuddy: 'WorkBuddy 积分',
      grok: 'Grok 额度',
      gemini: 'Gemini 额度',
      antigravity: 'Gemini 额度（Antigravity）',
      geminiApp: 'Gemini App 额度',
    }

    /** 判断某个源是否属于「当前会话模型」的计费链路。 */
    function relevanceFor(source, routeName) {
      if (typeof routeName !== 'string' || routeName.length === 0) return true
      const lowered = routeName.toLowerCase()
      const isDeepseekRoute = lowered.includes('deepseek')
      const isGlmRoute = lowered.includes('zcode') || lowered.includes('bigmodel') || lowered.includes('glm')
      const isTraeRoute = lowered.includes('trae')
      const isWorkbuddyRoute = lowered.includes('workbuddy')
      const isGrokRoute = lowered.includes('grok') || lowered.includes('xai')
      const isGeminiRoute = lowered.includes('gemini') || lowered.includes('google') || lowered.includes('antigravity') || lowered.includes('agy')
      if (source.kind === 'trae') return isTraeRoute
      if (source.kind === 'workbuddy') return isWorkbuddyRoute
      if (source.kind === 'grok') return isGrokRoute
      if (source.kind === 'gemini' || source.kind === 'antigravity') return isGeminiRoute
      if (source.kind === 'deepseek-account' || source.kind === 'deepseek') return isDeepseekRoute
      if (source.kind === 'zcode-free' || source.kind === 'bigmodel-coding-plan') return isGlmRoute
      return true
    }

    /** 摘要行文案（pill 本体）。 */
    function zcodeLine(source) {
      if (source.enterprise === true) return '企业版'
      if (source.remaining === undefined) return null
      const remain = Number.isFinite(source.remaining) ? source.remaining : '?'
      const total = Number.isFinite(source.total) && source.total > 0 ? source.total : null
      return total !== null ? `${remain}/${total}` : `${remain}`
    }

    function bigmodelLine(source) {
      const parts = []
      for (const win of Array.isArray(source.windows) ? source.windows : []) {
        const label = win.unit === 5 ? '5h' : win.unit === 3 ? '周' : win.unit === 6 ? '月' : win.unit
        const used = typeof win.percentage === 'number' ? `${win.percentage}%` : null
        if (label !== undefined && used !== null) parts.push(`${label}${used}`)
      }
      return parts.length > 0 ? parts.join(' · ') : null
    }

    function accountLine(source) {
      const wallets = Array.isArray(source.wallets) ? source.wallets : []
      let sum = 0
      let currency
      for (const wallet of wallets) {
        const amount = Number(wallet.balance)
        if (!Number.isFinite(amount)) return null
        sum += amount
        currency = currency ?? wallet.currency
      }
      if (wallets.length === 0) return null
      return `${currencySymbol(currency)}${sum.toFixed(2)}`
    }

    function deepseekLine(source) {
      const currencies = Array.isArray(source.currencies) ? source.currencies : []
      const first = currencies[0]
      if (first === undefined || !Number.isFinite(first.total)) return null
      return `${currencySymbol(first.currency)}${first.total.toFixed(2)}`
    }

    /**
     * 面板明细行集合：返回 { headValue, rows: [{dt, dd, bar?, warn?}] }。
     * headValue 是标题行右侧的总值；rows 是 dl 网格行。无内容返回 null。
     */
    function sourceRows(source) {
      if (source.error !== undefined) {
        return {
          headValue: null,
          rows: [{ dt: SOURCE_TITLES[source.kind] ?? source.kind, dd: `⚠ ${source.error}`, warn: true }],
        }
      }
      if (source.kind === 'deepseek-account') {
        const wallets = Array.isArray(source.wallets) ? source.wallets : []
        const merged = new Map()
        for (const wallet of wallets) {
          const amount = Number(wallet.balance)
          if (!Number.isFinite(amount)) continue
          merged.set(wallet.currency, (merged.get(wallet.currency) ?? 0) + amount)
        }
        if (merged.size === 0) return null
        const entries = [...merged]
        const total = entries.reduce((acc, [, amount]) => acc + amount, 0)
        const currency = entries[0][0]
        const rows = entries.map(([cur, amount]) => ({
          dt: cur === currency ? '充值余额' : `余额（${cur}）`,
          dd: `${currencySymbol(cur)}${amount.toFixed(2)}`,
        }))
        return { headValue: `${currencySymbol(currency)}${total.toFixed(2)}`, rows }
      }
      if (source.kind === 'deepseek') {
        const currencies = Array.isArray(source.currencies) ? source.currencies : []
        const usable = currencies.filter((cur) => Number.isFinite(cur.total))
        if (usable.length === 0) return null
        const first = usable[0]
        const rows = usable.map((cur) => {
          const parts = [`${currencySymbol(cur.currency)}${cur.total.toFixed(2)}`]
          if (Number.isFinite(cur.granted)) parts.push(`赠送 ${currencySymbol(cur.currency)}${cur.granted.toFixed(2)}`)
          if (Number.isFinite(cur.toppedUp)) parts.push(`充值 ${currencySymbol(cur.currency)}${cur.toppedUp.toFixed(2)}`)
          return { dt: '总额', dd: parts.join(' ＋ ') }
        })
        return { headValue: `${currencySymbol(first.currency)}${first.total.toFixed(2)}`, rows }
      }
      if (source.kind === 'bigmodel-coding-plan') {
        const windows = Array.isArray(source.windows) ? source.windows : []
        const rows = []
        let headValue = null
        for (const win of windows) {
          if (win.unit === undefined && win.type === undefined) continue
          const label = win.unit === 5 ? '5 小时窗口' : win.unit === 3 ? '每周窗口' : win.unit === 6 ? '每月窗口' : `窗口 ${win.unit ?? ''}`
          const pct = typeof win.percentage === 'number' ? win.percentage : undefined
          const detail = []
          if (Number.isFinite(win.remaining) && Number.isFinite(win.total) && win.total > 0) {
            detail.push(`余 ${win.remaining}/${win.total}`)
          } else if (Number.isFinite(win.used) && Number.isFinite(win.total) && win.total > 0) {
            detail.push(`已用 ${win.used}/${win.total}`)
          }
          if (Number.isFinite(win.nextResetTime) && win.nextResetTime > 0) {
            detail.push(formatReset(win.nextResetTime))
          }
          if (headValue === null) headValue = pct !== undefined ? `${pct}%` : null
          rows.push({
            dt: label,
            dd: detail.length > 0 ? detail.join(' · ') : (pct !== undefined ? `${pct}% 已用` : ''),
            bar: pct,
            warn: pct !== undefined && pct >= WARN_AT,
          })
        }
        return rows.length > 0 ? { headValue, rows } : null
      }
      if (source.kind === 'zcode-free') {
        if (source.enterprise === true) {
          return { headValue: null, rows: [{ dt: '套餐', dd: '企业版' }] }
        }
        if (!Number.isFinite(source.remaining)) return null
        const total = Number.isFinite(source.total) && source.total > 0 ? source.total : undefined
        const usedPct = total !== undefined ? ((total - source.remaining) / total) * 100 : undefined
        const detail = []
        if (Number.isFinite(source.expiresAt) && source.expiresAt > 0) {
          detail.push(`到期 ${formatTime(source.expiresAt)} · ${formatReset(source.expiresAt)}`)
        }
        return {
          headValue: total !== undefined ? `${source.remaining}/${total}` : `${source.remaining}`,
          rows: [{ dt: '剩余', dd: detail.join(' · ') || '', bar: usedPct, warn: usedPct !== undefined && usedPct >= WARN_AT }],
        }
      }
      if (source.kind === 'trae' || source.kind === 'workbuddy') {
        const accounts = Array.isArray(source.accounts) ? source.accounts : []
        const label = source.kind === 'trae' ? '通用积分' : '积分'
        const rows = []
        for (const account of accounts) {
          if (!Number.isFinite(account.credits)) continue
          const detail = [`${label} ${formatCredits(account.credits)}`]
          if (source.kind === 'workbuddy' && Number.isFinite(account.nearestExpiryMs) && account.nearestExpiryMs > 0) {
            detail.push(`最近到期 ${formatReset(account.nearestExpiryMs)}`)
          }
          rows.push({ dt: account.selected ? `${account.name}（当前）` : account.name, dd: detail.join(' · ') })
        }
        const chosen = accounts.find((account) => account.selected && Number.isFinite(account.credits)) ?? accounts.find((account) => Number.isFinite(account.credits))
        if (rows.length === 0 || chosen === undefined) return null
        return { headValue: formatCredits(chosen.credits), rows }
      }
      if (source.kind === 'grok') {
        if (source.state === 'available') {
          const periodLabel = source.period === 'week' ? '每周窗口' : source.period === 'month' ? '每月窗口' : source.period === 'subscription' ? '订阅窗口' : '额度窗口'
          const used = Math.round(source.usedPercent)
          const remaining = Math.round(source.remainingPercent)
          const rows = [{
            dt: periodLabel,
            dd: `已用 ${used}% · 剩余 ${remaining}%`,
            bar: source.usedPercent,
            warn: source.usedPercent >= WARN_AT,
          }]
          if (source.plan !== undefined) rows.push({ dt: '套餐', dd: source.plan })
          if (source.prepaidBalanceUsd !== undefined) rows.push({ dt: '预付余额', dd: `$${source.prepaidBalanceUsd.toFixed(2)}` })
          if (source.resetAt !== undefined) rows.push({ dt: '重置时间', dd: formatReset(source.resetAt) })
          return { headValue: `${remaining}% 剩余`, rows }
        }
        if (source.state === 'partial') {
          const rows = []
          if (source.plan !== undefined) rows.push({ dt: '套餐', dd: source.plan })
          if (source.prepaidBalanceUsd !== undefined) rows.push({ dt: '预付余额', dd: `$${source.prepaidBalanceUsd.toFixed(2)}` })
          if (rows.length === 0) rows.push({ dt: 'Grok', dd: '额度部分可用（剩余比例未返回）' })
          return { headValue: null, rows }
        }
        return null
      }
      if (source.kind === 'gemini') {
        const buckets = Array.isArray(source.buckets) ? source.buckets : []
        const rows = []
        let minRemaining
        for (const bucket of buckets) {
          if (!Number.isFinite(bucket.remainingFraction)) continue
          const remaining = Math.round(bucket.remainingFraction * 100)
          const used = Math.max(0, 100 - remaining)
          const detail = [`剩余 ${remaining}%`]
          if (Number.isFinite(bucket.resetAt) && bucket.resetAt > 0) detail.push(formatReset(bucket.resetAt))
          if (bucket.tokenType === 'REQUESTS') detail.push('请求次数')
          rows.push({
            dt: typeof bucket.modelId === 'string' ? bucket.modelId.replace(/^models\//, '') : 'Gemini',
            dd: detail.join(' · '),
            bar: used,
            warn: used >= WARN_AT,
          })
          if (minRemaining === undefined || remaining < minRemaining) minRemaining = remaining
        }
        if (rows.length === 0) return null
        return { headValue: minRemaining !== undefined ? `余 ${minRemaining}%` : null, rows }
      }
      if (source.kind === 'antigravity') {
        const accounts = Array.isArray(source.accounts) ? source.accounts : []
        const rows = []
        const multi = accounts.length > 1
        for (const account of accounts) {
          for (const [family, quota] of Object.entries(account.quotas ?? {})) {
            const familyLabel = family === 'google' ? 'Gemini' : family === 'anthropic' ? 'Claude' : family
            const windows = []
            if (Number.isFinite(quota.remainingFraction)) windows.push({ label: '5 小时额度', fraction: quota.remainingFraction, resetAt: quota.resetAt })
            if (Number.isFinite(quota.weeklyFraction)) windows.push({ label: '每周额度', fraction: quota.weeklyFraction, resetAt: quota.weeklyResetAt })
            for (const win of windows) {
              const remaining = Math.max(0, Math.min(100, Math.round(win.fraction * 100)))
              const used = 100 - remaining
              const detail = [`剩余 ${remaining}%`]
              if (Number.isFinite(win.resetAt) && win.resetAt > 0) detail.push(formatReset(win.resetAt))
              const labelParts = [familyLabel, win.label]
              if (multi) labelParts.unshift(account.name)
              if (account.selected) labelParts[labelParts.length - 1] += '（当前）'
              rows.push({
                dt: labelParts.join(' '),
                dd: detail.join(' · '),
                bar: used,
                warn: used >= WARN_AT,
              })
            }
          }
        }
        if (rows.length === 0) return null
        const chosen = accounts.find((account) => account.selected) ?? accounts[0]
        const values = []
        for (const quota of Object.values(chosen.quotas ?? {})) {
          if (Number.isFinite(quota.remainingFraction)) values.push(quota.remainingFraction)
          if (Number.isFinite(quota.weeklyFraction)) values.push(quota.weeklyFraction)
        }
        const headPct = values.length > 0 ? Math.round(Math.min(...values) * 100) : undefined
        return { headValue: headPct !== undefined ? `余 ${headPct}%` : null, rows }
      }
      if (source.kind === 'geminiApp') {
        const accounts = Array.isArray(source.accounts) ? source.accounts : []
        const rows = []
        const multi = accounts.length > 1
        const isWebPlugin = source.sourceLabel === 'dsh-gemini-web'
        for (const account of accounts) {
          const quota = account.quotas?.google ?? {}
          const windows = []
          if (Number.isFinite(quota.remainingFraction)) windows.push({ label: '5 小时额度', fraction: quota.remainingFraction, resetAt: quota.resetAt, resetText: quota.resetText })
          if (Number.isFinite(quota.weeklyFraction)) windows.push({ label: '每周额度', fraction: quota.weeklyFraction, resetAt: quota.weeklyResetAt, resetText: quota.weeklyResetText })
          for (const win of windows) {
            const remaining = Math.max(0, Math.min(100, Math.round(win.fraction * 100)))
            const used = 100 - remaining
            const detail = [`剩余 ${remaining}%`]
            if (Number.isFinite(win.resetAt) && win.resetAt > 0) detail.push(formatReset(win.resetAt))
            else if (typeof win.resetText === 'string' && win.resetText.trim().length > 0) detail.push(`重置 ${win.resetText.trim()}`)
            const labelParts = ['Gemini App', win.label]
            if (multi) labelParts.splice(1, 0, account.name)
            if (account.selected && !isWebPlugin) labelParts[labelParts.length - 1] += '（当前）'
            rows.push({ dt: labelParts.join(' '), dd: detail.join(' · '), bar: used, warn: used >= WARN_AT })
          }
          if (isWebPlugin) {
            if (Number.isFinite(source.flowCredits)) {
              const flowDetail = [`剩余 ${source.flowCredits} 点`]
              if (source.flowResetPeriod) flowDetail.push(source.flowResetPeriod)
              else if (source.flowResetTime) flowDetail.push(`重置 ${source.flowResetTime}`)
              rows.push({ dt: 'Google Flow 点数', dd: flowDetail.join(' · ') })
            }
            const metaParts = ['dsh-gemini-web']
            if (source.plan) metaParts.push(source.plan)
            if (source.channel && source.channel !== 'none') metaParts.push(`通道 ${source.channel}`)
            rows.push({ dt: '来源', dd: metaParts.join(' · ') })
            rows.push({ dt: '模型组', dd: GEMINI_WEB_MODEL_GROUPS.join(' ｜ ') })
          } else {
            // 模型组与模型：按 dsh-agy-link 目录展示可用性（账号目录为空时视为全组可用）。
            const available = Array.isArray(account.models) && account.models.length > 0 ? new Set(account.models.map((m) => String(m).toLowerCase())) : null
            const groupText = GEMINI_APP_MODEL_GROUPS
              .map((group) => available === null || available.has(group.id) ? group.name : `${group.name}（不可用）`)
              .join(' · ')
            rows.push({ dt: multi ? `${account.name} 模型组` : '模型组', dd: groupText })
            if (account.taskMode === true) rows.push({ dt: multi ? `${account.name} 状态` : '通道状态', dd: 'Task 模式已连接（1M 上下文）' })
          }
        }
        if (rows.length === 0) return null
        const chosen = accounts.find((account) => account.selected) ?? accounts[0]
        const values = []
        for (const quota of Object.values(chosen.quotas ?? {})) {
          if (Number.isFinite(quota.remainingFraction)) values.push(quota.remainingFraction)
          if (Number.isFinite(quota.weeklyFraction)) values.push(quota.weeklyFraction)
        }
        const headPct = values.length > 0 ? Math.round(Math.min(...values) * 100) : undefined
        return { headValue: headPct !== undefined ? `余 ${headPct}%` : null, rows }
      }
      return null
    }

    function Pill({ sessionId, useSessions }) {
      const [data, setData] = useState(undefined)
      /** 插件侧额度源快照：{ trae?, workbuddy?, grok? }，由同源路由实时读取。 */
      const [extras, setExtras] = useState({})
      const [busy, setBusy] = useState(false)
      const [open, setOpen] = useState(false)
      const anchorRef = useRef(null)
      const aliveRef = useRef(true)
      const extrasRef = useRef({ at: 0, map: {} })

      /**
       * 当前会话选中的模型路由（provider/model）。composer.dock 槽位把
       * sessionId 与 useSessions 作为标准 props 注入；modelSelection 投影
       * 优先取 next（下一次请求将用的模型，切换后未发消息也立即反映），
       * 投影未挂载时退回 lastUsed（最近一次实际使用的模型）。
       */
      const route = useSessions((state) => {
        if (sessionId === undefined) return undefined
        const selection = state.projectionsBySession[sessionId]?.values.modelSelection
        return selection?.next ?? selection?.lastUsed ?? undefined
      })
      const routeName = route === undefined || route === null
        ? ''
        : `${route.provider ?? ''}/${route.model ?? ''}`

      useEffect(() => () => { aliveRef.current = false }, [])

      const load = useCallback(async (refresh = false) => {
        setBusy(true)
        try {
          const response = await fetch(`${API}${refresh ? '?refresh=1' : ''}`)
          const payload = await response.json()
          if (aliveRef.current && payload !== null && typeof payload === 'object') setData(payload)
          // 插件侧额度源（Trae / WorkBuddy / Grok）：同源读各插件自己的路由。
          // Host 的 summary 下发 pluginSources 开关与区域；旧 Host 无此字段时按默认（全部启用、cn）处理。
          const now = Date.now()
          const pluginCfg = payload !== null && typeof payload === 'object' && payload.pluginSources !== null && typeof payload.pluginSources === 'object'
            ? payload.pluginSources
            : {}
            const stale = refresh || extrasRef.current.at === 0 || now - extrasRef.current.at >= EXTRAS_TTL_MS
            if (stale) {
              const next = { ...extrasRef.current.map }
              const jobs = []
              const agyLinkCfg = pluginCfg.agyLink ?? { enabled: true }
              if (agyLinkCfg.enabled === true) {
                if (refresh) await requestAgyLinkQuotaRefresh()
                jobs.push(fetchSameOriginJson(EXTRA_ROUTES.agyLink()).then((value) => { next.agyLink = normalizeAgyLink(value) }))
              } else {
                delete next.agyLink
              }
              const geminiAppCfg = pluginCfg.geminiApp ?? { enabled: true }
              if (geminiAppCfg.enabled === true) {
                jobs.push((async () => {
                  const agyGapp = normalizeGeminiApp(await fetchSameOriginJson(EXTRA_ROUTES.geminiApp()))
                  if (agyGapp !== null) {
                    next.geminiApp = agyGapp
                    return
                  }
                  // 兜底：若 dsh-agy-link Gemini App 桌面通道未启用，则读 dsh-gemini-web 状态缓存；
                  // 仅在手动刷新且浏览器通道在线时回源 /usage?force=1，避免后台轮询频繁开标签页。
                  const webStatus = await fetchSameOriginJson(EXTRA_ROUTES.geminiWebStatus())
                  if (webStatus !== null && typeof webStatus === 'object') {
                    let webUsage = webStatus.cachedUsage
                    if (refresh && webStatus.activeChannel && webStatus.activeChannel !== 'none') {
                      const fresh = await fetchSameOriginJson(EXTRA_ROUTES.geminiWebUsage(true))
                      if (fresh !== null && fresh.ok === true) webUsage = fresh
                    }
                    next.geminiApp = normalizeGeminiWebUsage(webUsage, webStatus)
                  } else {
                    next.geminiApp = null
                  }
                })())
              } else {
                delete next.geminiApp
              }
              const traeCfg = pluginCfg.trae ?? { enabled: true, region: 'cn' }
            if (traeCfg.enabled === true) {
              jobs.push(fetchSameOriginJson(EXTRA_ROUTES.trae(traeCfg.region)).then((value) => { next.trae = normalizeTrae(value) }))
            } else {
              delete next.trae
            }
            const workbuddyCfg = pluginCfg.workbuddy ?? { enabled: true, region: 'cn' }
            if (workbuddyCfg.enabled === true) {
              jobs.push(fetchSameOriginJson(EXTRA_ROUTES.workbuddy(workbuddyCfg.region)).then((value) => { next.workbuddy = normalizeWorkbuddy(value) }))
            } else {
              delete next.workbuddy
            }
            const grokCfg = pluginCfg.grok ?? { enabled: true }
            if (grokCfg.enabled === true) {
              jobs.push(fetchSameOriginJson(EXTRA_ROUTES.grok()).then((value) => { next.grok = normalizeGrok(value) }))
            } else {
              delete next.grok
            }
            await Promise.all(jobs)
            extrasRef.current = { at: Date.now(), map: next }
            if (aliveRef.current) setExtras(next)
          }
        } catch {
          // 网络失败：保留上一次数据，下次轮询再试。
        } finally {
          if (aliveRef.current) setBusy(false)
        }
      }, [])

      useEffect(() => {
        void load()
        const timer = setInterval(() => { if (!document.hidden) void load() }, POLL_MS)
        return () => clearInterval(timer)
      }, [load])

      /**
       * 切换模型（链路变化）时立即绕缓存刷新：refresh=1 让 Host 丢弃 55s
       * 缓存当场回源，pill 与面板同步切换到新链路的数据。
       */
      const routeKey = routeName
      const lastRouteKeyRef = useRef(routeKey)
      useEffect(() => {
        if (lastRouteKeyRef.current === routeKey) return
        lastRouteKeyRef.current = routeKey
        if (routeKey.length > 0) void load(true)
      }, [routeKey, load])

      // 打开时：Esc / 点击面板与触发钮以外的区域关闭。
      useEffect(() => {
        if (!open) return
        const onKeyDown = (e) => { if (e.key === 'Escape') setOpen(false) }
        const onPointer = (e) => {
          if (e.target instanceof Node
            && anchorRef.current?.contains(e.target) !== true) setOpen(false)
        }
        document.addEventListener('keydown', onKeyDown)
        document.addEventListener('pointerdown', onPointer, true)
        return () => {
          document.removeEventListener('keydown', onKeyDown)
          document.removeEventListener('pointerdown', onPointer, true)
        }
      }, [open])

      const sources = useMemo(() => {
        const base = data !== undefined && data !== null && data.ok === true && Array.isArray(data.sources) ? data.sources : []
        const extraList = []
        for (const key of ['trae', 'workbuddy', 'grok', 'agyLink', 'geminiApp']) {
          const value = extras[key]
          if (value !== undefined && value !== null) extraList.push(value)
        }
        return [...base, ...extraList]
      }, [data, extras])

      /** Host 正在后台重采的源组（stale-while-revalidate 更新中）。 */
      const refreshingGroups = useMemo(() =>
        Array.isArray(data?.refreshing) ? data.refreshing : [],
      [data])

      /**
       * 只保留与当前会话模型计费链路相关的源。模型路由未知（新会话尚未
       * 选择模型等）时退回显示全部源。
       */
      const visibleSources = useMemo(() =>
        sources.filter((source) => relevanceFor(source, routeName)),
      [sources, routeName])

      /** 可见源里是否有仍在后台重采的（zcode 组覆盖 zcode-free/bigmodel 两源）。 */
      const visibleRefreshing = useMemo(() => {
        if (refreshingGroups.length === 0) return false
        const groups = new Set(refreshingGroups)
        return visibleSources.some((source) =>
          source.error === undefined && (
            groups.has(source.kind) ||
            (source.kind === 'zcode-free' && groups.has('zcode')) ||
            (source.kind === 'bigmodel-coding-plan' && groups.has('zcode'))))
      }, [refreshingGroups, visibleSources])

      /** 摘要行：全部来自过滤后的可见源。 */
      const summaryLines = useMemo(() => {
        const lines = []
        for (const source of visibleSources) {
          let text = null
          if (source.error !== undefined) text = '⚠'
          else if (source.kind === 'zcode-free') text = zcodeLine(source)
          else if (source.kind === 'bigmodel-coding-plan') text = bigmodelLine(source)
          else if (source.kind === 'deepseek-account') text = accountLine(source)
          else if (source.kind === 'deepseek') text = deepseekLine(source)
          else if (source.kind === 'trae') text = traeLine(source)
          else if (source.kind === 'workbuddy') text = workbuddyLine(source)
          else if (source.kind === 'grok') text = grokLine(source)
          else if (source.kind === 'gemini') text = geminiLine(source)
          else if (source.kind === 'antigravity') text = agyLine(source)
          else if (source.kind === 'geminiApp') text = geminiAppLine(source)
          if (text !== null && text !== undefined && text.length > 0) {
            lines.push({ source, text })
          }
        }
        return lines
      }, [visibleSources])

      /**
       * 隐藏判定：只有 Host 首采已完成（booted !== false）且当前链路确实
       * 没有可显示的源（未登录/未配 key）时才隐藏整颗 pill。
       * Host 重启后的首采窗口（booted:false + 空 sources）保持显示加载态，
       * 否则点刷新/切对话触发的空快照会把 pill 闪没。
       */
      const booting = data !== undefined && data !== null && data.ok === true && data.booted === false
      if (data !== undefined && data !== null && data.ok === true && !booting && visibleSources.length === 0) {
        return null // 确认无源：不占位。
      }

      const allOk = visibleSources.length > 0 && visibleSources.every((source) => source.error === undefined)

      /** 面板内容：每个可见源一个 dl 区块（标题行用首个源的 headValue）。 */
      const panelBlocks = visibleSources
        .map((source, index) => ({ built: sourceRows(source), key: source.kind ?? index }))
        .filter((block) => block.built !== null)
      const headValue = panelBlocks.find((block) => block.built.headValue !== null)?.built.headValue

      return h('div', { className: 'qpi-host', style: { display: 'inline-flex' } },
        h('style', null, CSS),
        h('div', { className: 'qpi-anchor', ref: anchorRef },
          h('button', {
            className: 'qpi-pill',
            'data-clickable': visibleSources.length > 0 ? 'true' : 'false',
            'aria-haspopup': 'dialog',
            'aria-expanded': open,
            onClick: () => {
              if (visibleSources.length === 0) return
              setOpen((value) => !value)
            },
            title: '模型额度（点击看明细）',
          },
            h('span', { className: 'qpi-dot', 'data-ok': allOk ? 'true' : 'false', 'data-refreshing': visibleRefreshing ? 'true' : undefined }),
            h('span', { className: 'qpi-label' },
              summaryLines.length > 0
                ? summaryLines.map((line) => line.text).join(' ｜ ')
                : (visibleRefreshing ? '额度刷新中…' : '额度加载中…'))),
          open
            ? h('div', { className: 'qpi-panel', role: 'dialog', 'aria-label': '模型额度' },
                h('div', { className: 'qpi-panel-title' },
                  h('span', { className: 'qpi-panel-title-label' }, '模型额度'),
                  headValue !== undefined ? h('span', { className: 'qpi-panel-title-value' }, headValue) : null),
                h('div', { className: 'qpi-panel-rule', 'aria-hidden': 'true' }),
                panelBlocks.length > 0
                  ? panelBlocks.map((block) =>
                      h('dl', { className: 'qpi-details', key: block.key },
                        block.built.rows.map((row, i) => [
                          row.dt !== undefined ? h('dt', { key: `dt${i}` }, row.dt) : null,
                          h('dd', { key: `dd${i}`, className: row.bar !== undefined ? 'qpi-barcell' : undefined },
                            row.bar !== undefined
                              ? [
                                  h('span', { className: 'qpi-seg', key: 'seg' },
                                    h('span', { style: { width: `${Math.max(0, Math.min(100, row.bar))}%`, background: row.warn ? 'var(--dsw-alias-label-danger)' : 'var(--dsw-alias-state-business-primary)' } })),
                                  row.dd,
                                ]
                              : (row.warn ? h('span', { className: 'qpi-warn' }, row.dd) : row.dd)),
                        ])))
                  : h('div', { className: 'qpi-muted' }, booting ? '正在采集各源额度…' : '当前链路没有可显示的额度源'),
                h('div', { className: 'qpi-panel-foot' },
                  data?.fetchedAt !== undefined ? h('span', { className: 'qpi-pop-meta' }, `更新于 ${formatTime(data.fetchedAt)}${visibleRefreshing ? ' · 刷新中' : ''}`) : null,
                  h('button', {
                    className: 'qpi-refresh',
                    disabled: busy,
                    onClick: () => { void load(true) },
                  }, '刷新')))
            : null))
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject(SLOT, () =>
          ctx.slots.register({ name: SLOT, id: 'quota-pill', order: 2 }, Pill))
      },
    }
  },
})
