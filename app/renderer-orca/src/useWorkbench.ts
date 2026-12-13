import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  AgentApi,
  AgentEvent,
  Attachment,
  BrowserStatus,
  Item,
  Manager,
  Message,
  Model,
  ReviewCard,
  ReviewChoices,
  RoleInfo,
  ShopRole,
  Session,
  Settings,
  Shop,
  Status,
} from './api'
import { assertSuccess, errorText, isReviewCard } from './api'
import { OrderCache } from './orderCache'
import { reviewPackageIds } from './reviewPackageIds'

export type ChatLine = Message & {
  work?: {
    name: string
    id: string
    args?: unknown
    data?: unknown
    ok?: boolean
    error?: string
    output?: string
    ended?: number
  }
  permission?: AgentEvent & { status: string; submitting?: string }
  error?: boolean
  review?: ReviewState
}
export type ReviewState = {
  cardId: string; card?: ReviewCard; progress: Record<string, string[]>; live?: boolean
  cancelled?: boolean; submitting?: boolean; error?: string; excluded?: string[]
}
function updateReview(rows: ChatLine[], cardId: string, change: (state: ReviewState) => ReviewState): ChatLine[] {
  const existing = rows.find(row => row.review?.cardId === cardId)
  if (existing?.review) return rows.map(row => row === existing ? { ...row, review: change(existing.review!) } : row)
  return [...rows, { id: `review-${cardId}`, role: 'tool', review: change({ cardId, progress: {} }) }]
}
function historyLines(rows: Message[], isBusy: boolean): ChatLine[] {
  const lines: ChatLine[] = []
  const calls = new Map<string, ChatLine>()
  const compactionIds = new Set<string>()
  for (const row of rows) {
    if (row.role === 'notice' && row.kind === 'compacted') {
      if (!compactionIds.has(row.id)) {
        compactionIds.add(row.id)
        lines.push(row)
      }
      continue
    }
    if (row.text || row.shopReceipt || row.attachments?.length || row.kefuMessage) lines.push(row)
    for (const call of row.toolCalls || []) {
      const line = {
        id: call.id,
        role: 'tool',
        ts: row.ts,
        work: {
          id: call.id,
          name: call.name,
          args: call.args,
          ended: isBusy ? undefined : row.ts,
          ok: isBusy ? undefined : false,
          error: isBusy ? undefined : '未收到工具返回（可能已中断）',
        },
      }
      calls.set(call.id, line)
      lines.push(line)
    }
    if (row.toolResult) {
      const result = row.toolResult,
        existing = calls.get(result.callId || '')
      if (isReviewCard(result.data)) {
        const card = result.data
        if (existing) lines.splice(lines.indexOf(existing), 1)
        const previous = lines.find(line => line.review?.cardId === card.cardId)
        const review = { cardId: card.cardId, progress: {}, card }
        if (previous) previous.review = review
        else lines.push({ id: `review-${card.cardId}`, role: 'tool', review })
        continue
      }
      const work = {
        id: result.callId || row.id,
        name: existing?.work?.name || result.name || '工具结果',
        args: existing?.work?.args,
        data: result.data,
        error: result.error,
        ok: result.ok,
        ended: row.ts,
      }
      if (existing) existing.work = work
      else lines.push({ id: row.id, role: 'tool', ts: row.ts, work })
    }
  }
  return lines
}
export function useWorkbench(api: AgentApi) {
  const [orderCache] = useState(() => new OrderCache())
  const [sessions, setSessions] = useState<Session[]>([]),
    [managers, setManagers] = useState<Manager[]>([]),
    [shops, setShops] = useState<Shop[]>([])
  const [roles, setRoles] = useState<RoleInfo[]>([])
  const [chatUnread, setChatUnread] = useState<Record<string, number>>({})
  const [models, setModels] = useState<Model[]>([]),
    [settings, setSettings] = useState<Settings>({}),
    [status, setStatus] = useState<Status>({})
  const [rootId, selectId] = useState(''),
    [focusedTask, focusTask] = useState(''),
    [messages, setMessages] = useState<Record<string, ChatLine[]>>({})
  const managerHome = managers.find(m => m.id === rootId)
  const managed = useMemo(() => {
    if (!managerHome) return []
    const owned = new Set(managerHome.managedShops)
    const all = sessions.filter(s => s.shop && s.parentId === managerHome.id && owned.has(s.shop.envId))
    const parents = new Map(all.filter(s => !s.taskParentId).map(s => [s.id,s]))
    return all.filter(s => {
      if (!s.taskParentId) return true
      const parent = parents.get(s.taskParentId)
      return !!parent && parent.shop?.envId === s.shop?.envId && parent.shopRole === s.shopRole
    })
  }, [managerHome, sessions])
  const selected = focusedTask && managed.some(s => s.id === focusedTask) ? focusedTask : rootId
  const managerId = selected !== rootId ? rootId : undefined
  const [inbox,setInbox] = useState<{manager:string;rows:Item[]}>()
  const [reviewId,setReviewId] = useState('')
  const inboxRows = inbox?.manager===rootId ? inbox.rows : []
  const approval = managerHome && inboxRows.find(item=>item.id===reviewId && item.childId===selected && item.kind)
  function openManaged(id: string, item?: Item) {
    if (!managerHome) return
    ++selectionToken.current
    setReviewId(item?.kind ? item.id : '')
    focusTask(id)
  }
  const [busy, setBusy] = useState<Record<string, boolean>>({}),
    [pending, setPending] = useState<Record<string, AgentEvent[]>>({})
  const [notice, setNotice] = useState(''),
    [workspaceRevision, bumpWorkspace] = useState(0)
  const [ready, setReady] = useState(false),
    [historyReady, setHistoryReady] = useState('')
  const reading = useRef(selected)
  useEffect(() => {
    reading.current = selected
    setChatUnread(old => old[selected] ? { ...old, [selected]: 0 } : old)
  }, [selected])
  const starting = useRef(new Set<string>())
  const creatingFirstChat = useRef(false)
  const queued = useRef(new Map<string, { envId: string; ids: string[]; reviewed: boolean }>())
  const pendingReplies = useRef(new Map<string, { text: string; managerId?: string }[]>())
  const [queuedReplies, setQueuedReplies] = useState<Record<string, string[]>>({})
  const batchOutput = useRef(new Map<string, string>())
  const responding = useRef(new Set<string>())
  const catalogToken = useRef(0),
    selectionToken = useRef(0),
    activeRuns = useRef(new Set<string>()),
    activity = useRef<Record<string, number>>({}),
    loaded = useRef(new Set<string>())
  const report = useCallback((e: unknown) => setNotice(errorText(e)), [])
  const [inboxRevision,reloadInbox] = useState(0)
  useEffect(()=>{
    const id=managerHome?.id
    const manager=api.manager
    if (!id || !manager) return
    let live=true, version=0
    let timer: ReturnType<typeof setTimeout>
    async function load() {
      if (!manager || !id) return
      const token=++version
      try {
        const rows=manager.inbox ? await manager.inbox(id) : (await manager.items(id)).filter(r=>r.status==='needs-user')
        if (live && token===version) {
          setInbox({manager:id,rows})
          setReviewId(old=>rows.some(r=>r.id===old) ? old : '')
        }
      } catch (err) { if (live && token===version) report(err) }
    }
    void load()
    const off=manager.onItemsChanged?.(()=>{
      clearTimeout(timer)
      timer=setTimeout(load,80)
    })
    return ()=>{ live=false; clearTimeout(timer); off?.() }
  },[api,managerHome,report,inboxRevision])
  useEffect(() => {
    if (notice) {
      const t = setTimeout(() => setNotice(''), 6000)
      return () => clearTimeout(t)
    }
  }, [notice])
  const refresh = useCallback(async () => {
    const token = ++catalogToken.current
    const [rows, owners, cached, catalog] = await Promise.all([
      api.listSessions(),
      api.managers?.list(),
      api.shops?.list(),
      api.shopRoles?.list(),
    ])
    if (token !== catalogToken.current) return
    const list =
      owners ||
      rows
        .filter((s) => s.role === 'manager')
        .map((s) => ({
          id: s.id,
          title: s.title || '管家',
          managedShops: rows.filter((r) => r.parentId === s.id && r.shop).map((r) => r.shop!.envId),
        }))
    for (const session of rows) if (session.busy) activeRuns.current.add(session.id)
    setSessions(rows)
    if (catalog) setRoles(catalog)
    setManagers(list)
    const shopRows = new Map((Array.isArray(cached) ? cached : cached?.shops || [])
      .filter((row) => row?.envId).map((row) => [row.envId, row]))
    for (const { shop } of rows) if (shop && !shopRows.has(shop.envId)) shopRows.set(shop.envId, shop)
    setShops([...shopRows.values()])
    orderCache.keepShops(new Set([...shopRows.keys(), ...rows.flatMap((s) => s.shop ? [s.shop.envId] : [])]))
    selectId((old) => (rows.some((s) => s.id === old) ? old : list[0]?.id || rows[0]?.id || ''))
  }, [api, orderCache])
  const [browser, setBrowser] = useState<BrowserStatus>(),
    [browserError, setBrowserError] = useState(''),
    [openingBrowser, setOpeningBrowser] = useState(false)
  const browserRequest = useRef(0), browserOpening = useRef(false)
  const refreshBrowser = useCallback(async () => {
    if (!api.browser || browserOpening.current) return
    const request = ++browserRequest.current
    try {
      const result = await api.browser.status()
      if (request === browserRequest.current) {
        setBrowser(result)
        setBrowserError('')
      }
    } catch (error) {
      if (request === browserRequest.current) {
        setBrowser(undefined)
        setBrowserError(errorText(error))
      }
    }
  }, [api])
  async function openBrowser() {
    if (!api.browser || browserOpening.current) return
    browserOpening.current = true
    ++browserRequest.current
    setOpeningBrowser(true)
    setBrowser(undefined)
    setBrowserError('')
    try {
      setBrowser(await api.browser.open())
      setBrowserError('')
    } catch (error) {
      setBrowser(undefined)
      setBrowserError(errorText(error))
      report(error)
    } finally {
      browserOpening.current = false
      setOpeningBrowser(false)
    }
  }
  const statusRequest = useRef(0)
  const refreshStatus = useCallback(async () => {
    const id = ++statusRequest.current
    await Promise.all([api.getStatus().then(next => {
      if (id === statusRequest.current) setStatus(next)
    }), refreshBrowser()])
  }, [api, refreshBrowser])
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const resume = () => {
      clearTimeout(timer)
      if (document.visibilityState === 'visible') timer = setTimeout(() => void refreshBrowser(), 150)
    }
    window.addEventListener('focus', resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus', resume)
      document.removeEventListener('visibilitychange', resume)
      ++browserRequest.current
      ++statusRequest.current
    }
  }, [refreshBrowser])
  const refreshModels = useCallback(async () => setModels(await api.listModels()), [api])
  useEffect(() => {
    void refresh()
      .catch(report)
      .finally(() => setReady(true))
    void refreshModels().catch(report)
    void api.getSettings().then(setSettings).catch(report)
    void refreshStatus().catch(report)
    const t = setInterval(() => void refreshStatus().catch(report), 10000)
    return () => clearInterval(t)
  }, [api, refresh, refreshStatus, refreshModels, report])
  useEffect(() => {
    if (!selected) return
    let active = true
    async function load() {
      if (!loaded.current.has(selected)) {
        // An event may arrive while the main process is reading history. Retry before replacing live text.
        let tick: number | undefined, rows: Message[]
        do {
          tick = activity.current[selected]
          rows = await api.getHistory(selected,managerId)
        } while (active && tick !== activity.current[selected])
        if (!active) return
        setMessages((old) => {
          const history = historyLines(rows, activeRuns.current.has(selected))
          const transient = (old[selected] || []).filter(row => row.permission || row.review)
          const latest = new Map(transient.map(row => [row.id, row]))
          const restored = history.map(row => latest.get(row.id) || row)
          const restoredIds = new Set(restored.map(row => row.id))
          return { ...old, [selected]: [...restored, ...transient.filter(row => !restoredIds.has(row.id))] }
        })
        loaded.current.add(selected)
      }
      if (active) setHistoryReady(selected)
    }
    void load().catch(report)
    return () => {
      active = false
    }
  }, [api, selected, managerId, report])
  const update = useCallback(
    (id: string, apply: (rows: ChatLine[]) => ChatLine[]) =>
      setMessages((old) => ({ ...old, [id]: apply(old[id] || []) })),
    [],
  )
  useEffect(
    () =>
      api.onEvent((e) => {
        const id = e.sessionId
        if (e.type === 'orders-changed') {
          if (e.envId) orderCache.invalidate(e.envId)
          return
        }
        if (e.type === 'workspace-changed') {
          bumpWorkspace((n) => n + 1)
          void api.getSettings().then(setSettings).catch(report)
          return
        }
        if (e.type === 'sessions-changed') {
          void refresh().catch(report)
          return
        }
        if (!id) return
        if (e.type === 'history-reload') {
          void api.getHistory(id).then(rows => {
            setMessages(old => ({ ...old, [id]: historyLines(rows, activeRuns.current.has(id)) }))
          }).catch(() => {})
          return
        }
        if (e.type === 'shop-role-update') {
          setSessions(rows => rows.map(s => {
            if (s.id !== id) return s
            const clear = s.shopRole==='kefu' && !s.taskParentId && s.unread && !e.unread && s.managerState?.status==='waiting'
            return { ...s, unread: e.unread, ...(clear && {managerState:undefined}) }
          }))
          return
        }
        activity.current[id] = (activity.current[id] || 0) + 1
        const now = Date.now()
        if (e.type === 'review-progress' && e.cardId && e.packageId && e.stage) {
          const { cardId, packageId, stage } = e
          update(id, rows => updateReview(rows, cardId, state => {
            const steps = state.progress[packageId] || []
            return { ...state, progress: { ...state.progress, [packageId]: [...steps, stage] } }
          }))
          return
        }
        if (e.type === 'review-card' && isReviewCard(e.card)) {
          const card = e.card
          update(id, rows => updateReview(rows, card.cardId, state => ({ ...state, card, live: true })))
          return
        }
        if (e.type === 'tool-result' && isReviewCard(e.data)) {
          const card = e.data
          update(id, rows => updateReview(rows.filter(row => !row.work || row.work.id !== e.callId), card.cardId,
            state => ({ ...state, card: state.card || card, live: true })))
          return
        }
        if (e.type === 'start') {
          activeRuns.current.add(id)
          setBusy((old) => ({ ...old, [id]: true }))
          if (queued.current.has(id)) batchOutput.current.set(id, '')
        }
        if (e.type === 'text-delta' && queued.current.has(id))
          batchOutput.current.set(
            id,
            ((batchOutput.current.get(id) || '') + (e.text || '')).slice(-4096),
          )
        if (e.type === 'text-delta')
          update(id, (rows) => {
            const last = rows.at(-1)
            if (last?.role === 'assistant' && last.id.startsWith('stream-'))
              return [...rows.slice(0, -1), { ...last, text: (last.text || '') + (e.text || '') }]
            return [
              ...rows,
              { id: 'stream-' + crypto.randomUUID(), role: 'assistant', text: e.text, ts: now },
            ]
          })
        if (e.type === 'tool-call')
          update(id, (rows) => [
            ...rows,
            {
              id: e.callId || crypto.randomUUID(),
              role: 'tool',
              ts: now,
              work: { id: e.callId || '', name: e.name || '调用工具', args: e.args },
            },
          ])
        if (e.type === 'tool-progress' || e.type === 'tool-result')
          update(id, (rows) => {
            if (!rows.some((r) => r.work?.id === e.callId) && e.type === 'tool-result')
              return [
                ...rows,
                {
                  id: e.callId || crypto.randomUUID(),
                  role: 'tool',
                  ts: now,
                  work: {
                    id: e.callId || '',
                    name: e.name || '工具结果',
                    ok: e.ok,
                    error: e.error,
                    data: e.data,
                    ended: now,
                  },
                },
              ]
            const updated = rows.map((row) => {
              if (!row.work || row.work.id !== e.callId) return row
              const chunk = e.chunk || e.output || e.text || ''
              const output =
                e.type === 'tool-progress'
                  ? ((row.work.output || '') + chunk).slice(-524288)
                  : row.work.output
              return {
                ...row,
                work: {
                  ...row.work,
                  output,
                  ok: e.ok,
                  data: e.data,
                  error: e.error,
                  ended: e.type === 'tool-result' ? now : undefined,
                },
              }
            })
            // Place the finished preview after the approval card when following the latest reply.
            if (e.type === 'tool-result' && e.ok && e.name === 'generate_attachment_image') {
              const index = updated.findIndex(row => row.work?.id === e.callId)
              if (index >= 0) updated.push(...updated.splice(index, 1))
            }
            return updated
          })
        if (e.type === 'permission-request' && e.requestId)
          update(id, (rows) => [
            ...rows.filter((r) => r.permission?.requestId !== e.requestId),
            {
              id: 'perm-' + e.requestId,
              role: 'system',
              ts: now,
              permission: { ...e, status: 'pending' },
            },
          ])
        if (e.type === 'permission-decided') {
          responding.current.delete(e.requestId || '')
          const status =
            e.decision === 'allow' || e.decision === 'allow-always'
              ? 'allowed'
              : e.by === 'timeout'
                ? 'timeout'
                : e.by === 'abort'
                  ? 'aborted'
                  : 'denied'
          update(id, (rows) => {
            const previous = rows.find(
              (r) =>
                r.permission &&
                (e.requestId
                  ? r.permission.requestId === e.requestId
                  : r.permission.callId === e.callId),
            )
            const permission = { ...previous?.permission, ...e, status, submitting: undefined }
            return previous
              ? rows.map((r) => (r === previous ? { ...r, permission } : r))
              : [
                  ...rows,
                  { id: 'perm-' + crypto.randomUUID(), role: 'system', ts: now, permission },
                ]
          })
        }
        if (e.type === 'permission-request')
          setPending((old) => ({
            ...old,
            [id]: [...(old[id] || []).filter((r) => r.requestId !== e.requestId), e],
          }))
        if (e.type === 'permission-decided')
          setPending((old) => ({
            ...old,
            [id]: (old[id] || []).filter((r) => r.requestId !== e.requestId),
          }))
        if (e.type === 'compacted' && typeof e.message === 'object') {
          const row = e.message
          if (row?.role === 'notice' && row.kind === 'compacted') {
            update(id, (rows) => rows.some((line) => line.id === row.id) ? rows : [...rows, row])
          }
        }
        if (e.type === 'managed-stop' && typeof e.message === 'object') {
          const message = e.message
          queued.current.delete(id)
          batchOutput.current.delete(id)
          update(id, rows => [...rows.map(row => row.review?.card?.packages.some(pkg => ['pending','ready'].includes(pkg.status))
            ? { ...row, review: { ...row.review, cancelled: true } } : row), message])
          return
        }
        if (e.type === 'shop-receipt' && typeof e.message === 'object') {
          const row = e.message
          update(id, (rows) => [...rows, row])
          void refresh().catch(report)
        }
        if (e.type === 'done' || e.type === 'error') {
          if (reading.current !== id) setChatUnread(old => ({ ...old, [id]: (old[id] || 0) + 1 }))
          activeRuns.current.delete(id)
          setBusy((old) => ({ ...old, [id]: false }))
          setPending((old) => ({ ...old, [id]: [] }))
          update(id, (rows) =>
            rows.map((r) =>
              r.permission?.status === 'pending'
                ? {
                    ...r,
                    permission: { ...r.permission, status: 'aborted', submitting: undefined },
                  }
                : r.work && !r.work.ended
                  ? { ...r, work: { ...r.work, ok: false, error: '工具执行已结束', ended: now } }
                  : r,
            ),
          )
          const next = queued.current.get(id),
            output = batchOutput.current.get(id) || ''
          if (next && (e.type === 'error' || /已停止本批次操作|成功 0 单/.test(output)))
            queued.current.delete(id)
          // A preparation turn also emits done. Only the batch engine's final receipt releases the next action.
          if (
            next?.reviewed &&
            queued.current.has(id) &&
            e.type === 'done' &&
            /(?:^|\n)已审核 \d+ 单。/.test(output)
          ) {
            queued.current.delete(id)
            update(id, (rows) => [
              ...rows,
              {
                id: crypto.randomUUID(),
                role: 'user',
                ts: now,
                text: `开始批量出图，订单 ${next.ids.join('、')}。`,
              },
            ])
            void api
              .runOrderActions?.({
                sessionId: id,
                envId: next.envId,
                orderIds: next.ids,
                action: 'ship',
              })
              .catch(report)
          }
          batchOutput.current.delete(id)
          const queuedList = pendingReplies.current.get(id)
          if (queuedList?.length) {
            const { text: nextText, managerId } = queuedList.shift()!
            if (!queuedList.length) pendingReplies.current.delete(id)
            setQueuedReplies(old => ({ ...old, [id]: queuedList.map(row => row.text) }))
            if (e.type !== 'error' || !/已停止/.test(String(e.message || ''))) {
              const msgId = crypto.randomUUID()
              activeRuns.current.add(id)
              update(id, (rows) => [...rows, { id: msgId, role: 'user', text: nextText, ts: Date.now() }])
              setBusy((old) => ({ ...old, [id]: true }))
              void api.send(id, nextText, managerId ? { managerId } : undefined).then(assertSuccess).catch((err) => {
                activeRuns.current.delete(id)
                update(id, (rows) => rows.filter((r) => r.id !== msgId))
                setBusy((old) => ({ ...old, [id]: false }))
                report(err)
              })
            } else {
              pendingReplies.current.delete(id)
              setQueuedReplies(old => ({ ...old, [id]: [] }))
            }
          }
          void refresh().catch(report)
          if (e.type === 'error')
            update(id, (rows) => [
              ...rows,
              {
                id: crypto.randomUUID(),
                role: 'system',
                error: true,
                text: typeof e.message === 'string' ? e.message : '回复失败',
              },
            ])
        }
      }),
    [api, orderCache, report, refresh, update],
  )
  const select = (id: string, managedTask = '') => {
    ++selectionToken.current
    focusTask(managedTask)
    setReviewId('')
    selectId(id)
  }
  async function selectShop(shop: Shop, role?: ShopRole) {
    const ticket = ++selectionToken.current
    const children = sessions.filter(s => s.shop?.envId === shop.envId && !s.taskParentId)
    const existing = children.find(s => (s.shopRole ?? 'shipper') === (role ?? 'shipper')) || (!role && children[0])
    if (existing) {
      if (managed.some(s => s.id === existing.id)) openManaged(existing.id)
      else select(existing.id)
      return
    }
    focusTask('')
    if (!role && api.shopRoles) throw Error('请在店铺菜单中添加子智能体')
    const owner = managers.find((m) => m.managedShops.includes(shop.envId))
    const session = await api.createSession({
      role: 'chat',
      shopRole: role,
      parentId: owner?.id,
      shop: { envId: shop.envId, name: shop.shopName || shop.name || shop.envId },
      title: roles.find(r => r.id === role)?.name || shop.displayName || shop.name,
    })
    await refresh()
    if (ticket === selectionToken.current) selectId(session.id)
  }
  async function send(text: string, attachments: Attachment[] = [], onCreated?: (id: string) => void) {
    let id = selected
    if ((!text.trim() && !attachments.length) || (id && historyReady !== id)) return false
    if (!id) {
      if (!ready || creatingFirstChat.current) return false
      creatingFirstChat.current = true
      const ticket = ++selectionToken.current
      try {
        const session = await api.createSession({
          role: 'chat',
          title: text.length > 22 ? text.slice(0, 22) + '…' : text || attachments[0]?.name,
          modelId: (models.find((m) => m.available) || models[0])?.id,
        })
        id = session.id
        onCreated?.(id)
        loaded.current.add(id)
        setSessions((old) => (old.some((s) => s.id === id) ? old : [session, ...old]))
        if (ticket === selectionToken.current) selectId(id)
      } finally {
        creatingFirstChat.current = false
      }
    }
    const messageId = crypto.randomUUID()
    if (activeRuns.current.has(id) || busy[id]) throw Error('请等待当前回复完成')
    activeRuns.current.add(id)
    const waitingBatch = queued.current.get(id)
    if (waitingBatch) waitingBatch.reviewed = true
    update(id, (rows) => [...rows, { id: messageId, role: 'user', text, attachments, ts: Date.now() }])
    setBusy((old) => ({ ...old, [id]: true }))
    try {
      const result = await api.send(id, text, { managerId, attachments: attachments.map(file => file.id) })
      assertSuccess(result)
      return true
    } catch (e) {
      activeRuns.current.delete(id)
      update(id, (rows) => rows.filter((r) => r.id !== messageId))
      setBusy((old) => ({ ...old, [id]: false }))
      throw e
    }
  }
  async function sendOrQueue(text: string, targetSessionId?: string) {
    const id = targetSessionId || selected
    const trimmed = text.trim()
    if (!trimmed || !id) return false
    if (managerHome && id !== rootId && !managed.some(s => s.id === id)) throw Error('该任务已不属于当前管家')
    const origin = managerHome && id !== rootId ? rootId : undefined
    if (activeRuns.current.has(id) || busy[id]) {
      const list = pendingReplies.current.get(id) || []
      if (!list.some(row => row.text === trimmed)) {
        list.push({text:trimmed,managerId:origin})
        pendingReplies.current.set(id, list)
        setQueuedReplies(old => ({ ...old, [id]: list.map(row => row.text) }))
      }
      return true
    }
    if (id === selected) return send(trimmed)
    const messageId = crypto.randomUUID()
    activeRuns.current.add(id)
    update(id, (rows) => [...rows, { id: messageId, role: 'user', text: trimmed, ts: Date.now() }])
    setBusy((old) => ({ ...old, [id]: true }))
    try {
      const result = await api.send(id, trimmed, origin ? { managerId:origin } : undefined)
      assertSuccess(result)
      return true
    } catch (e) {
      activeRuns.current.delete(id)
      update(id, (rows) => rows.filter((r) => r.id !== messageId))
      setBusy((old) => ({ ...old, [id]: false }))
      throw e
    }
  }
  async function startOrders(steps: { action: 'audit' | 'ship'; ids: string[] }[], batch: boolean) {
    const [first, next] = steps.filter((s) => s.ids.length)
    if (!first || !shop || !selected || historyReady !== selected) return
    if (
      starting.current.has(selected) ||
      busy[selected] ||
      active?.busy ||
      queued.current.has(selected) ||
      (active?.orderReview && active.orderReview.stage !== 'done')
    )
      throw Error('请先完成当前订单流程')
    const sessionId = selected,
      envId = shop.envId,
      msgId = crypto.randomUUID()
    starting.current.add(sessionId)
    setBusy((old) => ({ ...old, [sessionId]: true }))
    if (next) queued.current.set(sessionId, { envId, ids: next.ids, reviewed: false })
    const title = first.action === 'audit' ? '审核' : batch ? '出图' : '申请运单号'
    update(sessionId, (rows) => [
      ...rows,
      {
        id: msgId,
        role: 'user',
        ts: Date.now(),
        text: `开始${batch ? '批量' : ''}${title}，订单 ${first.ids.join('、')}。`,
      },
    ])
    try {
      if (batch)
        await api.runOrderActions!({ sessionId, envId, orderIds: first.ids, action: first.action })
      else
        await api.runOrderAction!({ sessionId, envId, orderId: first.ids[0], action: first.action })
    } catch (e) {
      queued.current.delete(sessionId)
      setBusy((old) => ({ ...old, [sessionId]: false }))
      update(sessionId, (rows) => rows.filter((r) => r.id !== msgId))
      throw e
    } finally {
      starting.current.delete(sessionId)
    }
  }
  const reviewRuns = useRef(new Set<string>())
  const [processingReviews, setProcessingReviews] = useState<string[]>([])
  async function runReview(orderIds?: string[]) {
    const sessionId = selected, review = api.review
    if (!sessionId || !shop || !review || reviewRuns.current.has(sessionId)) return false
    reviewRuns.current.add(sessionId)
    setProcessingReviews([...reviewRuns.current])
    try {
      const packageIds = orderIds && await reviewPackageIds(orderIds, { sessionId, envId: shop.envId },
        orderCache.forShop(shop.envId), api.getOrderDetail!)
      const card = await review.run({ sessionId, shop: shop.shopName || shop.name, ...(packageIds && { packageIds }) })
      if (!isReviewCard(card)) throw Error('处理结果缺少审核卡')
      update(sessionId, rows => updateReview(rows, card.cardId, state => ({ ...state, card, live: true })))
      return true
    } catch (error) {
      report(error)
      return false
    } finally {
      reviewRuns.current.delete(sessionId)
      setProcessingReviews([...reviewRuns.current])
    }
  }
  const reviewRequests = useRef(new Set<string>())
  const reviewState = (cardId: string) => messages[selected]?.find(row => row.review?.cardId === cardId)?.review
  function toggleReviewPackages(cardId: string, packageIds: string[], checked: boolean) {
    update(selected, rows => updateReview(rows, cardId, state => {
      const excluded = new Set(state.excluded)
      for (const id of packageIds) {
        if (checked) excluded.delete(id)
        else excluded.add(id)
      }
      return { ...state, excluded: [...excluded] }
    }))
  }
  function cancelReview(cardId: string) {
    if (reviewRequests.current.has(cardId)) return
    update(selected, rows => updateReview(rows, cardId, state => ({ ...state, cancelled: true })))
  }
  async function submitReview(cardId: string, action: { packageId: string; choices: ReviewChoices } | { packageIds: string[] }) {
    const state = reviewState(cardId), card = state?.card, sessionId = selected, review = api.review
    if (!review || !card || !state.live || state.cancelled || reviewRequests.current.has(cardId)) return
    const patch = (value: Partial<ReviewState>) => update(sessionId, rows => updateReview(rows, cardId, r => ({ ...r, ...value })))
    reviewRequests.current.add(cardId)
    patch({ submitting: true, error: undefined })
    try {
      const result = 'choices' in action
        ? await review.choose(action.packageId, action.choices, cardId)
        : await review.confirm(cardId, action.packageIds)
      if (!isReviewCard(result) || result.cardId !== cardId) throw Error('审核服务返回的确认卡与请求不符')
      patch({ card: result })
    } catch (error) {
      patch({ error: errorText(error) })
    } finally {
      reviewRequests.current.delete(cardId)
      patch({ submitting: false })
    }
  }
  async function decide(requestId: string, decision: string) {
    if (
      !api.decidePermission ||
      !pending[selected]?.some((r) => r.requestId === requestId) ||
      responding.current.has(requestId)
    )
      return
    const id = selected
    responding.current.add(requestId)
    const submitting = (value: string) =>
      update(id, (rows) =>
        rows.map((r) =>
          r.permission?.requestId === requestId
            ? { ...r, permission: { ...r.permission, submitting: value } }
            : r,
        ),
      )
    submitting(decision)
    try {
      await api.decidePermission(requestId, decision)
      if (decision === 'allow-always') setSettings(await api.getSettings())
    } catch (e) {
      responding.current.delete(requestId)
      submitting('')
      report(e)
    }
  }
  const active = sessions.find((s) => s.id === selected),
    manager = managers.find((m) => m.id === selected),
    activeTaskParent = active?.taskParentId ? sessions.find((s) => s.id === active.taskParentId) : undefined
  const shop = shops.find((s) => s.envId === active?.shop?.envId) || active?.shop
  return {
    api,
    orderCache,
    sessions,
    roles,
    activeRole: active?.shop && roles.find(r => r.id === (active.shopRole ?? 'shipper')),
    activeTaskParent,
    managerHome,
    managed,
    openManaged,
    inboxRows,
    approval,
    closeApproval:()=>setReviewId(''),
    refreshInbox:()=>reloadInbox(n=>n+1),
    rootId,
    managerPending: pending[rootId] || [],
    managerWorking: busy[rootId] ?? sessions.find(s => s.id === rootId)?.busy ?? false,
    needsPermission: (id: string) => !!pending[id]?.length,
    chatUnread,
    queuedReplies: queuedReplies[selected] || [],
    sessionBusy: (s: Session) => busy[s.id] ?? s.busy ?? false,
    managers,
    shops,
    models,
    settings,
    setSettings,
    status,
    browser,
    browserError,
    refreshBrowser,
    openingBrowser,
    openBrowser,
    refreshStatus,
    refreshModels,
    selected,
    active,
    manager,
    shop,
    select,
    selectShop,
    refresh,
    send,
    sendOrQueue,
    startOrders,
    cancelReview,
    runReview,
    processingReview: processingReviews.includes(selected),
    toggleReviewPackages,
    submitReview,
    decide,
    messages: messages[selected] || [],
    pending: pending[selected] || [],
    working: busy[selected] ?? active?.busy ?? false,
    historyReady: historyReady === selected,
    ready,
    notice,
    setNotice,
    report,
    workspaceRevision,
  }
}
export type Workbench = ReturnType<typeof useWorkbench>
