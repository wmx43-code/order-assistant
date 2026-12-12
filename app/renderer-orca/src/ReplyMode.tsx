import { useState } from 'react'
import type { Workbench } from './useWorkbench'
import { label, type Session } from './api'

export function ReplyMode({ w, member }: { w: Workbench; member?: Session }) {
  const [confirm,setConfirm] = useState(false)
  const [saving,setSaving] = useState(false)
  if (!member?.shop || !w.api.shopRoles) return null
  const auto = member.replyMode === 'auto'
  async function save(next: boolean) {
    if (!member || saving || !w.api.shopRoles) return
    setSaving(true)
    try {
      await w.api.shopRoles.panel(member.id,'saveSettings',{
        replyMode:next ? 'auto' : 'approval',confirmAuto:next,managerId:w.managerHome?.id,
      })
      setConfirm(false)
      await w.refresh()
    } catch (error) { w.report(error) }
    finally { setSaving(false) }
  }
  return <div className="reply-mode">
    <div role="group" aria-label={label(member.shop)+'客服回复模式'}>
      客服回复
      <button type="button" disabled={saving} aria-pressed={!auto} onClick={()=>auto ? void save(false) : setConfirm(false)}>审批</button>
      <button type="button" disabled={saving} aria-pressed={auto} onClick={()=>!auto && setConfirm(true)}>自动</button>
    </div>
    {confirm && !auto && <div>
      <p>开启后，{label(member.shop)} 的新增普通咨询将直接回复给买家。退款、纠纷、改订单或信息不确定时仍需你审批。</p>
      <button type="button" disabled={saving} className="primary" onClick={()=>void save(true)}>确认开启自动发送</button>
      <button type="button" disabled={saving} onClick={()=>setConfirm(false)}>取消</button>
    </div>}
    {auto && <small>普通咨询自动发送，售后及不确定的消息转审批。</small>}
  </div>
}
