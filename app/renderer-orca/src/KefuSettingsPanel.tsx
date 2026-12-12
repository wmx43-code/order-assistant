import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowUpRight,
  Globe,
  Heart,
  Package,
  RefreshCw,
  Save,
  SlidersHorizontal,
  Sparkles,
  StickyNote,
  UserRound,
} from 'lucide-react'
import type { Workbench } from './useWorkbench'
import { errorText, label } from './api'
import { IconButton } from './Shell'
import type { ReplyStyle } from './KefuCard'
import { ReplyMode } from './ReplyMode'

type BuyerOrderItem = {
  title: string
  sku: string
  quantity: number
  personalization: string
  props: Array<{ label: string; value: string }>
}

type BuyerOrderSummary = {
  orderId: string
  orderedText: string
  status: string
  total: string
  country: string
  city: string
  state: string
  shippingMethod: string
  tracking: string
  note: string
  items: BuyerOrderItem[]
}

type BuyerFavorites = {
  status: string
  profileUrl: string
  totalCount?: number
  categories?: string[]
  items: string[]
  shops: string[]
  summary: string
  fetchedAt: number | null
}

type BuyerPersona = {
  language: string
  traits: string
  concerns: string
  preferences: string
  advice: string
  summary: string
  updatedAt: number | null
  messageCount: number
}

type BuyerMemory = {
  orders: BuyerOrderSummary[]
  favorites: BuyerFavorites
  persona: BuyerPersona
  customNote: string
}

type ThreadMemoryRow = {
  sessionId: string
  conversationId: string
  buyerName: string
  buyerLogin: string
  profileUrl: string
  avatarDataUrl: string | null
  tags: string[]
  messageCount: number
  updatedAt: number | null
  memory: BuyerMemory
}


type SettingsStatePayload = {
  autoLog?: { buyer: string; at: number; status: string }[]
  ok?: boolean
  replyStyle?: ReplyStyle
  replyStyles?: Array<{ id: ReplyStyle; label: string }>
  customRules?: string
  threads?: ThreadMemoryRow[]
  message?: string
}

const DEFAULT_STYLES: Array<{ id: ReplyStyle; label: string }> = [
  { id: 'warm', label: '温暖亲切' },
  { id: 'concise', label: '专业简洁' },
  { id: 'lively', label: '热情活泼' },
  { id: 'formal', label: '正式礼貌' },
]

const SUBTLE_BTN = 'rounded-md border border-line bg-background px-2 py-1 text-xs text-foreground transition-colors hover:bg-sidebar disabled:opacity-50'
const ACTIVE_BTN = 'primary rounded-md px-2.5 py-1 text-xs'

function formatTime(at?: number | null) {
  if (!at) return ''
  try {
    return new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(at)
  } catch {
    return ''
  }
}

