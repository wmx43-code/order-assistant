import { useState, type ComponentType, type ReactNode } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  Image as ImageIcon,
  Layers3,
  Loader2,
  Sparkles,
  Wrench,
  XCircle,
} from 'lucide-react'
import type { ChatLine, Workbench } from './useWorkbench'
import type { ImagePreview } from './Cards'
import { BatchChecks, RichCard } from './Cards'
import { Review } from './Review'
import type { OrderBox, OrderBoxStatus, PrepEntry, TurnGroup } from './chatGroups'

type RenderMessageFn = (row: ChatLine) => ReactNode

function StatusIcon({ status }: { status: OrderBoxStatus }) {
  if (status === 'running') return <Loader2 className="order-box-icon running" aria-hidden="true" />
  if (status === 'failed') return <XCircle className="order-box-icon failed" aria-hidden="true" />
  if (status === 'waiting') return <AlertCircle className="order-box-icon waiting" aria-hidden="true" />
  return <CheckCircle2 className="order-box-icon ready" aria-hidden="true" />
}

function PrepBox({
  items,
  active,
  w,
  fill,
  zoom,
  Markdown,
}: {
  items: PrepEntry[]
  active: boolean
  w: Workbench
  fill: (text: string) => void
  zoom: (image: ImagePreview) => void
  Markdown: ComponentType<{ text: string }>
}) {
  const [open, setOpen] = useState(false)
  if (!items.length) return null
  const last = items[items.length - 1]
  const liveLabel =
    last.kind === 'text'
      ? last.text.replace(/\s+/g, ' ').slice(0, 46)
      : `调用 ${last.row.work?.name || '工具'}`
  return (
    <div className={`activity-fold prep-fold${open ? ' open' : ''}`}>
      <button
        type="button"
        className="activity-fold-head"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {active ? (
          <Loader2 className="order-box-icon running" aria-hidden="true" />
        ) : (
          <Wrench className="activity-fold-icon" aria-hidden="true" />
        )}
        <span className="activity-fold-title">{active ? liveLabel : '前置准备'}</span>
        <span className="activity-fold-meta">{items.length} 项</span>
        <ChevronRight className="activity-fold-chevron" aria-hidden="true" />
      </button>
      {open && (
        <div className="activity-fold-body">
          {items.map((item) =>
            item.kind === 'text' ? (
              <div key={item.id} className="activity-note">
                <Markdown text={item.text} />
              </div>
            ) : (
              <RichCard key={item.id} row={item.row} w={w} fill={fill} zoom={zoom} />
            ),
          )}
        </div>
      )}
    </div>
  )
}

type QuickAction = {
  label: string
  shortLabel?: string
  primary?: boolean
  reply?: string
  fill?: string
}

function actionsForOrder(box: OrderBox): QuickAction[] {
  const id = box.orderId
  switch (box.pendingAction) {
    case 'inscription':
      return [
        { label: '按候选出图', shortLabel: '按候选出图', primary: true, reply: `#${id} 按候选出图` },
        { label: '修改刻字', fill: `#${id} Font  Design  刻字：` },
      ]
    case 'process':
      return [
        { label: '确认雕刻', shortLabel: '雕刻', primary: true, reply: `#${id} 雕刻` },
        { label: '确认水晶标', shortLabel: '水晶标', reply: `#${id} 水晶标` },
        { label: '其他工艺', fill: `#${id} ` },
      ]
    case 'retry':
      return [{ label: '重试此单', shortLabel: '重试', primary: true, reply: `#${id} 重试` }]
    case 'sample':
      return [
        { label: '通过并保存 JPG', shortLabel: '保存 JPG', primary: true, reply: `#${id} 同意保存 JPG` },
        { label: '填写修改意见', fill: `#${id} ` },
      ]
    case 'ship':
      return [
        { label: '确认申请运单号', shortLabel: '申请运单号', primary: true, reply: `#${id} 申请运单号` },
        { label: '重新核对', reply: `#${id} 重新核对` },
      ]
    case 'missing-style':
      return [{ label: '已补素材，重试', shortLabel: '已补素材，重试', primary: true, reply: `#${id} 已补素材，重试` }]
    case 'retry-canva':
      return [{ label:'重新读取素材', primary:true, reply:`#${id} 重新出图` }]
    case 'verify-canva':
      return [{ label:'验证后重试', primary:true, reply:`#${id} 重新出图` }]
    case 'recheck':
      return [{ label:'重新核对', primary:true, reply:`#${id} 重新核对` }]
    case 'retry-jpg':
      return [{ label: '重试保存 JPG', shortLabel: '重试保存 JPG', primary: true, reply: `#${id} 重试保存 JPG` }]
    case 'failed':
      return [{ label: '重新出图', shortLabel: '重试', reply: `#${id} 重新出图` }]
    default:
      return []
  }
}

