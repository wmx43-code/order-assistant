import { useState } from 'react'
import { CalendarClock } from 'lucide-react'
import { errorText, label, type Automation, type Shop } from './api'
import type { Workbench } from './useWorkbench'

const names = {general:'管家任务', 'art-analysis':'美术 · 趋势分析', 'art-design':'美术 · 新设计'}
const weekdays = ['周一','周二','周三','周四','周五','周六','周日']

export function OneTimeTask({ w, shops }: { w: Workbench; shops: Shop[] }) {
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [taskKind,setTask] = useState<NonNullable<Automation['taskKind']>>('general')
  const [kind,setKind] = useState('once')
  const create = w.api.automations?.create
  const manager = w.manager
  if (!create || !manager) return null
  if (!open) return <button className="schedule-new" type="button" onClick={() => { setTask('general'); setKind('once'); setOpen(true) }}>
    <CalendarClock />新建定时任务
  </button>
  return (
    <form className="one-time-task" onSubmit={async e => {
      e.preventDefault()
      if (saving) return
      const data = new FormData(e.currentTarget)
      const prompt = String(data.get('prompt')).trim()
      const shop = String(data.get('shop'))
      const schedule = kind === 'once' ? {kind,at:String(data.get('at'))} :
        kind === 'interval' ? {kind,everyHours:Number(data.get('interval'))} :
        {kind,time:String(data.get('time')),...(kind === 'weekly' && {days:[Number(data.get('weekday'))]})}
      setSaving(true)
      setError('')
      try {
        await create(manager.id, {title:prompt.slice(0,48),prompt,taskKind,schedule,
          scope:{shops:shop === '*' ? 'all' : [shop]}})
        setOpen(false)
      } catch (err) { setError(errorText(err)) }
      finally { setSaving(false) }
    }}>
      <label>任务类型<select value={taskKind} onChange={e=>setTask(e.target.value as typeof taskKind)}>
        {Object.entries(names).map(([key,name])=><option value={key} key={key}>{name}</option>)}
      </select></label>
      <label>执行店铺<select name="shop" required defaultValue={shops.length === 1 ? shops[0].envId : ''}>
        {shops.length !== 1 && <option value="" disabled>请选择店铺</option>}
        {shops.map(shop => <option key={shop.envId} value={shop.envId}>{label(shop)}</option>)}
        {!!shops.length && <option value="*">全部所辖店铺</option>}
      </select></label>
      <label>执行频率<select value={kind} onChange={e=>setKind(e.target.value)}>
        <option value="once">一次性</option><option value="daily">每天</option>
        <option value="weekly">每周</option><option value="interval">按小时重复</option>
      </select></label>
      {kind==='weekly' && <label>执行日<select name="weekday">
        {weekdays.map((day,i)=><option value={i+1} key={day}>{day}</option>)}
      </select></label>}
      {kind==='once' ? <label>本地执行时间<input type="datetime-local" name="at" required /></label> :
        kind==='interval' ? <label>间隔小时数<input type="number" min="1" defaultValue="24" name="interval" required /></label> :
        <label>本地执行时间<input type="time" name="time" required /></label>}
      <label>任务内容<textarea name="prompt" placeholder={taskKind==='art-analysis' ? '例如，分析个性化木勺近两周的趋势' :
        taskKind==='art-design' ? '例如，根据本店商品做一套乔迁礼物设计' : '例如，准备待处理订单的样品'} required maxLength={64000} /></label>
      <small>到点请保持工作台运行。{taskKind==='general' ? '需确认的操作会等你处理。' :
        '请先为所选店铺添加美术。'+(taskKind==='art-analysis' ? '采集新数据需打开该店的 Etsy 页面。' : '仅保存方案草稿，不自动生图或上架。')}</small>
      {error && <small role="alert">{error}</small>}
      <div className="actions">
        <button type="submit" disabled={saving || !shops.length}>保存定时任务</button>
        <button type="button" disabled={saving} onClick={() => { setOpen(false); setError('') }}>取消</button>
      </div>
    </form>
  )
}

export function scheduleLabel(a: Automation) {
  const prefix = a.taskKind && a.taskKind !== 'general' ? names[a.taskKind]+' · ' : ''
  if (a.schedule?.kind !== 'once') {
    const cycle = a.schedule?.kind==='weekly' ? a.schedule.days?.map(d=>weekdays[d-1]).join('、') :
      a.schedule?.kind==='interval' ? `每 ${a.schedule.everyHours} 小时` : '每天'
    return prefix+[cycle,a.schedule?.time,a.enabled ? '已启用' : '已暂停'].filter(Boolean).join(' · ')
  }
  const at = a.scheduledAt && new Date(a.scheduledAt).toLocaleString('zh-CN',{hour12:false})
  const status = a.lastRunAt != null ? a.lastResult ? (a.lastResult.ok ? '已执行' : '执行失败') : '运行中' :
    a.enabled ? '待执行' : a.lastResult ? '未执行' : '已暂停'
  return prefix+`一次性 · ${at} · ${status}`
}
