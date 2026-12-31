/**
 * dsh-quota-pill — Client 模块。
 *
 * 在聊天输入栏下方（`conversation.composer.dock`，宿主 activity/usage pill
 * 同一排）追加一颗额度 pill：显示当前链路的额度摘要，点击在 pill 正上方
 * 弹出明细面板（视觉规格对齐宿主 Token 用量弹窗 stat-dialog）。
 * 数据来自同源 `/api/quota-pill/summary`（Host 侧 index.js）。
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
 *   GLM/ZCode 模型只看 GLM 体系）；模型路由未知时退回显示全部源；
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

    const SOURCE_TITLES = {
      'zcode-free': 'ZCode 免费 plan',
      'bigmodel-coding-plan': 'GLM Coding Plan',
      'deepseek-account': 'DeepSeek 账号',
      deepseek: 'DeepSeek 开放平台',
    }

    /** 判断某个源是否属于「当前会话模型」的计费链路。 */
    function relevanceFor(source, routeName) {
      if (typeof routeName !== 'string' || routeName.length === 0) return true
      const lowered = routeName.toLowerCase()
      const isDeepseekRoute = lowered.includes('deepseek')
      const isGlmRoute = lowered.includes('zcode') || lowered.includes('bigmodel') || lowered.includes('glm')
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
      return null
    }

    function Pill({ sessionId, useSessions }) {
      const [data, setData] = useState(undefined)
      const [busy, setBusy] = useState(false)
      const [open, setOpen] = useState(false)
      const anchorRef = useRef(null)
      const aliveRef = useRef(true)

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
        if (data === undefined || data === null || data.ok !== true) return []
        return Array.isArray(data.sources) ? data.sources : []
      }, [data])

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
