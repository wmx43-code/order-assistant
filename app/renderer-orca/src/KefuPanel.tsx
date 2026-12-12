import { useCallback, useEffect, useState } from 'react'
import { ArrowUpRight, MessagesSquare, RefreshCw } from 'lucide-react'
import type { Workbench } from './useWorkbench'
import { errorText, label } from './api'
import { IconButton } from './Shell'
import { KefuCard, type KefuChat, type KefuSnapshot } from './KefuCard'

const cachePrefix = 'kefu-panel-cache:v2:'

function when(at?: number | null) {
  if (!at) return ''
  try { return new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(at) }
  catch { return '' }
}

function readCached(sessionId: string): KefuSnapshot | null {
  try {
    const value = JSON.parse(window.localStorage.getItem(cachePrefix + sessionId) || 'null') as KefuSnapshot | null
    if (!Array.isArray(value?.chats) || !Array.isArray(value?.cards)) return null
    return { ...value, warning: null, chats: value.chats.slice(0, 5), cards: value.cards.map(card => ({ ...card, screenshot: undefined })) }
  } catch { return null }
}

function writeCached(sessionId: string, snap: KefuSnapshot) {
  try {
    const cards = (snap.cards || []).map(({ screenshot: _shot, ...card }) => card)
    window.localStorage.setItem(cachePrefix + sessionId, JSON.stringify({ ...snap, chats: (snap.chats || []).slice(0, 5), cards }))
  } catch { /* 缓存写满或被关掉时，仍以会话里的记录为准 */ }
}

function speaker(from: string) {
  if (from === 'shop' || from === 'seller') return '我'
  if (from === 'buyer') return '买家'
  return '消息'
}

function whenLabel(chat: KefuChat) {
  return chat.timeLabel || when(chat.updatedAt)
}

function cleanBreaks(text?: string) {
  return String(text || '').replace(/<br\s*\/?>/gi, '\n').trim()
}

