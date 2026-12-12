import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Bot, Trash2 } from 'lucide-react'
import type { ChatLine, Workbench } from './useWorkbench'
import type { Session } from './api'
import './renderers.js'

export type ImagePreview = { src: string; title: string; subtitle?: string }
export type CardRenderers = {
  renderToolCard(part: object, options: object): HTMLElement
  renderPermissionCard(part: object, options: object): HTMLElement
}
export function workspaceRelative(raw: string, root: string, folder = ''): string | null {
  const normalize = (s: string) => s.trim().replaceAll('\\', '/').replace(/\/+$/, '')
  let path = normalize(raw),
    base = normalize(root)
  if (base && path.toLowerCase() === base.toLowerCase()) return ''
  if (base && path.toLowerCase().startsWith(base.toLowerCase() + '/'))
    path = path.slice(base.length + 1)
  else {
    path = path.replace(/^\.\//, '')
    if (folder && path !== folder && !path.startsWith(folder + '/')) path = folder + '/' + path
  }
  if (
    path.startsWith('/') ||
    path.includes(':') ||
    path.split('/').some((p) => p === '..' || p === '.' || !p)
  )
    return null
  return path
}
function record(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {}
}
export function approval(rows: ChatLine[], session?: Session) {
  const review = session?.orderReview
  if (review?.stage === 'done') return
  const lastUser = rows.findLastIndex((r) => r.role === 'user')
  const turn = rows.slice(lastUser + 1)
  const step = turn.findLast((r) => r.work?.name === 'order_action_step' && r.work.ok)?.work
  const data = record(step?.data)
  if (data.stage === 'done' || data.stage === 'shipment-check' || data.logisticsError) return
  const stage = review?.stage || data.stage
  const question = turn
    .filter((r) => r.role === 'assistant')
    .map((r) => r.text || '')
    .join('\n')
  const started = rows.findLast(
    (r) =>
      r.role === 'user' &&
      /^开始(?:批量)?(?:审核|申请运单号|出图)(?:流程)?，订单 [\d、]+。$/.test(r.text || ''),
  )
  if (!review && !step && !started) return
  if (
    !review &&
    (!turn.length ||
      turn.some((r) => r.error) ||
      /(?:已停止本批次操作|已审核 \d+ 单。|已申请运单号 \d+ 单。)/.test(question))
  )
    return
  if (stage === 'listingApproval') return { title: '确认商品图', reply: '同意查找 Canva 样例' }
  if (stage === 'exampleApproval') return { title: '确认制作样例', reply: '同意样例' }
  if (stage === 'sample' || stage === 'samples' || /是否通过[^？\n]*保存\s*(?:JPG|水晶标)/.test(question)) {
    const item = record(data.item)
    const crystal = item.category === 'crystal-label' || /保存[^？\n]*水晶标 PNG\/TIF/.test(question)
    return crystal ? { title: '确认样品并保存出图文件', reply: '同意保存出图文件' } : { title: '确认出图并保存 JPG', reply: '同意保存 JPG' }
  }
  if (stage === 'final' || /是否[^？\n]*(?:审核|申请运单号)/.test(question)) {
    const audit = review
      ? review.action === 'audit'
      : /审核/.test(
          String(data.message || question)
            .split('\n')
            .at(-1) || '',
        ) || !!started?.text?.includes('审核')
    if (!audit && data.stage === 'final' && !Array.isArray(record(data.logistics).packages)) return
    const logistics = !audit && typeof data.logisticsLabel === 'string' ? data.logisticsLabel : ''
    return audit
      ? { title: '确认审核', reply: '确认审核' }
      : { title: '确认申请运单号', reply: '确认申请运单号', ...(logistics ? { logistics } : {}) }
  }
}
export function PreShipTable({
  orderId,
  matched,
  mismatches,
  unchecked = [],
  timestamp,
}: {
  orderId: string
  matched: unknown[]
  mismatches: unknown[]
  unchecked?: unknown[]
  timestamp?: string
}) {
  return (
    <div className="pre-check">
      <strong>#{orderId} 申请前核对</strong>
      {timestamp && <small>Etsy 快照时间 {timestamp}</small>}
      <table>
        <thead>
          <tr>
            <th>字段</th>
            <th>Etsy</th>
            <th>店小秘</th>
          </tr>
        </thead>
        <tbody>
          {matched.map((key, i) => (
            <tr key={'m' + i}>
              <td>{String(key)}</td>
              <td colSpan={2}>一致</td>
            </tr>
          ))}
          {mismatches.map((v, i) => {
            const r = record(v)
            return (
              <tr key={'d' + i}>
                <td>{String(r.field)}</td>
                <td>{String(r.etsy)}</td>
                <td>{String(r.dxm)}</td>
              </tr>
            )
          })}
          {unchecked.map((field, i) => (
            <tr key={'u' + i} className="text-[light-dark(#92400e,#fcd34d)]">
              <td>{String(field)}</td>
              <td colSpan={2}>未核对：缺少核对所需的 Etsy 数据</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
// The batch engine currently sends formatPreShipSummary as text; keep the original message too.
export function BatchChecks({ text, timestamp }: { text: string; timestamp?: string }) {
  return Array.from(
    text.matchAll(
      /#(\d+) 申请前核对（ADS vs 店小秘）：\n- 一致项：([^\n]*)\n- 不一致项：([\s\S]*?)(?=\n\n|$)/g,
    ),
    ([, id, matches, differences]) => {
      const matched = matches === '无' ? [] : matches.split('、')
      const mismatches =
        differences === '无'
          ? []
          : Array.from(
              differences.matchAll(
                /(?:^|；)([^（]+)（ADS: ([\s\S]*?) ｜ 店小秘: ([\s\S]*?)）(?=；|$)/g,
              ),
              ([, field, etsy, dxm]) => ({ field, etsy, dxm }),
            )
      if (differences !== '无' && !mismatches.length) return null
      return (
        <PreShipTable
          key={id}
          orderId={id}
          matched={matched}
          mismatches={mismatches}
          timestamp={timestamp}
        />
      )
    },
  )
}
type DispatchedTask = {
  sessionId: string
  title: string
  workerLabel: string
  cliName: string
  scope: string
  orderIds: string[]
  waveIndex?: number
}

function TaskDispatchCard({
  tasks,
  totalOrders,
  w,
}: {
  tasks: DispatchedTask[]
  totalOrders: number
  w: Workbench
}) {
  const [deleting, setDeleting] = useState<string>('')
  async function deleteTask(sessionId: string) {
    if (!w.api.deleteSession || deleting) return
    setDeleting(sessionId)
    try {
      await w.api.deleteSession(sessionId)
      await w.refresh()
    } catch (e) {
      w.report(e)
    } finally {
      setDeleting('')
    }
  }
  return (
    <section className="task-dispatch-card" aria-label="已分配的任务子智能体">
      <header className="task-dispatch-head">
        <Bot aria-hidden="true" />
        <strong>已开启 {tasks.length} 个独立任务子智能体</strong>
        <span>共 {totalOrders} 单 · 各自独立对话与操作</span>
      </header>
      <div className="task-dispatch-list">
        {tasks.map((task) => {
          const live = w.sessions.find((s) => s.id === task.sessionId)
          const busy = live ? w.sessionBusy(live) : false
          const status = busy ? 'running' : (live?.taskMeta?.status || (live ? 'done' : 'removed'))
          const statusText = !live
            ? '已删除'
            : busy
              ? '工作中'
              : (live.taskMeta?.statusText || '空闲')
          const dotClass =
            status === 'failed'
              ? 'red'
              : status === 'running' || status === 'waiting' || status === 'queued'
                ? 'amber'
                : status === 'removed'
                  ? 'muted'
                  : 'green'
          return (
            <div key={task.sessionId} className="task-dispatch-row">
              <div className="task-dispatch-info">
                <div className="task-dispatch-top">
                  <i className={`dot ${dotClass}`} />
                  <strong className="task-dispatch-title">{task.title}</strong>
                  <span className="order-fold-worker">
                    {task.workerLabel} · {task.cliName}
                  </span>
                  <span className={`task-dispatch-status status-${status}`}>{statusText}</span>
                </div>
                <div className="task-dispatch-sub">
                  {task.scope} · {task.orderIds.map((id) => `#${id}`).join('、')}
                </div>
              </div>
              <div className="task-dispatch-actions">
                <button
                  type="button"
                  className="order-inline-btn primary"
                  disabled={!live}
                  onClick={() => live && (w.managerHome ? w.openManaged(live.id) : w.select(live.id))}
                >
                  进入对话
                  <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                {live && w.api.deleteSession && (
                  <button
                    type="button"
                    className="order-inline-btn danger"
                    title="删除该任务子智能体"
                    disabled={deleting === live.id}
                    onClick={() => void deleteTask(live.id)}
                  >
                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    删除
                  </button>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}

export function RichCard({
  row,
  w,
  fill,
  zoom,
}: {
  row: ChatLine
  w: Workbench
  fill: (text: string) => void
  zoom: (image: ImagePreview) => void
}) {
  const target = useRef<HTMLDivElement>(null),
    actions = useRef({ w, fill, zoom })
  actions.current = { w, fill, zoom }
  const toggles = useRef<Record<string, unknown>>({})
  const data = record(row.work?.data),
    check = record(data.preShip)
  const isTaskDispatch =
    (row.work?.name === 'task_dispatch' || data.kind === 'task-dispatch') &&
    Array.isArray(data.tasks)
  useEffect(() => {
    if (isTaskDispatch) return
    const { renderPermissionCard, renderToolCard } = window.OrderAssistant.ToolRenderers
    function relative(raw: string) {
      const { w } = actions.current
      return workspaceRelative(raw, w.settings.workspaceDir || '', w.shop?.folder)
    }
    const { selected: sessionId, api } = actions.current.w
    let mounted = true
    const options = {
      shop: actions.current.w.shop,
      onFillPrompt: (text: string) => actions.current.fill(text),
      onOpenLightbox: (img: ImagePreview) => {
        if (mounted && actions.current.w.selected === sessionId) actions.current.zoom(img)
      },
      onGeneratedImageAction: api.generatedImageAction
        ? (callId: string, action: 'preview' | 'open' | 'reveal') =>
            api.generatedImageAction!(sessionId, callId, action).catch(actions.current.w.report)
        : undefined,
      onEtsyListingVerification: api.etsyListingVerification
        ? (verificationId: string, action: 'open' | 'retry') =>
            api.etsyListingVerification!(sessionId, verificationId, action)
        : undefined,
      canOpenPath: (p: string) => relative(p) !== null,
      onOpenPath: (p: string) => {
        const path = relative(p)
        if (path !== null)
          void actions.current.w.api.openWorkspacePath(path).catch(actions.current.w.report)
      },
      onRevealPath: (p: string) => {
        const path = relative(p)
        if (path !== null)
          void actions.current.w.api.revealWorkspacePath?.(path).catch(actions.current.w.report)
      },
      onDecide: (id: string, decision: string) => void actions.current.w.decide(id, decision),
    }
    const work = row.work
    const part = work
      ? {
          name: work.name,
          callId: work.id,
          args: work.args,
          data: work.data,
          error: work.error,
          ok: work.ok,
          liveOutput: work.output,
          status: work.ended ? (work.ok === false ? 'error' : 'ok') : 'running',
          ...toggles.current,
        }
      : { ...row.permission }
    const card = work ? renderToolCard(part, options) : renderPermissionCard(part, options)
    if (!work && !actions.current.w.api.decidePermission)
      card.querySelector('.perm-actions')?.remove()
    if (work?.name === 'compare_order') {
      const heading = card.querySelector('.cmp thead th:nth-child(2)')
      if (heading) heading.textContent = 'Etsy（本地快照）'
      const foot = card.querySelector('.cmp-foot')
      if (foot)
        foot.textContent =
          foot.textContent?.replace('ADS 合并列表中的 Etsy 订单卡', '本地 Etsy 快照') || ''
    }
    target.current?.replaceChildren(card)
    return () => {
      mounted = false
      if ('userToggled' in part && part.userToggled)
        toggles.current = { userToggled: true, expanded: 'expanded' in part && part.expanded }
    }
  }, [row, w.shop?.envId, isTaskDispatch])
  if (isTaskDispatch) {
    return (
      <TaskDispatchCard
        tasks={data.tasks as DispatchedTask[]}
        totalOrders={Number(data.totalOrders || 0)}
        w={w}
      />
    )
  }
  const timestamp =
    data.snapshotFetchedAt ||
    (data.source === 'shop-cache' && data.fetchedAt) ||
    record(data.etsy).fetchedAt
  return (
    <section className="rich-card">
      <div ref={target} />
      {!!timestamp && <small>Etsy 快照时间 {String(timestamp)}</small>}
      {Array.isArray(check.matched) && Array.isArray(check.mismatches) && (
        <PreShipTable
          orderId={String(data.orderId || '')}
          matched={check.matched}
          mismatches={check.mismatches}
          unchecked={Array.isArray(check.unchecked) ? check.unchecked : undefined}
          timestamp={String(check.fetchedAt || check.snapshotFetchedAt || '')}
        />
      )}
    </section>
  )
}
export function ImageDialog({ image, close }: { image: ImagePreview; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null),
    [full, setFull] = useState(false)
  useEffect(() => {
    const el = ref.current
    el?.showModal()
    return () => el?.close()
  }, [])
  return (
    <dialog className="proof-dialog" ref={ref} onCancel={close} aria-label="图片预览">
      <header>
        <strong>{image.title}</strong>
        <button onClick={() => setFull(!full)}>{full ? '适应窗口' : '原始尺寸'}</button>
        <button onClick={close}>关闭</button>
      </header>
      <div>
        <img src={image.src} alt={image.title} className={[full && 'original', image.title.endsWith(' · 水晶标生产稿') && 'transparent-proof'].filter(Boolean).join(' ')} />
      </div>
      {image.subtitle && <small>{image.subtitle}</small>}
    </dialog>
  )
}
