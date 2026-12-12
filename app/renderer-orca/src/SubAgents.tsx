import { useEffect, useRef, useState } from 'react'
import { Plus, X } from 'lucide-react'
import { errorText, label, type Session, type Shop } from './api'
import type { Workbench } from './useWorkbench'
import { IconButton } from './Shell'
import { roleIcons } from './roles'

export type RoleDialogTarget = { shop: Shop; remove?: Session }
export function SubAgents({ w, target, close }: { w: Workbench; target: RoleDialogTarget; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const [busy, setBusy] = useState(false), [error, setError] = useState('')
  const { shop, remove } = target
  const current = w.sessions.filter(s => s.shop?.envId === shop.envId && !s.taskParentId)
  const available = w.roles.filter(r => !current.some(s => (s.shopRole ?? 'shipper') === r.id))
  const role = w.roles.find(r => r.id === (remove?.shopRole ?? 'shipper'))
  const title = remove ? `移除${role?.name || '子智能体'}` : '添加子智能体'
  useEffect(() => { const dialog = ref.current; dialog?.showModal(); return () => dialog?.close() }, [])
  async function apply(action: () => Promise<void>) {
    setBusy(true)
    setError('')
    try { await action(); close() } catch (e) { setError(errorText(e)); setBusy(false) }
  }
  return <dialog ref={ref} className="dialog" aria-label={title} onCancel={e => { e.preventDefault(); if (!busy) close() }}>
    <header><h2>{title}</h2><IconButton label="关闭" disabled={busy} onClick={close}><X /></IconButton></header>
    {remove ? <>
      <p>确定从「{label(shop)}」移除{role?.name}？</p>
      {remove.hasHistory && <p className="order-warning">移除后，这位{role?.name}的全部历史对话将被删除。</p>}
      <footer><button autoFocus className="secondary" disabled={busy} onClick={close}>取消</button>
        <button className="primary" disabled={busy || !w.api.deleteSession} onClick={() => void apply(async () => {
          await w.api.deleteSession!(remove.id); await w.refresh()
        })}>确认移除</button></footer>
    </> : <>
      <p>{label(shop)}</p>
      {available.map(r => { const Icon = roleIcons[r.icon]; return <button className="panel-row" key={r.id} disabled={busy}
        aria-label={`添加${r.name}`} onClick={() => void apply(() => w.selectShop(shop, r.id))}>
        <Icon /><span>{r.name}</span><Plus /></button> })}
      {!available.length && <p className="empty-small">已添加所有角色</p>}
    </>}
    {error && <p className="error" role="alert">{error}</p>}
  </dialog>
}
