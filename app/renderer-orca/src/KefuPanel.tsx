import { useCallback, useEffect, useState } from 'react'
import { MessagesSquare, RefreshCw } from 'lucide-react'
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

export function KefuPanel({ w }: { w: Workbench }) {
  const [snap, setSnap] = useState<KefuSnapshot>({ chats: [], cards: [] })
  const [openId, setOpenId] = useState('')
  const [thread, setThread] = useState<KefuChat | null>(null)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState('')
  const load = useCallback(async (action = 'snapshot', payload?: unknown) => {
    if (!w.api.shopRoles || !w.selected) return null
    return await w.api.shopRoles.panel(w.selected, action, payload) as KefuSnapshot & { conversation?: KefuChat; message?: string }
  }, [w.api, w.selected])
  useEffect(() => {
    let live = true
    setOpenId('')
    setThread(null)
    setError('')
    setNote('')
    const cached = w.selected ? readCached(w.selected) : null
    if (cached) setSnap(cached)
    void load('refresh').then(data => {
      if (!live || !data?.chats || !w.selected) return
      setError('')
      setSnap(data)
      writeCached(w.selected, data)
    }).catch(reason => { if (live) setError(errorText(reason)) })
    const unsub = w.api.onEvent(event => {
      if (event.type === 'shop-role-update' && event.sessionId === w.selected)
        void load().then(data => {
          if (!live || !data?.chats || !w.selected) return
          setError('')
          setSnap(data)
          writeCached(w.selected, data)
        }).catch(() => {})
    })
    return () => { live = false; unsub() }
  }, [load, w.api, w.selected])
  async function run(action: string, payload: unknown, busyId: string) {
    setBusy(busyId)
    setError('')
    try {
      const data = await load(action, payload)
      if (data?.chats) {
        setSnap(data)
        if (w.selected) writeCached(w.selected, data)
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
  const chats = snap.chats || []
  return <div className="panel-scroll orders">
    <h2 className="panel-heading"><MessagesSquare />最近聊天
      <IconButton label="刷新消息" disabled={!!busy} onClick={() => void run('refresh', undefined, 'refresh')}><RefreshCw /></IconButton>
    </h2>
    {w.shop && <small>{label(w.shop)}</small>}
    {snap.warning && <p className="order-warning">{snap.warning}</p>}
    {error && <p className="error" role="alert">{error}</p>}
    {note && <p role="status"><small>{note}</small></p>}
    {snap.cards?.map(card => <KefuCard key={card.messageId} card={card} rehearsal={snap.rehearsal} busy={!!busy} drafting={busy === `redraft:${card.messageId}`}
      onAgree={text => void run('agree', { conversationId: card.conversationId, messageId: card.messageId, text, agreed: true }, card.messageId)}
      onRedraft={style => void run('redraft', { conversationId: card.conversationId, messageId: card.messageId, style }, `redraft:${card.messageId}`)}
      onDismiss={() => void run('dismiss', { conversationId: card.conversationId, messageId: card.messageId }, card.messageId)} />)}
    {chats.map(chat => {
      const full = (thread?.conversationId === chat.conversationId ? thread.messages : chat.messages) || []
      const shown = full.slice(-3)
      return <div key={chat.conversationId}>
      <button type="button" className="panel-row" aria-current={openId === chat.conversationId} aria-label={`查看 ${chat.buyerName} 的聊天`}
        onClick={() => void open(chat)}>
        <span>{chat.buyerName}{chat.unread ? ' · 未读' : ''}{chat.replied ? ' · 已回复' : ''}
          {(chat.tags || []).map(tag => <i key={tag} style={{ fontStyle: 'normal', fontSize: 10, marginLeft: 6, padding: '0 4px', border: '1px solid var(--line)', borderRadius: 4 }}>{tag}</i>)}
          <small style={{ display: 'block', color: 'var(--muted)' }}>{(chat.previewZh ? [chat.previewZh, whenLabel(chat)] : [chat.preview, chat.translationState === 'failed' ? '翻译失败' : '翻译中', whenLabel(chat)]).filter(Boolean).join(' · ')}</small>
        </span>
      </button>
      {openId === chat.conversationId && <div className="order-record" aria-label={`${chat.buyerName} 的记录`}>
        {shown.map(message =>
          <p key={message.id}><small>{speaker(message.from)}{(message.timeLabel || when(message.at)) ? ` · ${message.timeLabel || when(message.at)}` : ''}</small>{message.text}<small>{message.zh ? `中文：${message.zh}` : message.translationState === 'failed' ? '翻译失败' : '翻译中'}</small></p>)}
        {!shown.length && <p className="empty-small">这条聊天还没有读到正文</p>}
      </div>}
    </div>
    })}
    {!chats.length && !snap.cards?.length && <p className="empty-small">暂无买家聊天记录</p>}
  </div>
}
