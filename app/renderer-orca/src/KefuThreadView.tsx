import { useCallback, useEffect, useState } from 'react'
import { RefreshCw, UserRound } from 'lucide-react'
import type { ChatLine, Workbench } from './useWorkbench'
import type { ImagePreview } from './Cards'
import { errorText, type KefuHistoryMessage } from './api'
import { KefuCard, type KefuReplyCard, type ReplyStyle } from './KefuCard'

type ThreadStatePayload = {
  ok?: boolean
  rehearsal?: boolean
  adsConnected?: boolean
  liveSynced?: boolean
  newCount?: number
  message?: string
  warning?: string | null
  card?: KefuReplyCard | null
  thread?: {
    conversationId: string
    buyerName: string
    avatarDataUrl?: string | null
    tags?: string[]
    messages?: KefuHistoryMessage[]
  } | null
}

function formatClock(at?: number | null, label?: string) {
  if (label) return label
  if (!at) return ''
  try {
    return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(at)
  } catch {
    return ''
  }
}

function formatDateHeading(at?: number | null, label?: string) {
  if (label) return label
  if (!at) return ''
  try {
    return new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric' }).format(at)
  } catch {
    return ''
  }
}

function BuyerAvatar({ name, src }: { name: string; src?: string | null }) {
  if (src) {
    return (
      <img
        src={src}
        alt={name}
        className="h-8 w-8 shrink-0 rounded-full border border-line object-cover"
      />
    )
  }
  const initial = (name || '?').trim().slice(0, 1).toUpperCase()
  return (
    <div
      className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-line bg-sidebar text-xs font-semibold text-foreground/80"
      aria-hidden="true"
    >
      {initial || <UserRound className="h-4 w-4" />}
    </div>
  )
}

