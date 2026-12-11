import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Settings2 } from 'lucide-react'
import { errorText, type AgentApi, type ShopSettings } from './api'

export function ShopSettingsPanel({ api, envId }: { api: AgentApi; envId: string }) {
  const [saved, setSaved] = useState<ShopSettings>()
  const [name, setName] = useState('')
  const [semantics, setSemantics] = useState('')
  const [saving, setSaving] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let live = true
    void api.getShopSettings(envId).then(settings => {
      if (live) {
        setSaved(settings)
        setName(settings.canvaProject ?? '')
        setSemantics(settings.engravingSemantics)
      }
    }).catch(e => { if (live) setError(errorText(e)) })
    return () => { live = false }
  }, [api, envId])

  const project = name.trim() || null
  const rules = semantics.trim()
  const changed = saved && (saved.canvaProject !== project || saved.engravingSemantics !== rules)
  function edit() { setConfirmed(false); setError('') }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!changed || saving) return
    setSaving(true)
    setError('')
    try {
      const settings = await api.setShopSettings(envId, {
        ...(saved.canvaProject !== project && { canvaProject: project }),
        ...(saved.engravingSemantics !== rules && { engravingSemantics: rules }),
      })
      setName(settings.canvaProject ?? '')
      setSemantics(settings.engravingSemantics)
      setSaved(settings)
      setConfirmed(true)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="panel-scroll">
      <h2 className="panel-heading"><Settings2 />店铺设置</h2>
      <form className="grid gap-2 text-xs" onSubmit={save}>
        <label htmlFor="shop-canva-project">Canva 项目名称</label>
        <input id="shop-canva-project" aria-describedby="shop-project-hint" value={name}
          className="w-full rounded-md border border-line bg-sidebar px-2 py-1.5"
          disabled={saved === undefined || saving}
          onChange={event => { setName(event.target.value); edit() }} />
        <p className="hint" id="shop-project-hint">出货出图时只在这个 Canva 项目里找素材，找不到时会提醒你。</p>
        <label htmlFor="shop-engraving-semantics">刻字语义配置</label>
        <textarea id="shop-engraving-semantics" aria-describedby="shop-engraving-hint" value={semantics} rows={5}
          className="w-full resize-y rounded-md border border-line bg-sidebar px-2 py-1.5"
          disabled={saved === undefined || saving}
          onChange={event => { setSemantics(event.target.value); edit() }} />
        <p className="hint" id="shop-engraving-hint">每行写一条规则，说明刻字栏里的数字和文字怎么读。</p>
        <button className="primary justify-self-start" type="submit" disabled={!changed || saving}>
          {saving ? '正在保存…' : '保存'}
        </button>
        {confirmed && <p role="status" className="hint">已保存</p>}
        {error && <p role="alert" className="error">{error}</p>}
      </form>
    </div>
  )
}