function replyPlaceholderForOrder(box: OrderBox): string {
  switch (box.pendingAction) {
    case 'inscription':
      return `直接回复 #${box.orderId} 的字体、图案或刻字说明（回车发送）…`
    case 'process':
      return `直接回复 #${box.orderId} 的实际工艺（回车发送）…`
    case 'sample':
      return `直接回复 #${box.orderId} 的改图意见（回车发送）…`
    case 'ship':
      return `直接回复 #${box.orderId} 的核对或发货意见（回车发送）…`
    default:
      return `直接回复 #${box.orderId}（回车发送）…`
  }
}

function OrderBoxCard({
  box,
  open,
  canAct,
  showReply,
  onToggle,
  w,
  fill,
  zoom,
  Markdown,
}: {
  box: OrderBox
  open: boolean
  canAct: boolean
  showReply: boolean
  onToggle: () => void
  w: Workbench
  fill: (text: string) => void
  zoom: (image: ImagePreview) => void
  Markdown: ComponentType<{ text: string }>
}) {
  const [replyText, setReplyText] = useState('')
  const actions = showReply ? actionsForOrder(box) : []
  const headerActions = canAct ? actions.filter((a) => a.shortLabel) : []
  const needsInlineReply = showReply && Boolean(box.pendingAction && !['failed', 'missing-style', 'retry-jpg','retry-canva','verify-canva'].includes(box.pendingAction))

  function runAction(action: QuickAction) {
    if (!canAct) return
    if (action.reply) void w.sendOrQueue(action.reply).catch(w.report)
    else if (action.fill) fill(action.fill)
  }

  function submitInlineReply() {
    const trimmed = replyText.trim()
    if (!trimmed || !canAct) return
    const hasId = new RegExp(`\\b${box.orderId}\\b`).test(trimmed)
    const message = hasId ? trimmed : `#${box.orderId} ${trimmed}`
    setReplyText('')
    void w.sendOrQueue(message).catch(w.report)
  }

  const isQueued = (reply?: string) => Boolean(reply && w.queuedReplies.includes(reply))

  return (
    <section
      className={`order-fold status-${box.status}${open ? ' open' : ''}`}
      aria-label={`订单 #${box.orderId}`}
    >
      <div className="order-fold-head-wrap">
        <button
          type="button"
          className="order-fold-head"
          aria-expanded={open}
          onClick={onToggle}
        >
          <StatusIcon status={box.status} />
          <span className="order-fold-id">#{box.orderId}</span>
          {box.workerLabel && <span className="order-fold-worker">{box.workerLabel}</span>}
          {box.sku && <span className="order-fold-sku">{box.sku}</span>}
          <span className="order-fold-summary">{box.statusText}</span>
          {box.previewCount > 0 && (
            <span className="order-fold-chip" title="已生成预览图数量">
              <ImageIcon aria-hidden="true" />
              {box.previewCount}
            </span>
          )}
          <span className="order-fold-count">{box.entries.length} 条</span>
          <ChevronRight className="activity-fold-chevron" aria-hidden="true" />
        </button>
        {headerActions.length > 0 && (
          <div className="order-fold-head-actions">
            {headerActions.map((action) => {
              const queued = isQueued(action.reply)
              return (
                <button
                  key={action.label}
                  type="button"
                  disabled={queued}
                  className={`order-inline-btn${action.primary ? ' primary' : ''}`}
                  onClick={() => runAction(action)}
                >
                  {queued ? '已排队' : action.shortLabel}
                </button>
              )
            })}
          </div>
        )}
      </div>
      {open && (
        <div className="order-fold-body">
          {!box.entries.length ? (
            <div className="order-fold-progress">排队等待处理…</div>
          ) : (
            box.entries.map((entry) => {
              if (entry.kind === 'progress') {
                return (
                  <div key={entry.id} className="order-fold-progress">
                    {entry.text}
                  </div>
                )
              }
              if (entry.kind === 'card') {
                return (
                  <div key={entry.id} className="order-fold-card">
                    <RichCard row={entry.row} w={w} fill={fill} zoom={zoom} />
                  </div>
                )
              }
              return (
                <div key={entry.id} className={`order-fold-detail tone-${entry.tone || 'normal'}`}>
                  <Markdown text={entry.text} />
                  {entry.text.includes('申请前核对（ADS vs 店小秘）') && (
                    <BatchChecks text={entry.text} />
                  )}
                </div>
              )
            })
          )}
          {needsInlineReply && (
            <form
              className="order-fold-reply"
              onSubmit={(e) => {
                e.preventDefault()
                submitInlineReply()
              }}
            >
              <input
                type="text"
                className="order-fold-reply-input"
                value={replyText}
                placeholder={replyPlaceholderForOrder(box)}
                onChange={(e) => setReplyText(e.target.value)}
                aria-label={`回复订单 #${box.orderId}`}
              />
              <button
                type="submit"
                className="order-inline-btn primary"
                disabled={!canAct || !replyText.trim()}
                title={w.working ? '当前有指令执行中，点击后自动排队发送' : '直接发送针对该订单的回复'}
              >
                {w.working ? '排队发送' : '发送回复'}
              </button>
              {actions
                .filter((a) => a.reply)
                .map((action) => {
                  const queued = isQueued(action.reply)
                  return (
                    <button
                      key={action.label}
                      type="button"
                      disabled={!canAct || queued}
                      className={`order-inline-btn${action.primary ? ' primary' : ''}`}
                      onClick={() => runAction(action)}
                    >
                      {queued ? '已排队' : action.label}
                    </button>
                  )
                })}
            </form>
          )}
          {!needsInlineReply && actions.length > 0 && (
            <div className="order-fold-actions">
              {actions.map((action) => {
                const queued = isQueued(action.reply)
                return (
                  <button
                    key={action.label}
                    type="button"
                    disabled={!canAct || queued}
                    className={`order-inline-btn${action.primary ? ' primary' : ''}`}
                    onClick={() => runAction(action)}
                  >
                    {queued ? '已排队' : action.label}
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}
    </section>
  )
}

export function OrderTurnView({
  turn,
  activeOrderIds,
  title,
  w,
  fill,
  zoom,
  Markdown,
  renderRow,
}: {
  turn: Extract<TurnGroup, { kind: 'turn' }>
  activeOrderIds?: Set<string>
  title: string
  w: Workbench
  fill: (text: string) => void
  zoom: (image: ImagePreview) => void
  Markdown: ComponentType<{ text: string }>
  renderRow: RenderMessageFn
}) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const counts = {
    running: turn.orders.filter((o) => o.status === 'running').length,
    ready: turn.orders.filter((o) => o.status === 'ready' || o.status === 'done').length,
    waiting: turn.orders.filter((o) => o.status === 'waiting').length,
    failed: turn.orders.filter((o) => o.status === 'failed').length,
  }
  const orderIsLive = (orderId: string) =>
    !!w.historyReady && !w.active?.orderReview?.stopped && (activeOrderIds ? activeOrderIds.has(orderId) : turn.isLatest)
  const isBoxOpen = (box: OrderBox) =>
    Object.hasOwn(expanded, box.orderId)
      ? !!expanded[box.orderId]
      : orderIsLive(box.orderId) && (box.status === 'waiting' || box.pendingAction === 'ship')
  const inscriptionIds = turn.orders.filter((o) => orderIsLive(o.orderId) && o.pendingAction === 'inscription').map((o) => o.orderId)
  const sampleIds = turn.orders.filter((o) => orderIsLive(o.orderId) && o.pendingAction === 'sample').map((o) => o.orderId)
  const shipIds = turn.orders.filter((o) => orderIsLive(o.orderId) && o.pendingAction === 'ship').map((o) => o.orderId)
  const failedIds = turn.orders.filter((o) => orderIsLive(o.orderId) && o.pendingAction === 'failed').map((o) => o.orderId)
  const allOpen = turn.orders.length > 0 && turn.orders.every((o) => isBoxOpen(o))

  function toggleAll() {
    const next = !allOpen
    const map: Record<string, boolean> = {}
    for (const o of turn.orders) map[o.orderId] = next
    setExpanded(map)
  }

  return (
    <div className="order-turn">
      <div className="order-turn-header">
        <div className="speaker">
          <Sparkles />
          {title}
        </div>
        <div className="order-turn-stats">
          <span className="order-stat-total">
            <Layers3 aria-hidden="true" />
            共 {turn.orders.length} 单
          </span>
          {counts.running > 0 && <span className="order-stat pill-running">处理中 {counts.running}</span>}
          {counts.ready > 0 && <span className="order-stat pill-ready">完成 {counts.ready}</span>}
          {counts.waiting > 0 && <span className="order-stat pill-waiting">待处理 {counts.waiting}</span>}
          {counts.failed > 0 && <span className="order-stat pill-failed">失败 {counts.failed}</span>}
          {inscriptionIds.length >= 2 && (
            <button
              type="button"
              className="order-inline-btn primary"
              onClick={() => void w.sendOrQueue(`${inscriptionIds.map((id) => `#${id}`).join('、')} 按候选出图`).catch(w.report)}
            >
              全部按候选出图 ({inscriptionIds.length})
            </button>
          )}
          {sampleIds.length >= 2 && (
            <button
              type="button"
              className="order-inline-btn primary"
              onClick={() => void w.sendOrQueue(`${sampleIds.map((id) => `#${id}`).join('、')} 同意保存 JPG`).catch(w.report)}
            >
              全部保存 JPG ({sampleIds.length})
            </button>
          )}
          {shipIds.length >= 2 && (
            <button
              type="button"
              className="order-inline-btn primary"
              onClick={() => void w.sendOrQueue(`${shipIds.map((id) => `#${id}`).join('、')} 申请运单号`).catch(w.report)}
            >
              全部申请运单号 ({shipIds.length})
            </button>
          )}
          {failedIds.length >= 2 && (
            <button
              type="button"
              className="order-inline-btn"
              onClick={() => void w.sendOrQueue(`${failedIds.map((id) => `#${id}`).join('、')} 重新出图`).catch(w.report)}
            >
              重试失败单 ({failedIds.length})
            </button>
          )}
          {turn.orders.length > 1 && (
            <button type="button" className="order-toggle-all" onClick={toggleAll}>
              {allOpen ? '全部收起' : '全部展开'}
            </button>
          )}
        </div>
      </div>

      <PrepBox
        items={turn.prep}
        active={turn.active && turn.orders.every((o) => o.entries.length === 0)}
        w={w}
        fill={fill}
        zoom={zoom}
        Markdown={Markdown}
      />

      <div className="order-fold-list">
        {turn.orders.map((box) => {
          const open = isBoxOpen(box)
          const boxLive = orderIsLive(box.orderId)
          return (
            <OrderBoxCard
              key={box.orderId}
              box={box}
              open={open}
              canAct={boxLive}
              showReply={boxLive}
              onToggle={() => setExpanded((old) => ({ ...old, [box.orderId]: !open }))}
              w={w}
              fill={fill}
              zoom={zoom}
              Markdown={Markdown}
            />
          )
        })}
      </div>

      {turn.interactive.map((row) =>
        row.review ? (
          <Review key={row.id} state={row.review} w={w} />
        ) : (
          <RichCard key={row.id} row={row} w={w} fill={fill} zoom={zoom} />
        ),
      )}

      {turn.summary.map((row) => renderRow(row))}
    </div>
  )
}

export function ActivityTurnView({
  turn,
  w,
  fill,
  zoom,
  Markdown,
  renderRow,
}: {
  turn: Extract<TurnGroup, { kind: 'turn' }>
  w: Workbench
  fill: (text: string) => void
  zoom: (image: ImagePreview) => void
  Markdown: ComponentType<{ text: string }>
  renderRow: RenderMessageFn
}) {
  const [open, setOpen] = useState(false)
  const toolCount = turn.activityItems.filter((i) => i.kind === 'card').length
  const label = turn.active
    ? turn.activityLiveText || '正在处理中…'
    : `处理过程 · 已执行 ${toolCount} 个步骤`

  return (
    <div className="activity-turn">
      <div className={`activity-fold${open ? ' open' : ''}`}>
        <button
          type="button"
          className="activity-fold-head"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {turn.active ? (
            <Loader2 className="order-box-icon running" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="order-box-icon ready" aria-hidden="true" />
          )}
          <span className="activity-fold-title">{label}</span>
          <span className="activity-fold-meta">{turn.activityItems.length} 项</span>
          <ChevronRight className="activity-fold-chevron" aria-hidden="true" />
        </button>
        {open && (
          <div className="activity-fold-body">
            {turn.activityItems.map((item) =>
              item.kind === 'text' ? (
                <div key={item.id} className="activity-note">
                  <Markdown text={item.text} />
                </div>
              ) : (
                <RichCard key={item.id} row={item.row} w={w} fill={fill} zoom={zoom} />
              ),
            )}
          </div>
        )}
      </div>

      {turn.interactive.map((row) =>
        row.review ? (
          <Review key={row.id} state={row.review} w={w} />
        ) : (
          <RichCard key={row.id} row={row} w={w} fill={fill} zoom={zoom} />
        ),
      )}

      {turn.summary.map((row) => renderRow(row))}
    </div>
  )
}