export function KefuPanel({ w }: { w: Workbench }) {
  const kefuSessionId = w.active?.taskParentId && w.active.shopRole === 'kefu'
    ? w.active.taskParentId
    : w.selected
  const [snap, setSnap] = useState<KefuSnapshot>({ chats: [], cards: [] })
  const [openId, setOpenId] = useState('')
  const [thread, setThread] = useState<KefuChat | null>(null)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState('')
  const load = useCallback(async (action = 'snapshot', payload?: unknown) => {
    if (!w.api.shopRoles || !kefuSessionId) return null
    return await w.api.shopRoles.panel(kefuSessionId, action, payload) as KefuSnapshot & { conversation?: KefuChat; message?: string; sessionId?: string }
  }, [w.api, kefuSessionId])
  useEffect(() => {
    let live = true
    setOpenId('')
    setThread(null)
    setError('')
    setNote('')
    const cached = kefuSessionId ? readCached(kefuSessionId) : null
    if (cached) setSnap({ ...cached, adsConnected: false })
    void load('refresh').then(data => {
      if (!live || !data?.chats || !kefuSessionId) return
      setError('')
      setSnap(data)
      writeCached(kefuSessionId, data)
    }).catch(reason => { if (live) setError(errorText(reason)) })
    const unsub = w.api.onEvent(event => {
      if (event.type === 'shop-role-update' && event.sessionId === kefuSessionId)
        void load().then(data => {
          if (!live || !data?.chats || !kefuSessionId) return
          setError('')
          setSnap(data)
          writeCached(kefuSessionId, data)
        }).catch(() => {})
    })
    return () => { live = false; unsub() }
  }, [load, w.api, kefuSessionId, w.status.ads?.ok])
  async function run(action: string, payload: unknown, busyId: string) {
    setBusy(busyId)
    setError('')
    try {
      const data = await load(action, payload)
      if (data?.chats) {
        setSnap(data)
        if (kefuSessionId) writeCached(kefuSessionId, data)
      }
      setNote(data?.message || '')
      return data
    } catch (reason) {
      setError(errorText(reason))
      return null
    } finally { setBusy('') }
  }
  async function open(chat: KefuChat) {
    if (openId === chat.conversationId) { setOpenId(''); setThread(null); return }
    setOpenId(chat.conversationId)
    const data = await run('thread', { conversationId: chat.conversationId }, chat.conversationId)
    setThread(data?.conversation || chat)
  }
  async function openFullThread(chat: KefuChat) {
    const data = await run('openThread', {
      conversationId: chat.conversationId,
      buyerName: chat.buyerName,
      tags: chat.tags || [],
    }, `open:${chat.conversationId}`)
    if (data?.sessionId) {
      await w.refresh()
      if (w.managerHome) w.openManaged(data.sessionId)
      else w.select(data.sessionId)
    }
  }
  const chats = snap.chats || []
  const openedSubByConv = new Map(
    w.sessions
      .filter(s => s.taskParentId === kefuSessionId && s.taskMeta?.conversationId)
      .map(s => [String(s.taskMeta!.conversationId), s]),
  )
  // 已打开买家子智能体的 AI 回复卡只在子智能体中显示，不占用右侧「新消息」栏。
  const rightPanelCards = (snap.cards || []).filter(card => !openedSubByConv.has(String(card.conversationId)))
  const pendingConvIds = new Set(
    (snap.cards || [])
      .filter(card => card.status === 'pending' || card.status === 'stale' || card.status === 'unconfirmed')
      .map(card => String(card.conversationId)),
  )
  return <div className="panel-scroll orders">
    <h2 className="panel-heading"><MessagesSquare />最近聊天
      <IconButton label="刷新消息" disabled={!!busy} onClick={() => void run('refresh', undefined, 'refresh')}><RefreshCw /></IconButton>
    </h2>
    {w.shop && <small>{label(w.shop)}</small>}
    {snap.warning && <p className="order-warning">{snap.warning}</p>}
    {error && error !== snap.warning && <p className="error" role="alert">{error}</p>}
    {note && <p role="status"><small>{note}</small></p>}
    {rightPanelCards.map(card => <KefuCard key={card.messageId} card={card} rehearsal={snap.rehearsal} adsConnected={(snap.adsConnected === true) && w.status.ads?.ok !== false} busy={!!busy} drafting={busy === `redraft:${card.messageId}`}
      onAgree={text => void run('agree', { conversationId: card.conversationId, messageId: card.messageId, text, agreed: true }, card.messageId)}
      onRedraft={style => void run('redraft', { conversationId: card.conversationId, messageId: card.messageId, style }, `redraft:${card.messageId}`)}
      onDismiss={() => void run('dismiss', { conversationId: card.conversationId, messageId: card.messageId }, card.messageId)} />)}
    {chats.map(chat => {
      const full = (thread?.conversationId === chat.conversationId ? thread.messages : chat.messages) || []
      const shown = full.slice(-3)
      const opening = busy === `open:${chat.conversationId}`
      const existingSub = openedSubByConv.get(String(chat.conversationId))
      const hasSubPending = Boolean(existingSub && pendingConvIds.has(String(chat.conversationId)))
      return <div key={chat.conversationId}>
      <button type="button" className="panel-row" aria-current={openId === chat.conversationId} aria-label={`查看 ${chat.buyerName} 的聊天`}
        onClick={() => void open(chat)}>
        <span>{chat.buyerName}{chat.unread ? ' · 未读' : ''}{chat.replied ? ' · 已回复' : ''}
          {existingSub && <i style={{ fontStyle: 'normal', fontSize: 10, marginLeft: 6, padding: '0 5px', border: '1px solid var(--accent, var(--line))', borderRadius: 4, color: hasSubPending ? 'var(--accent)' : 'var(--muted)' }}>{hasSubPending ? '待回复 · 子智能体' : '子智能体'}</i>}
          {(chat.tags || []).map(tag => <i key={tag} style={{ fontStyle: 'normal', fontSize: 10, marginLeft: 6, padding: '0 4px', border: '1px solid var(--line)', borderRadius: 4 }}>{tag}</i>)}
          <small style={{ display: 'block', color: 'var(--muted)' }}>{(chat.previewZh ? [chat.previewZh, whenLabel(chat)] : [cleanBreaks(chat.preview), chat.translationState === 'failed' ? '翻译失败' : '翻译中', whenLabel(chat)]).filter(Boolean).join(' · ')}</small>
        </span>
      </button>
      {openId === chat.conversationId && <div className="order-record" aria-label={`${chat.buyerName} 的记录`}>
        {shown.map(message =>
          <p key={message.id}><small>{speaker(message.from)}{(message.timeLabel || when(message.at)) ? ` · ${message.timeLabel || when(message.at)}` : ''}</small><span style={{ whiteSpace: 'pre-wrap' }}>{cleanBreaks(message.text)}</span><small>{message.zh ? `中文：${message.zh}` : message.translationState === 'failed' ? '翻译失败' : '翻译中'}</small></p>)}
        {!shown.length && <p className="empty-small">这条聊天还没有读到正文</p>}
        <div className="mt-2 flex items-center gap-2">
          <button
            type="button"
            className="primary inline-flex items-center gap-1"
            disabled={!!busy}
            onClick={() => existingSub ? (w.managerHome ? w.openManaged : w.select)(existingSub.id) : void openFullThread(chat)}
          >
            <ArrowUpRight className="h-3.5 w-3.5" />
            {opening ? '正在导入完整记录…' : existingSub ? '进入子智能体' : '打开完整界面'}
          </button>
        </div>
      </div>}
    </div>
    })}
    {!chats.length && !rightPanelCards.length && <p className="empty-small">暂无买家聊天记录</p>}
  </div>
}