export function KefuThreadView({
  w,
  etsyRows,
  zoom,
}: {
  w: Workbench
  etsyRows: ChatLine[]
  zoom: (image: ImagePreview | undefined) => void
}) {
  const meta = w.active?.taskMeta
  const conversationId = meta?.conversationId || ''
  const buyerName = meta?.buyerName || w.active?.title || '买家'
  const tags = meta?.tags || []

  const [card, setCard] = useState<KefuReplyCard | null>(null)
  const [rehearsal, setRehearsal] = useState(false)
  const [adsConnected, setAdsConnected] = useState(false)
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null)
  const [busy, setBusy] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState('')

  const loadState = useCallback(async () => {
    if (!w.api.shopRoles || !w.selected || !conversationId) return
    try {
      const res = await w.api.shopRoles.panel(w.selected, 'threadState', { conversationId }) as ThreadStatePayload
      if (res) {
        setCard(res.card || null)
        setRehearsal(Boolean(res.rehearsal))
        setAdsConnected(res.adsConnected === true)
        if (res.thread?.avatarDataUrl) setAvatarUrl(res.thread.avatarDataUrl)
      }
    } catch { /* 静默保留上次状态 */ }
  }, [w.api, w.selected, conversationId])

  useEffect(() => {
    setCard(null)
    setAdsConnected(false)
    setNote('')
    setError('')
    setAvatarUrl(null)
    void loadState()
    const unsub = w.api.onEvent(event => {
      if (event.type === 'shop-role-update' && (event.sessionId === w.selected || event.sessionId === w.active?.taskParentId)) {
        const info = (event.data || event.detail) as { autoSynced?: boolean; newCount?: number; adsConnected?: boolean } | undefined
        if (typeof info?.adsConnected === 'boolean') setAdsConnected(info.adsConnected)
        if (event.sessionId === w.selected && info?.autoSynced) {
          setError('')
          setNote(
            info.newCount && info.newCount > 0
              ? `收到 ${info.newCount} 条新消息，已自动同步并保存本地`
              : '检测到新动态，已自动同步最新消息',
          )
        }
        void loadState()
      }
    })
    return () => { unsub() }
  }, [loadState, w.api, w.selected, w.active?.taskParentId])

  useEffect(() => {
    void loadState()
  }, [w.status.ads?.ok, loadState])

  async function syncNow() {
    if (!w.api.shopRoles || !w.selected || !conversationId || busy) return
    setBusy('sync')
    setError('')
    setNote('')
    try {
      const res = await w.api.shopRoles.panel(w.selected, 'syncThread', { conversationId }) as ThreadStatePayload
      setCard(res?.card || null)
      if (typeof res?.adsConnected === 'boolean') setAdsConnected(res.adsConnected)
      if (res?.thread?.avatarDataUrl) setAvatarUrl(res.thread.avatarDataUrl)
      if (res?.warning) setError(res.warning)
      else setNote(res?.message || '已从 ADS 同步最新消息并保存本地')
    } catch (e) {
      setError(errorText(e))
      void loadState()
    } finally {
      setBusy('')
    }
  }

  async function runCardAction(action: 'agree' | 'redraft' | 'dismiss', payload: Record<string, unknown>, busyKey: string) {
    if (!w.api.shopRoles || !w.selected || busy) return
    setBusy(busyKey)
    setError('')
    setNote('')
    try {
      const res = await w.api.shopRoles.panel(w.selected, action, payload) as { message?: string }
      if (res?.message) setNote(res.message)
      await loadState()
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy('')
    }
  }

  let lastDate = ''

  return (
    <div className="mx-auto grid w-full max-w-3xl gap-4 pb-2">
      <header className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-sidebar/60 px-3.5 py-2.5 text-xs">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <BuyerAvatar name={buyerName} src={avatarUrl || etsyRows.find(r => r.kefuMessage?.avatarDataUrl)?.kefuMessage?.avatarDataUrl} />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <strong className="text-sm text-foreground">{buyerName}</strong>
              {tags.map(tag => (
                <span key={tag} className="rounded border border-line bg-background px-1.5 py-0.5 text-[10px] text-muted">
                  {tag}
                </span>
              ))}
            </div>
            <div className="text-[11px] text-muted">
              共 {etsyRows.length} 条记录 · 已永久保存本地（含中文翻译）· 新消息自动更新
            </div>
          </div>
        </div>
        <button
          type="button"
          disabled={!!busy}
          className="inline-flex items-center gap-1.5 rounded-md border border-line bg-background px-2.5 py-1 text-xs text-foreground hover:bg-sidebar"
          onClick={() => void syncNow()}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${busy === 'sync' ? 'animate-spin' : ''}`} />
          {busy === 'sync' ? '同步中…' : '同步最新消息'}
        </button>
      </header>

      {error && <p className="error text-xs" role="alert">{error}</p>}
      {note && <p className="hint text-xs" role="status">{note}</p>}

      {!etsyRows.length ? (
        <div className="rounded-xl border border-dashed border-line p-6 text-center text-xs text-muted">
          暂未导入历史消息，请点击上方「同步最新消息」从 ADS 导入。
        </div>
      ) : (
        <div className="grid gap-3.5">
          {etsyRows.map(row => {
            const msg = row.kefuMessage!
            const isSeller = msg.from === 'shop' || msg.from === 'seller'
            const dateHeading = formatDateHeading(msg.at, msg.dateLabel)
            const showDate = Boolean(dateHeading && dateHeading !== lastDate)
            if (dateHeading) lastDate = dateHeading
            const clock = formatClock(msg.at, msg.timeLabel)
            const images = msg.imageDataUrls || []
            const msgAvatar = msg.avatarDataUrl || avatarUrl

            return (
              <div key={row.id} className="grid gap-2.5">
                {showDate && (
                  <div className="my-1 text-center text-[11px] font-medium text-muted">
                    {dateHeading}
                  </div>
                )}

                {isSeller ? (
                  <div className="flex flex-col items-end gap-1">
                    {images.length > 0 && (
                      <div className="flex flex-wrap justify-end gap-2">
                        {images.map((src, idx) => (
                          <button
                            key={idx}
                            type="button"
                            className="overflow-hidden rounded-xl border border-line bg-white shadow-xs transition hover:opacity-95"
                            onClick={() => zoom({ title: `我发出的图片 ${idx + 1}`, src })}
                          >
                            <img src={src} alt={`附件 ${idx + 1}`} className="max-h-56 max-w-[260px] object-contain" />
                          </button>
                        ))}
                      </div>
                    )}
                    {msg.text && (
                      <div className="max-w-[78%] rounded-2xl rounded-br-md border border-line/80 bg-sidebar px-3.5 py-2.5 text-[13.5px] leading-relaxed text-foreground shadow-2xs">
                        <div className="whitespace-pre-wrap break-words">{msg.text.replace(/<br\s*\/?>/gi, '\n')}</div>
                        <div className="mt-1.5 border-t border-line/60 pt-1.5 text-xs text-muted">
                          {msg.zh ? `中文：${msg.zh}` : msg.translationState === 'failed' ? '中文：翻译失败' : '中文：翻译中…'}
                        </div>
                      </div>
                    )}
                    {clock && <span className="px-1 text-[11px] text-muted">{clock}</span>}
                  </div>
                ) : (
                  <div className="flex items-end gap-2.5">
                    <BuyerAvatar name={msg.buyerName || buyerName} src={msgAvatar} />
                    <div className="flex max-w-[78%] flex-col items-start gap-1">
                      {images.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {images.map((src, idx) => (
                            <button
                              key={idx}
                              type="button"
                              className="overflow-hidden rounded-xl border border-line bg-white shadow-xs transition hover:opacity-95"
                              onClick={() => zoom({ title: `${buyerName} 发来的图片 ${idx + 1}`, src })}
                            >
                              <img src={src} alt={`买家附件 ${idx + 1}`} className="max-h-56 max-w-[260px] object-contain" />
                            </button>
                          ))}
                        </div>
                      )}
                      {msg.text && (
                        <div className="rounded-2xl rounded-bl-md border border-line bg-background px-3.5 py-2.5 text-[13.5px] leading-relaxed text-foreground shadow-2xs">
                          <div className="whitespace-pre-wrap break-words">{msg.text.replace(/<br\s*\/?>/gi, '\n')}</div>
                          <div className="mt-1.5 border-t border-line/60 pt-1.5 text-xs text-muted">
                            {msg.zh ? `中文：${msg.zh}` : msg.translationState === 'failed' ? '中文：翻译失败' : '中文：翻译中…'}
                          </div>
                        </div>
                      )}
                      {clock && <span className="px-1 text-[11px] text-muted">{clock}</span>}
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {card && (
        <div className="mt-1">
          <KefuCard
            card={card}
            compact
            rehearsal={rehearsal}
            adsConnected={adsConnected && w.status.ads?.ok !== false}
            busy={!!busy}
            drafting={busy === `redraft:${card.messageId}`}
            onAgree={text => void runCardAction('agree', { conversationId: card.conversationId, messageId: card.messageId, text, agreed: true }, card.messageId)}
            onRedraft={(style?: ReplyStyle) => void runCardAction('redraft', { conversationId: card.conversationId, messageId: card.messageId, style }, `redraft:${card.messageId}`)}
            onDismiss={() => void runCardAction('dismiss', { conversationId: card.conversationId, messageId: card.messageId }, card.messageId)}
          />
        </div>
      )}
    </div>
  )
}
