import { useEffect, useRef, useState } from 'react'
import { MessageSquareReply } from 'lucide-react'

export type KefuMessage = { id: string; from: string; text: string; zh?: string; at?: number | null; timeLabel?: string; translationState?: string }
export type KefuChat = {
  conversationId: string
  buyerName: string
  preview: string
  previewZh?: string
  timeLabel?: string
  tags?: string[]
  updatedAt?: number | null
  unread?: boolean
  replied?: boolean
  translationState?: string
  messages: KefuMessage[]
}
export type KefuReplyCard = {
  conversationId: string
  messageId: string
  buyerName: string
  original: string
  translation: string
  translationComplete?: boolean
  translationState?: string
  draft: string
  draftZh: string
  replyStyle?: ReplyStyle
  draftRevision?: number
  autoNotice?: string
  autoChecking?: boolean
  screenshot?: string | null
  status: 'pending' | 'unconfirmed' | 'stale' | 'sent' | string
}
export const REPLY_STYLES = [
  { id: 'warm', label: '温暖亲切' },
  { id: 'concise', label: '专业简洁' },
  { id: 'lively', label: '热情活泼' },
  { id: 'formal', label: '正式礼貌' },
] as const
export type ReplyStyle = typeof REPLY_STYLES[number]['id']
export type KefuSnapshot = {
  rehearsal?: boolean
  adsConnected?: boolean
  warning?: string | null
  chats: KefuChat[]
  cards: KefuReplyCard[]
}

function shot(src?: string | null) {
  return src && /^data:image\/(?:png|jpeg);base64,[a-z0-9+/=]+$/i.test(src) ? src : ''
}

function cardLabel(status: string) {
  if (status === 'sent') return '已发送'
  if (status === 'unconfirmed') return '已提交，回读未确认'
  if (status === 'stale') return '需要重新确认'
  return '新消息'
}

export function KefuCard({
  card, rehearsal, adsConnected = true, busy, drafting, compact = false, onAgree, onRedraft, onDismiss,
}: {
  card: KefuReplyCard
  rehearsal?: boolean
  adsConnected?: boolean
  busy: boolean
  drafting: boolean
  compact?: boolean
  onAgree: (text: string) => void
  onRedraft: (style?: ReplyStyle) => void
  onDismiss: () => void
}) {
  const { draft, draftRevision } = card
  const [text, setText] = useState(draft)
  const previous = useRef({ draft, draftRevision })
  useEffect(() => {
    const before = previous.current
    previous.current = { draft, draftRevision }
    setText(value => before.draftRevision !== draftRevision || value === before.draft ? draft : value)
  }, [draft, draftRevision])
  const style = card.replyStyle ?? 'warm'
  const edited = text.trim() !== card.draft.trim()
  const locked = busy || card.autoChecking || card.status !== 'pending'
  const image = shot(card.screenshot)
  return <section className="review-card" aria-label={`${card.buyerName} 的待回复消息`}>
    <header className="review-heading"><MessageSquareReply /><div>
      <h3>{card.buyerName}</h3>
      <small>{compact ? `AI 建议回复 · ${cardLabel(card.status)}` : cardLabel(card.status)}</small>
    </div></header>
    {!compact && (image ? <img alt="买家消息截图" src={image} style={{ width: '100%', maxHeight: 220, objectFit: 'contain', objectPosition: 'top', borderRadius: 8, border: '1px solid var(--line)', background: 'var(--sidebar)' }} />
      : <p className="empty-small">暂无截图</p>)}
    {!compact && <p><small>买家原文</small>{card.original}</p>}
    {!compact && <p><small>中文翻译</small>{card.translation || (card.translationState === 'failed' ? '翻译失败' : '翻译中')}</p>}
    {!compact && card.translationState === 'failed' && <p className="order-warning">没能译成中文，请对照原文。</p>}
    <small>语言风格</small>
    <div role="group" aria-label="语言风格" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
      {REPLY_STYLES.map(item => <button key={item.id} type="button" className={style === item.id ? 'primary' : 'secondary'}
        aria-pressed={style === item.id} disabled={locked}
        onClick={() => { if (style !== item.id) onRedraft(item.id) }}>{item.label}</button>)}
    </div>
    {drafting && <small role="status">正在重新拟稿…</small>}
    <label style={{ display: 'grid', gap: 6 }}>
      <small>拟回复（按买家原文语言，可修改）</small>
      <textarea aria-label="拟回复" rows={6} value={text} disabled={locked}
        placeholder="暂无拟回复，可重新拟稿或手动填写"
        style={{ width: '100%', minHeight: 72, padding: 8, border: '1px solid var(--line)', borderRadius: 6, background: 'var(--background)', color: 'var(--foreground)' }}
        onChange={event => setText(event.target.value)} />
    </label>
    <small style={{ whiteSpace: 'pre-line' }}>{edited ? '原稿的中文意思' : '拟回复的中文意思'}{'\n'}{card.draftZh || '暂无'}</small>
    {card.autoNotice && <small>{card.autoNotice}</small>}
    {card.autoChecking && <small role="status">正在核对自动回复条件…</small>}
    {rehearsal && <p className="order-warning">当前是演练，点同意也不会向 Etsy 发送。</p>}
    {!adsConnected && card.status === 'pending' && <p className="order-warning">当前未连接到 AdsPower（或未打开本店窗口），暂不可发送回复。</p>}
    {card.status === 'unconfirmed' && <p className="order-warning">回读没有看到这句回复。请到 Etsy 核对，不要重复发送。</p>}
    {card.status === 'stale' && <p className="order-warning">这席聊天有变化，没有发送。请重新确认后再回复。</p>}
    {card.status === 'sent' && <p role="status">已发送，并在聊天记录里回读到这句回复。</p>}
    <footer className="order-approval">
      {card.status === 'pending' && (
        <button
          type="button"
          className="primary"
          disabled={locked || !text.trim() || !adsConnected}
          title={!adsConnected ? '请先在 AdsPower 打开本店窗口后再发送' : undefined}
          onClick={() => onAgree(text)}
        >
          同意并发送
        </button>
      )}
      {card.status === 'pending' && <button type="button" className="secondary" disabled={locked} onClick={() => onRedraft()}>重新拟稿</button>}
      <button type="button" className="secondary" disabled={busy} onClick={onDismiss}>{card.status === 'pending' ? '忽略' : '关闭提示'}</button>
    </footer>
  </section>
}