export function KefuSettingsPanel({ w }: { w: Workbench }) {
  const kefuSessionId = w.active?.taskParentId && w.active.shopRole === 'kefu'
    ? w.active.taskParentId
    : w.selected
  const activeSubConvId = w.active?.taskMeta?.kind === 'kefu-thread'
    ? String(w.active.taskMeta.conversationId || '')
    : ''

  const [replyStyle, setReplyStyle] = useState<ReplyStyle>('warm')
  const [autoLog,setAutoLog] = useState<NonNullable<SettingsStatePayload['autoLog']>>([])
  const [replyStyles, setReplyStyles] = useState(DEFAULT_STYLES)
  const [customRules, setCustomRules] = useState('')
  const [threads, setThreads] = useState<ThreadMemoryRow[]>([])
  const [selectedConvId, setSelectedConvId] = useState(activeSubConvId)
  const [noteDraft, setNoteDraft] = useState('')
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const autoHydratedRef = useRef<Set<string>>(new Set())

  const applyData = useCallback((data: SettingsStatePayload | null | undefined) => {
    if (!data) return
    if (data.autoLog) setAutoLog(data.autoLog)
    if (data.replyStyle) setReplyStyle(data.replyStyle)
    if (Array.isArray(data.replyStyles) && data.replyStyles.length) setReplyStyles(data.replyStyles)
    if (typeof data.customRules === 'string') setCustomRules(data.customRules)
    if (Array.isArray(data.threads)) {
      setThreads(data.threads)
      setSelectedConvId(prev => {
        if (activeSubConvId && data.threads!.some(t => t.conversationId === activeSubConvId)) return activeSubConvId
        if (prev && data.threads!.some(t => t.conversationId === prev)) return prev
        return data.threads![0]?.conversationId || ''
      })
    }
    if (data.message) setNotice(data.message)
  }, [activeSubConvId])

  const loadState = useCallback(async () => {
    if (!w.api.shopRoles || !kefuSessionId) return
    try {
      const data = await w.api.shopRoles.panel(kefuSessionId, 'settingsState') as SettingsStatePayload
      setError('')
      applyData(data)
    } catch (reason) {
      setError(errorText(reason))
    }
  }, [w.api, kefuSessionId, applyData])

  useEffect(() => {
    setNotice('')
    setError('')
    void loadState()
    const unsub = w.api.onEvent(event => {
      if (
        (event.type === 'shop-role-update' && (event.sessionId === kefuSessionId || event.sessionId === w.selected))
        || event.type === 'sessions-changed'
      ) {
        void loadState()
      }
    })
    return () => { unsub() }
  }, [loadState, w.api, kefuSessionId, w.selected])

  useEffect(() => {
    if (activeSubConvId) setSelectedConvId(activeSubConvId)
  }, [activeSubConvId])

  const activeThread = threads.find(t => t.conversationId === selectedConvId) || threads[0] || null

  useEffect(() => {
    setNoteDraft(activeThread?.memory?.customNote || '')
  }, [activeThread?.conversationId, activeThread?.memory?.customNote])

  const runAction = useCallback(async (action: string, payload: Record<string, unknown>, busyKey: string) => {
    if (!w.api.shopRoles || !kefuSessionId) return
    setBusy(busyKey)
    setError('')
    setNotice('')
    try {
      const data = await w.api.shopRoles.panel(kefuSessionId, action, payload) as SettingsStatePayload
      applyData(data)
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy('')
    }
  }, [w.api, kefuSessionId, applyData])

  // 旧版本已打开的买家子智能体还没有抓过订单/喜好/人像侧写时，切入「客服设置」自动静默补齐一次。
  useEffect(() => {
    if (!activeThread || busy) return
    const convId = activeThread.conversationId
    const needsBackfill = !activeThread.buyerLogin
      && !activeThread.memory.orders.length
      && activeThread.memory.favorites.status === 'unknown'
      && !activeThread.memory.persona.summary
    if (!needsBackfill || autoHydratedRef.current.has(convId)) return
    autoHydratedRef.current.add(convId)
    void runAction('refreshBuyerMemory', {
      conversationId: convId,
      auto: true,
      fetchLive: true,
      refreshFavorites: true,
      refreshPersona: true,
    }, 'auto-backfill')
  }, [activeThread, busy, runAction])

  return (
    <div className="panel-scroll orders">
      <h2 className="panel-heading">
        <SlidersHorizontal />
        客服设置
        <IconButton label="刷新记忆与设置" disabled={!!busy} onClick={() => void loadState()}>
          <RefreshCw />
        </IconButton>
      </h2>
      {w.shop && <small>{label(w.shop)}</small>}
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p role="status"><small>{notice}</small></p>}
      <section className="mt-2 grid gap-2 rounded-lg border border-line p-2.5">
        <ReplyMode w={w} member={w.sessions.find(s=>s.id===kefuSessionId)} />
        <small>审批模式只拟稿，点「同意并发送」后才会发送。自动模式仅处理开启后的新咨询。</small>
        {!!autoLog.length && <details><summary>最近自动回复记录</summary>
          {autoLog.map((row,i)=><small key={i}>{formatTime(row.at)} · {row.buyer} · {row.status==='sent' ? '已回读确认' : '请核对'}</small>)}
        </details>}
      </section>

      <section className="mt-2 grid gap-2 rounded-lg border border-line bg-background p-2.5 text-xs">
        <div className="font-medium text-foreground">默认回复风格与店铺规则</div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="默认回复风格">
          {replyStyles.map(item => (
            <button
              key={item.id}
              type="button"
              disabled={!!busy}
              className={replyStyle === item.id ? ACTIVE_BTN : SUBTLE_BTN}
              onClick={() => {
                setReplyStyle(item.id)
                void runAction('saveSettings', { replyStyle: item.id }, 'save-style')
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
        <label className="grid gap-1 text-[11px] text-muted">
          <span>本店客服规则（生成回复时自动遵循）</span>
          <textarea
            rows={3}
            value={customRules}
            disabled={!!busy}
            placeholder="例如：定制刻字下单 24 小时内可修改；不承诺具体送达日期；圣诞礼盒可免费附贺卡…"
            onChange={e => setCustomRules(e.target.value)}
            className="w-full rounded border border-line bg-sidebar/50 p-1.5 text-xs text-foreground"
          />
        </label>
        <div className="flex justify-end">
          <button
            type="button"
            className={`${ACTIVE_BTN} inline-flex items-center gap-1`}
            disabled={!!busy}
            onClick={() => void runAction('saveSettings', { replyStyle, customRules }, 'save-rules')}
          >
            <Save className="h-3.5 w-3.5" />
            {busy === 'save-rules' ? '保存中…' : '保存设置'}
          </button>
        </div>
      </section>

      <section className="mt-3 grid gap-2.5">
        <div className="flex items-center justify-between text-xs font-medium text-foreground">
          <span>已打开子智能体的买家记忆 ({threads.length})</span>
          {busy === 'auto-backfill' && <span className="text-[11px] font-normal text-muted">正在自动同步订单、喜好与侧写…</span>}
        </div>

        {!threads.length ? (
          <p className="empty-small">
            还没有打开的买家子智能体。在「消息」栏点开任意买家聊天并点击「打开完整界面」后，这里会自动归档该买家的订单、画像侧写与喜好。
          </p>
        ) : (
          <>
            <div className="flex flex-wrap gap-1.5">
              {threads.map(t => {
                const active = activeThread?.conversationId === t.conversationId
                return (
                  <button
                    key={t.conversationId}
                    type="button"
                    className={active ? ACTIVE_BTN : SUBTLE_BTN}
                    onClick={() => setSelectedConvId(t.conversationId)}
                  >
                    {t.buyerName} ({t.messageCount})
                  </button>
                )
              })}
            </div>

            {activeThread && (
              <div className="grid gap-2.5 rounded-lg border border-line bg-background p-2.5 text-xs">
                <div className="flex items-center justify-between gap-2 border-b border-line/70 pb-2">
                  <div className="flex min-w-0 items-center gap-2">
                    {activeThread.avatarDataUrl ? (
                      <img src={activeThread.avatarDataUrl} alt={activeThread.buyerName} className="h-7 w-7 rounded-full border border-line object-cover" />
                    ) : (
                      <span className="flex h-7 w-7 items-center justify-center rounded-full border border-line bg-sidebar text-muted">
                        <UserRound className="h-3.5 w-3.5" />
                      </span>
                    )}
                    <div className="min-w-0">
                      <div className="truncate font-semibold text-foreground">{activeThread.buyerName}</div>
                      <div className="truncate text-[11px] text-muted">
                        {activeThread.messageCount} 条记录{activeThread.buyerLogin ? ` · @${activeThread.buyerLogin}` : ''}
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    className={`${SUBTLE_BTN} inline-flex shrink-0 items-center gap-1`}
                    onClick={() => w.select(activeThread.sessionId)}
                  >
                    <ArrowUpRight className="h-3.5 w-3.5" />
                    进入对话
                  </button>
                </div>

                {/* 订单简况 */}
                <div className="grid gap-1.5">
                  <div className="flex items-center justify-between gap-2 font-medium text-foreground">
                    <span className="inline-flex items-center gap-1"><Package className="h-3.5 w-3.5" />买家订单简况</span>
                    <button
                      type="button"
                      className={SUBTLE_BTN}
                      disabled={!!busy}
                      onClick={() => void runAction('refreshBuyerMemory', {
                        conversationId: activeThread.conversationId,
                        fetchLive: true,
                        refreshFavorites: true,
                        refreshPersona: false,
                      }, 'refresh-orders-fav')}
                    >
                      {busy === 'refresh-orders-fav' || busy === 'auto-backfill' ? '同步中…' : '刷新订单与喜好'}
                    </button>
                  </div>
                  {activeThread.memory.orders.length > 0 ? (
                    <div className="grid gap-2">
                      {activeThread.memory.orders.map(order => {
                        const location = [order.country, order.state, order.city].filter(Boolean).join(' · ')
                        return (
                          <div key={order.orderId} className="grid gap-1 rounded border border-line/80 bg-sidebar/40 p-2 text-[11px]">
                            <div className="flex flex-wrap items-center justify-between gap-1 font-medium text-foreground">
                              <span>#{order.orderId}{order.total ? ` · ${order.total}` : ''}</span>
                              {order.status && <span className="rounded border border-line bg-background px-1.5 py-0.5 text-[10px] text-muted">{order.status}</span>}
                            </div>
                            <div className="flex flex-wrap gap-x-2 gap-y-0.5 text-muted">
                              {location && <span className="inline-flex items-center gap-0.5"><Globe className="h-3 w-3" />{location}</span>}
                              {order.orderedText && <span>下单：{order.orderedText}</span>}
                              {order.shippingMethod && <span>物流：{order.shippingMethod}</span>}
                              {order.tracking && <span>单号：{order.tracking}</span>}
                            </div>
                            {(order.items || []).map((item, idx) => (
                              <div key={idx} className="mt-0.5 border-t border-line/50 pt-1 text-foreground">
                                <div>{item.sku ? `[${item.sku}] ` : ''}{item.title} ×{item.quantity}</div>
                                {item.personalization && (
                                  <div className="mt-0.5 whitespace-pre-wrap text-muted">定制要求：{item.personalization}</div>
                                )}
                                {(item.props || [])
                                  .filter(p => p.value && (!item.personalization || !/personalization/i.test(p.label)))
                                  .map((p, pIdx) => (
                                    <div key={pIdx} className="text-muted">{p.label}：{p.value}</div>
                                  ))}
                              </div>
                            ))}
                            {order.note && <div className="text-muted">买家备注：{order.note}</div>}
                          </div>
                        )
                      })}
                    </div>
                  ) : (
                    <p className="text-[11px] text-muted">暂未匹配到订单（纯售前咨询，或可点右上角「刷新订单与喜好」从 Etsy 读取）。</p>
                  )}
                </div>

                {/* 人像侧写 */}
                <div className="grid gap-1.5 border-t border-line/70 pt-2">
                  <div className="flex items-center justify-between gap-2 font-medium text-foreground">
                    <span className="inline-flex items-center gap-1"><Sparkles className="h-3.5 w-3.5" />买家画像侧写</span>
                    <button
                      type="button"
                      className={SUBTLE_BTN}
                      disabled={!!busy}
                      onClick={() => void runAction('refreshBuyerMemory', {
                        conversationId: activeThread.conversationId,
                        fetchLive: !activeThread.buyerLogin,
                        refreshFavorites: false,
                        refreshPersona: true,
                      }, 'refresh-persona')}
                    >
                      {busy === 'refresh-persona' || busy === 'auto-backfill' ? '分析中…' : '更新侧写'}
                    </button>
                  </div>
                  {activeThread.memory.persona.summary || activeThread.memory.persona.traits || activeThread.memory.persona.concerns ? (
                    <div className="grid gap-1 rounded border border-line/80 bg-sidebar/40 p-2 text-[11px] leading-relaxed">
                      {activeThread.memory.persona.summary && <div className="text-foreground">{activeThread.memory.persona.summary}</div>}
                      {activeThread.memory.persona.language && <div className="text-muted">常用语言：{activeThread.memory.persona.language}</div>}
                      {activeThread.memory.persona.traits && <div className="text-muted">沟通风格：{activeThread.memory.persona.traits}</div>}
                      {activeThread.memory.persona.concerns && <div className="text-muted">核心诉求：{activeThread.memory.persona.concerns}</div>}
                      {activeThread.memory.persona.preferences && <div className="text-muted">场景偏好：{activeThread.memory.persona.preferences}</div>}
                      {activeThread.memory.persona.advice && <div className="text-foreground">回复建议：{activeThread.memory.persona.advice}</div>}
                      {activeThread.memory.persona.updatedAt && (
                        <div className="text-[10px] text-muted">更新于 {formatTime(activeThread.memory.persona.updatedAt)}</div>
                      )}
                    </div>
                  ) : (
                    <p className="text-[11px] text-muted">尚未生成画像侧写，点击右上角「更新侧写」由 AI 自动总结。</p>
                  )}
                </div>

                {/* 买家喜好 */}
                <div className="grid gap-1.5 border-t border-line/70 pt-2">
                  <div className="flex items-center justify-between gap-2 font-medium text-foreground">
                    <span className="inline-flex items-center gap-1"><Heart className="h-3.5 w-3.5" />买家喜好（Etsy 主页）</span>
                    {activeThread.profileUrl && (
                      <span className="truncate max-w-[150px] text-[10px] font-normal text-muted" title={activeThread.profileUrl}>
                        /people/{activeThread.buyerLogin || 'profile'}
                      </span>
                    )}
                  </div>
                  {activeThread.memory.favorites.status === 'ready' && (
                    (activeThread.memory.favorites.items.length > 0)
                    || (activeThread.memory.favorites.shops.length > 0)
                    || ((activeThread.memory.favorites.categories || []).length > 0)
                  ) ? (
                    <div className="grid gap-1.5 rounded border border-line/80 bg-sidebar/40 p-2 text-[11px]">
                      {activeThread.memory.favorites.summary && (
                        <div className="text-[10px] text-muted">{activeThread.memory.favorites.summary}</div>
                      )}
                      {(activeThread.memory.favorites.categories || []).length > 0 && (
                        <div>
                          <div className="mb-1 text-muted">偏好类目：</div>
                          <div className="flex flex-wrap gap-1">
                            {(activeThread.memory.favorites.categories || []).map((cat, idx) => (
                              <span key={idx} className="rounded border border-line bg-background px-1.5 py-0.5 text-[10px] text-foreground">
                                {cat}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                      {activeThread.memory.favorites.items.length > 0 && (
                        <div>
                          <div className="mb-1 text-muted">公开收藏商品：</div>
                          <div className="flex flex-wrap gap-1">
                            {activeThread.memory.favorites.items.slice(0, 12).map((item, idx) => (
                              <span key={idx} className="rounded border border-line bg-background px-1.5 py-0.5 text-[10px] text-foreground">
                                {item}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                      {activeThread.memory.favorites.shops.length > 0 && (
                        <div className="text-muted">收藏店铺：{activeThread.memory.favorites.shops.join('、')}</div>
                      )}
                    </div>
                  ) : (
                    <p className="text-[11px] text-muted">
                      {activeThread.memory.favorites.summary || '暂未读取该买家的公开收藏，点击上方「刷新订单与喜好」抓取。'}
                    </p>
                  )}
                </div>

                {/* 店主补充备注 */}
                <div className="grid gap-1.5 border-t border-line/70 pt-2">
                  <label className="grid gap-1 text-[11px] font-medium text-foreground">
                    <span className="inline-flex items-center gap-1"><StickyNote className="h-3.5 w-3.5" />店主补充备注</span>
                    <textarea
                      rows={2}
                      value={noteDraft}
                      disabled={!!busy}
                      placeholder="记录需要 AI 记住的特殊约定，例如：老客户、已答应附赠贺卡…"
                      onChange={e => setNoteDraft(e.target.value)}
                      className="w-full rounded border border-line bg-sidebar/50 p-1.5 text-xs font-normal text-foreground"
                    />
                  </label>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[10px] text-muted">生成 AI 回复时会自动结合上述记忆与对方最新消息</span>
                    <button
                      type="button"
                      className={SUBTLE_BTN}
                      disabled={!!busy}
                      onClick={() => void runAction('saveBuyerNote', {
                        conversationId: activeThread.conversationId,
                        customNote: noteDraft,
                      }, 'save-note')}
                    >
                      {busy === 'save-note' ? '保存中…' : '保存备注'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  )
}
