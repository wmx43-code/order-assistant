import { useState } from 'react'
import { CalendarClock } from 'lucide-react'
import { errorText, label, type Automation, type Shop } from './api'
import type { Workbench } from './useWorkbench'

export function OneTimeTask({ w, shops }: { w: Workbench; shops: Shop[] }) {
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const create = w.api.automations?.createOnce
  const manager = w.manager
  if (!create || !manager) return null
  if (!open) return <button className="schedule-new" type="button" onClick={() => setOpen(true)}>
    <CalendarClock />新建一次性任务
  </button>
  return (
    <form className="one-time-task" onSubmit={async e => {
      e.preventDefault()
      if (saving) return
      const data = new FormData(e.currentTarget)
      const prompt = String(data.get('prompt')).trim()
      const shop = String(data.get('shop'))
      setSaving(true)
      setError('')
      try {
        await create(manager.id, {title:prompt.slice(0,48),prompt,at:String(data.get('at')),
          scope:{shops:shop === '*' ? 'all' : [shop]}})
        setOpen(false)
      } catch (err) { setError(errorText(err)) }
      finally { setSaving(false) }
    }}>
      <label>执行店铺<select name="shop" required defaultValue={shops.length === 1 ? shops[0].envId : ''}>
        {shops.length !== 1 && <option value="" disabled>请选择店铺</option>}
        {shops.map(shop => <option key={shop.envId} value={shop.envId}>{label(shop)}</option>)}
        {!!shops.length && <option value="*">全部所辖店铺</option>}
      </select></label>
      <label>本地执行时间<input type="datetime-local" name="at" required /></label>
      <label>任务内容<textarea name="prompt" placeholder="例如，准备待处理订单的样品" required maxLength={64000} /></label>
      <small>只执行一次。到点请保持工作台运行，需确认的操作会等你处理。</small>
      {error && <small role="alert">{error}</small>}
      <div className="actions">
        <button type="submit" disabled={saving || !shops.length}>保存定时任务</button>
        <button type="button" disabled={saving} onClick={() => { setOpen(false); setError('') }}>取消</button>
      </div>
    </form>
  )
}

export function scheduleLabel(a: Automation) {
  if (a.schedule?.kind !== 'once') return [a.schedule?.time || (a.schedule?.everyHours && `每 ${a.schedule.everyHours} 小时`) ||
    a.schedule?.kind, a.enabled ? '已启用' : '已暂停'].join(' · ')
  const at = a.scheduledAt && new Date(a.scheduledAt).toLocaleString('zh-CN',{hour12:false})
  const status = a.lastRunAt != null ? a.lastResult ? (a.lastResult.ok ? '已执行' : '执行失败') : '运行中' :
    a.enabled ? '待执行' : a.lastResult ? '未执行' : '已暂停'
  return `一次性 · ${at} · ${status}`
}
