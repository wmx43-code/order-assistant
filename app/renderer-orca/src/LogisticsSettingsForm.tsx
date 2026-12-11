import { useEffect, useState } from 'react'
import type { AgentApi, LogisticsSettings } from './api'
import { errorText } from './api'

type Rule = LogisticsSettings['rules'][number]
type Provider = { id: string; name: string }

function countryName(code: string) {
  if (!/^[A-Za-z]{2}$/.test(code)) return ''
  try {
    const name = new Intl.DisplayNames(['zh-Hans'], { type: 'region' }).of(code.toUpperCase())
    return name && name.toUpperCase() !== code.toUpperCase() ? name : ''
  } catch {
    return ''
  }
}

function providerRows(data: unknown): Provider[] {
  const list = Array.isArray(data) ? data
    : data && typeof data === 'object' && Array.isArray((data as { list?: unknown }).list) ? (data as { list: unknown[] }).list
    : data && typeof data === 'object' && Array.isArray((data as { apAuthList?: unknown }).apAuthList) ? (data as { apAuthList: unknown[] }).apAuthList
    : []
  const rows: Provider[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const row = item as { idStr?: unknown; id?: unknown; providerName?: unknown; displayName?: unknown }
    const name = String(row.providerName || row.displayName || '').trim()
    const id = String(row.idStr || row.id || '').trim()
    if (name && /^[1-9]\d*$/.test(id) && !rows.some(provider => provider.id === id)) rows.push({ id, name })
  }
  return rows
}

export function LogisticsSettingsForm({ api }: { api: NonNullable<AgentApi['logisticsSettings']> }) {
  const [draft, setDraft] = useState<LogisticsSettings>()
  const [providers, setProviders] = useState<Provider[]>([])
  const [orderId, setOrderId] = useState('')
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    let live = true
    api.get().then(value => { if (live) setDraft(value) })
      .catch(reason => { if (live) setError(errorText(reason)) })
    return () => { live = false }
  }, [api])

  function update(index: number, patch: Partial<Rule>) {
    setDraft(current => current && { ...current, rules: current.rules.map((row, i) => i === index ? { ...row, ...patch } : row) })
  }

  function authFor(name: string, current = '') {
    return providers.find(provider => provider.name === name.trim())?.id || current
  }

  async function persist(reset: boolean) {
    if (!draft || busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const next = await (reset ? api.reset() : api.set({
        ...draft,
        defaultAuthId: authFor(draft.defaultMethod, draft.defaultAuthId),
        rules: draft.rules.map(rule => ({ ...rule, authId: authFor(rule.method, rule.authId || '') })),
      }))
      setDraft(next)
      setNotice(reset ? '已恢复默认物流方式' : '物流方式已保存')
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy(false)
    }
  }

  async function loadProviders() {
    if (!api.providers) {
      setError('当前不能读取店小秘物流方式，请手动填写')
      return
    }
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const rows = providerRows(await api.providers(orderId.trim()))
      setProviders(rows)
      setNotice(rows.length ? `已读取 ${rows.length} 个物流方式` : '店小秘没有返回物流方式')
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy(false)
    }
  }

  if (!draft) return error ? <p role="alert" className="error">{error}</p> : <p role="status">正在读取物流方式…</p>
  const visible = providers.filter(provider => !query.trim() || provider.name.includes(query.trim()))
  return <form aria-label="物流方式" onSubmit={event => { event.preventDefault(); void persist(false) }}
    onChange={() => { setError(''); setNotice('') }}>
    <small>国家用两位代码；名称须与店小秘显示完全一致；申请运单号前按收件国家自动选择并回读。没单独设置的国家用默认物流。</small>
    <label>默认物流方式
      <input required value={draft.defaultMethod} placeholder="与店小秘中的名称一致"
        onChange={event => setDraft({ ...draft, defaultMethod: event.currentTarget.value, defaultAuthId: '' })} />
    </label>
    {draft.rules.map((row, index) => <div className="declare-fields" key={index}>
      <label>国家代码{countryName(row.country) ? ` ${countryName(row.country)}` : ''}
        <input required maxLength={2} placeholder="US" spellCheck={false} value={row.country}
          onChange={event => update(index, { country: event.currentTarget.value.toUpperCase() })} />
      </label>
      <label>物流方式
        <input required placeholder="与店小秘中的名称一致" value={row.method}
          onChange={event => update(index, { method: event.currentTarget.value, authId: '' })} />
      </label>
      <button type="button" className="secondary" disabled={busy} onClick={() => setDraft(current => current && { ...current, rules: current.rules.filter((_, i) => i !== index) })}>删除</button>
    </div>)}
    {!draft.rules.length && <p>还没有单独的国家规则。这些国家会使用上面的默认物流。</p>}
    <button type="button" className="secondary" disabled={busy} onClick={() => setDraft(current => current && { ...current, rules: [...current.rules, { country: '', method: '' }] })}>添加国家</button>
    <fieldset className="declare-fields" disabled={busy}>
      <legend>从店小秘读取</legend>
      <label>待处理订单号
        <input inputMode="numeric" placeholder="读取可选物流时用" value={orderId} onChange={event => setOrderId(event.currentTarget.value)} />
      </label>
      <label>搜索物流方式
        <input placeholder="输入名称筛选" value={query} onChange={event => setQuery(event.currentTarget.value)} />
      </label>
    </fieldset>
    <button type="button" className="secondary" disabled={busy} onClick={() => void loadProviders()}>读取可选物流</button>
    {!!visible.length && <fieldset disabled={busy}>
      <legend>可选物流</legend>
      {visible.slice(0, 8).map(provider => <button type="button" key={provider.id} className="secondary"
        onClick={() => setDraft(current => current && { ...current, defaultMethod: provider.name, defaultAuthId: provider.id })}>
        {provider.name}
      </button>)}
    </fieldset>}
    {error && <p className="error" role="alert">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <footer>
      <button type="button" className="secondary" disabled={busy} onClick={() => void persist(true)}>恢复默认</button>
      <button className="primary" disabled={busy}>保存</button>
    </footer>
  </form>
}
