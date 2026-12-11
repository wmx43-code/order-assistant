import { Fragment, useEffect, useState } from 'react'
import type { AgentApi, DeclareSettings } from './api'
import { errorText } from './api'

function NumberField({ label, value, change }: {
  label: string
  value: number
  change: (value: number) => void
}) {
  return <label>{label}
    <input type="number" step="any" required value={Number.isFinite(value) ? value : ''}
      onChange={event => change(event.currentTarget.valueAsNumber)} />
  </label>
}

const regions = [
  { key: 'us', label: '美国' },
  { key: 'eu', label: '欧盟' },
  { key: 'other', label: '其他国家' },
] as const

// Older IPC responses use the other-country values for both groups.
function declareDraft(settings: DeclareSettings) {
  return Object.assign({ eu: { ...settings.other } }, settings)
}

// Keep the six-item example aligned with ceilToStep in sku/declare.mjs.
function exampleUnit(total: number, step: number) {
  if (!(total > 0 && step > 0)) return undefined
  const increments = Math.max(1, Math.ceil(total / 6 / step - 1e-9))
  const value = Math.round(increments * step * 1e6) / 1e6
  return Number.isFinite(value) ? value : undefined
}

export function DeclareSettingsForm({ api }: { api: NonNullable<AgentApi['declareSettings']> }) {
  const [draft, setDraft] = useState<ReturnType<typeof declareDraft>>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  useEffect(() => {
    let live = true
    api.get().then(value => { if (live) setDraft(declareDraft(value)) })
      .catch(reason => { if (live) setError(errorText(reason)) })
    return () => { live = false }
  }, [api])

  async function persist(reset: boolean) {
    if (!draft || busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      setDraft(declareDraft(await (reset ? api.reset() : api.set(draft))))
      setNotice(reset ? '已恢复默认报关参数' : '报关参数已保存')
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy(false)
    }
  }
  if (!draft) return error ? <p role="alert" className="error">{error}</p> : <p role="status">正在读取报关参数…</p>
  return <form aria-label="报关参数" onSubmit={event => { event.preventDefault(); void persist(false) }}
    onChange={() => { setError(''); setNotice('') }}>
    {regions.map(({ key: region, label }) => (
      <fieldset className="declare-fields" key={region} disabled={busy}>
        <legend>{label}</legend>
        <NumberField label="整单申报金额（USD）" value={draft[region].valueUsd}
          change={valueUsd => setDraft({ ...draft, [region]: { ...draft[region], valueUsd } })} />
        <NumberField label="整单重量（g）" value={draft[region].weightG}
          change={weightG => setDraft({ ...draft, [region]: { ...draft[region], weightG } })} />
      </fieldset>
    ))}
    <fieldset className="declare-fields" disabled={busy}>
      <legend>单件取整步长</legend>
      <NumberField label="金额步长（USD）" value={draft.valueStepUsd}
        change={valueStepUsd => setDraft({ ...draft, valueStepUsd })} />
      <NumberField label="重量步长（g）" value={draft.weightStepG}
        change={weightStepG => setDraft({ ...draft, weightStepG })} />
    </fieldset>
    <small>{regions.map(({ key, label }, index) => {
      const value = exampleUnit(draft[key].valueUsd, draft.valueStepUsd)
      const weight = exampleUnit(draft[key].weightG, draft.weightStepG)
      return <Fragment key={key}>
        {index > 0 && <br />}
        6 件寄{label} → {value !== undefined && weight !== undefined ? `每件 ${value} USD、${weight} g` : '请输入有效的金额、重量和步长'}
      </Fragment>
    })}</small>
    {error && <p className="error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <footer>
      <button type="button" className="secondary" disabled={busy} onClick={() => void persist(true)}>恢复默认</button>
      <button className="primary" disabled={busy}>保存</button>
    </footer>
  </form>
}
