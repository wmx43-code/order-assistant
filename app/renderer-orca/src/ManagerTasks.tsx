import { useState } from 'react'
import { ArrowLeft, ChevronDown, ChevronRight, ListChecks, Store } from 'lucide-react'
import { label, type Message, type Session } from './api'
import type { Workbench } from './useWorkbench'

const priority = ['waiting', 'failed', 'running', 'queued', 'idle', 'done']

function taskRow(w: Workbench, s: Session) {
  const shop = label(w.shops.find(shop => shop.envId === s.shop?.envId) || s.shop!)
  const role = w.roles.find(role => role.id === s.shopRole)?.name || s.title
  const meta = s.taskMeta
  const ids = meta?.orderIds?.length ? meta.orderIds : s.managerState?.orders.map(o => o.orderId)
  const orders = ids?.map(id => '#' + id).join('、')
  const title = [shop, role, meta?.workerLabel].filter(Boolean).join(' · ')
  const detail = orders || (s.taskParentId ? s.title : '') || ''
  const permission = w.needsPermission(s.id)
  if (!permission && s.shopRole==='kefu' && !s.taskParentId && s.unread)
    return {id:s.id, title, detail, status:'waiting', statusText:s.unread+' 条待核对'}
  const status = permission ? 'waiting' : s.managerState?.status === 'queued' ? 'queued' :
    w.sessionBusy(s) ? 'running' : s.managerState?.status || meta?.status || 'idle'
  const statusText = permission ? '等待授权' : status === 'running' ? '工作中' :
    s.managerState?.statusText || meta?.statusText || '空闲'
  return {id:s.id, title, detail, status, statusText}
}

function TaskRow({ w, row, open }: { w: Workbench; row: ReturnType<typeof taskRow>; open: (id: string) => void }) {
  const [stopping,setStopping] = useState(false)
  const [confirm,setConfirm] = useState(false)
  const group = w.managed.some(s => s.taskParentId === row.id && s.managerState?.canStop)
  const canStop = group || w.managed.find(s => s.id === row.id)?.managerState?.canStop
  const stopTask = w.api?.manager?.stopTask
  async function stop() {
    if (!stopTask || stopping) return
    if (!confirm) { setConfirm(true); return }
    setStopping(true)
    try {
      const result = await stopTask(w.rootId, row.id, group)
      await w.refresh()
      w.refreshInbox()
      w.setNotice(result.stopped ? '任务已停止，已完成的操作和文件保留。' : '任务已结束。')
    } catch (error) {
      w.setNotice(error instanceof Error ? error.message : String(error))
    } finally {
      setStopping(false)
      setConfirm(false)
    }
  }
  return (
    <div className="managed-task-line">
      <button type="button" className="managed-task-row" onClick={() => open(row.id)}>
        <span>{row.title}{row.detail && <small>{row.detail}</small>}</span>
        <span data-state={row.status}>{row.statusText}</span>
        <ChevronRight />
      </button>
      {canStop && stopTask && <button type="button" className="managed-task-stop" disabled={stopping}
        title={group ? '停止该成员和下属任务，保留已完成的操作和文件' : '结束当前任务并取消未处理的确认卡'}
        onClick={stop} onBlur={() => setConfirm(false)} onKeyDown={e=>{if(e.key==='Escape')setConfirm(false)}}>
        {stopping ? '停止中…' : (confirm ? '确认停止' : '停止') + (group ? '整组' : '')}
      </button>}
    </div>
  )
}

export function ManagerTasks({ w }: { w: Workbench }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const rows = w.managed.map(s => taskRow(w,s)).sort((a,b) => priority.indexOf(a.status) - priority.indexOf(b.status))
  const waiting = rows.filter(r => r.status === 'waiting').length
  const running = rows.filter(r => r.status === 'running' || r.status === 'queued').length
  const failed = rows.filter(r => r.status === 'failed').length
  const current = rows.find(row => row.id === w.selected)
  const visible = rows.filter(r => [r.title,r.detail,r.statusText].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  function choose(id: string) {
    w.openManaged(id)
    setOpen(false)
    setQuery('')
  }
  return (
    <div className="manager-tasks">
      <div className="managed-nav">
        {current && <button type="button" onClick={() => choose('')}><ArrowLeft />返回管家</button>}
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
          <ListChecks />店铺任务
          {waiting > 0 && <b>{waiting} 待处理</b>}
          {running > 0 && <span>{running} 进行中</span>}
          {failed > 0 && <span>{failed} 失败</span>}
          {open ? <ChevronDown /> : <ChevronRight />}
        </button>
      </div>
      {current && <div className="managed-focus">{current.title} {current.detail} · {current.statusText}</div>}
      {open && <>
        <input type="search" value={query} aria-label="搜索店铺任务" placeholder="搜索店铺、角色、订单号或状态"
          onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') setOpen(false) }} />
        <div className="managed-list">
          {visible.map(row => <TaskRow key={row.id} w={w} row={row} open={choose} />)}
          {!visible.length && <p className="empty-small">{query ? '未找到匹配任务' : '暂无所辖店铺成员或任务'}</p>}
        </div>
      </>}
    </div>
  )
}

export function ManagerReceipt({ w, receipt, text }: {
  w: Workbench; receipt: NonNullable<Message['shopReceipt']>; text?: string
}) {
  const parent = w.managed.find(s => s.id === receipt.childId && !s.taskParentId)
  let tasks = receipt.tasks
  // Older versions stored the dispatch payload in the summary as JSON.
  if (!tasks && receipt.summary?.trimStart().startsWith('{')) {
    try {
      const data = JSON.parse(receipt.summary)
      if (data.kind === 'task-dispatch' && data.parentSessionId === receipt.childId && Array.isArray(data.tasks)) tasks = data.tasks
    } catch { /* A regular text receipt. */ }
  }
  if (!tasks?.length) return (
    <button type="button" className="receipt" disabled={!parent} onClick={() => parent && w.openManaged(parent.id)}>
      <Store />{text || receipt.summary || receipt.error}<ChevronRight />
    </button>
  )
  const ids = new Set(tasks.map(t => t?.sessionId))
  const live = parent ? w.managed.filter(s => s.taskParentId === parent.id && ids.has(s.id)) : []
  return (
    <div className="managed-receipt">
      <strong>{parent ? taskRow(w,parent).title : '店铺任务'} · 已分配 {tasks.length} 个任务</strong>
      {live.map(s => <TaskRow key={s.id} w={w} row={taskRow(w,s)} open={w.openManaged} />)}
      {live.length < tasks.length && <small>部分任务已移除或已转交其他管家</small>}
    </div>
  )
}
