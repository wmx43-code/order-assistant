import { useEffect, useRef, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import { errorText, label, type Item } from './api'
import type { Workbench } from './useWorkbench'
import { KefuCard } from './KefuCard'
import { DesignCard } from './MeishuCard'

export function ManagerApproval({w,item,discuss}:{
  w: Workbench
  item: Item
  discuss: (text:string)=>void
}) {
  const review=w.api.manager?.review
  const [detail,setDetail]=useState<Awaited<ReturnType<NonNullable<typeof review>>>>()
  const [busy,setBusy]=useState('')
  const [error,setError]=useState('')
  const live=useRef(false)
  const {id,childId}=item
  const managerId=w.rootId
  useEffect(()=>{
    live.current=true
    let current=true
    if (review && childId) {
      void review(managerId,childId,id,'read').then(data=>{
        if (current) setDetail(data)
      }).catch(err=>{if (current) setError(errorText(err))})
    }
    return ()=>{ current=false; live.current=false }
  },[review,managerId,childId,id])
  async function act(action:string,payload?:unknown) {
    if (!review || !childId || busy) return
    setBusy(action)
    setError('')
    try {
      const result=await review(managerId,childId,id,action,payload)
      if (!live.current) return
      if (action==='redraft' || (action==='agree' && !result.confirmed)) {
        const next=await review(managerId,childId,id,'read')
        if (live.current) setDetail(next)
      }
      if (result.message) w.setNotice(result.message)
    } catch (err) {
      if (live.current) setError(errorText(err))
    } finally {
      w.refreshInbox()
      if (live.current) setBusy('')
    }
  }
  const shop=w.shops.find(s=>s.envId===item.shop?.envId) || item.shop
  return <section className="message-list inbox-review" aria-label="处理待办">
    <header>
      <strong>{shop && label(shop)} · {item.roleName} · {item.statusText}</strong>
      <button type="button" disabled={!!busy} onClick={w.closeApproval}><ArrowLeft />查看对话</button>
    </header>
    {!detail && !error && <p role="status">正在读取待处理内容…</p>}
    {detail?.card && <KefuCard card={detail.card} busy={!!busy} drafting={busy==='redraft'}
      adsConnected={detail.adsConnected===true} rehearsal={!!detail.rehearsal}
      onAgree={text=>void act('agree',{text,agreed:true,revision:detail.card?.draftRevision || 0})}
      onDismiss={()=>void act('dismiss')}
      onRedraft={style=>void act('redraft',{style})} />}
    {detail?.plan && <DesignCard plan={detail.plan} busy={!!busy}
      onDiscuss={plan=>discuss('请优化设计方案《'+plan.title+'》，我的修改意见是')}
      onOpenFile={path=>void w.api.openWorkspacePath(path).catch(w.report)}
      onUpdateStatus={(_,status)=>void act(status)} />}
    {error && <p role="alert" className="error">{error}</p>}
  </section>
}
