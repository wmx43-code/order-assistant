import { useCallback, useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { ChevronDown, ChevronRight, Image as ImageIcon, Plus, RefreshCw, Settings2, Trash2, Upload, X } from 'lucide-react'
import {
  errorText,
  type AgentApi,
  type ListingExampleItem,
  type ShopListingEntry,
  type ShopSettings,
} from './api'

function savedProjects(settings?: ShopSettings): string[] {
  if (!settings) return []
  if (Array.isArray(settings.canvaProjects) && settings.canvaProjects.length) return settings.canvaProjects
  return settings.canvaProject ? [settings.canvaProject] : []
}

function normalizeProjects(rows: string[]): string[] {
  const out: string[] = []
  for (const row of rows) {
    for (const part of row.split(/\r?\n/)) {
      const trimmed = part.trim()
      if (trimmed && !out.includes(trimmed)) out.push(trimmed)
    }
  }
  return out
}

function parseManualListingId(input: string): string | null {
  const text = input.trim()
  const fromUrl = /\/listing\/(\d{5,30})(?:\/|\?|#|$)/i.exec(text)?.[1]
  const digits = fromUrl || text.replace(/^#/, '')
  return /^\d{5,30}$/.test(digits) ? digits : null
}

function findExampleForScope(examples: ListingExampleItem[], sku: string | null): ListingExampleItem | undefined {
  if (!sku) return examples.find(e => !e.sku)
  const upper = sku.toUpperCase()
  return examples.find(e => e.sku && e.sku.toUpperCase() === upper)
}

function ListingExampleEditor({
  api,
  envId,
  item,
  canvaProjects,
  onUpdated,
}: {
  api: AgentApi
  envId: string
  item: ShopListingEntry
  canvaProjects: string[]
  onUpdated: () => Promise<void>
}) {
  const skuOptions = useMemo(() => {
    const out = new Set<string>(item.skus)
    for (const ex of item.examples) {
      if (ex.sku) out.add(ex.sku)
    }
    return [...out]
  }, [item.skus, item.examples])

  const [activeSku, setActiveSku] = useState<string | null>(null)
  const current = findExampleForScope(item.examples, activeSku)
  const [project, setProject] = useState<string>(current?.canvaProject || '')
  const [examplePage, setExamplePage] = useState<string>(current?.canvaPages?.examplePage ? String(current.canvaPages.examplePage) : '')
  const [fontPage, setFontPage] = useState<string>(current?.canvaPages?.fontPage ? String(current.canvaPages.fontPage) : '')
  const [designPage, setDesignPage] = useState<string>(current?.canvaPages?.designPage ? String(current.canvaPages.designPage) : '')
  const [note, setNote] = useState<string>(current?.note || '')
  const [numbers, setNumbers] = useState(current?.canvaNumbers || '')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [err, setErr] = useState('')

  useEffect(() => {
    setProject(current?.canvaProject || '')
    setExamplePage(current?.canvaPages?.examplePage ? String(current.canvaPages.examplePage) : '')
    setFontPage(current?.canvaPages?.fontPage ? String(current.canvaPages.fontPage) : '')
    setDesignPage(current?.canvaPages?.designPage ? String(current.canvaPages.designPage) : '')
    setNote(current?.note || '')
    setNumbers(current?.canvaNumbers || '')
    setStatus('')
    setErr('')
  }, [current?.key, current?.canvaProject, current?.canvaPages?.examplePage, current?.canvaPages?.fontPage, current?.canvaPages?.designPage, current?.canvaNumbers, current?.note, activeSku])

  const metaChanged =
    numbers.trim() !== (current?.canvaNumbers || '') ||
    project.trim() !== (current?.canvaProject || '') ||
    examplePage.trim() !== (current?.canvaPages?.examplePage ? String(current.canvaPages.examplePage) : '') ||
    fontPage.trim() !== (current?.canvaPages?.fontPage ? String(current.canvaPages.fontPage) : '') ||
    designPage.trim() !== (current?.canvaPages?.designPage ? String(current.canvaPages.designPage) : '') ||
    note.trim() !== (current?.note || '')

  const projectChoices = useMemo(() => {
    const list = [...canvaProjects]
    if (project && !list.includes(project)) list.push(project)
    return list
  }, [canvaProjects, project])

  async function pickImage(kind: 'effect' | 'engraving') {
    if (!api.pickListingExampleImage || busy) return
    setBusy(true)
    setErr('')
    setStatus('')
    try {
      const res = await api.pickListingExampleImage(envId, {
        listingId: item.listingId,
        sku: activeSku,
        kind,
        title: item.title,
      })
      if (!res?.canceled) {
        await onUpdated()
        setStatus(kind === 'effect' ? '已保存效果图范例' : '已保存刻字稿范例')
      }
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  async function clearImage(kind: 'effect' | 'engraving') {
    if (!api.saveListingExample || busy) return
    setBusy(true)
    setErr('')
    setStatus('')
    try {
      await api.saveListingExample(envId, {
        listingId: item.listingId,
        sku: activeSku,
        title: item.title,
        ...(kind === 'effect' ? { clearEffect: true } : { clearEngraving: true }),
      })
      await onUpdated()
      setStatus(kind === 'effect' ? '已清除效果图范例' : '已清除刻字稿范例')
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  async function saveMeta() {
    if (!api.saveListingExample || busy || !metaChanged) return
    setBusy(true)
    setErr('')
    setStatus('')
    try {
      const pEx = examplePage.trim()
      const pFont = fontPage.trim()
      const pDesign = designPage.trim()
      let canvaPages: { examplePage: number; fontPage: number; designPage: number } | null | undefined = undefined
      if (!pEx && !pFont && !pDesign) {
        canvaPages = null
      } else {
        const exNum = Number(pEx), fontNum = Number(pFont), designNum = Number(pDesign)
        if (![exNum, fontNum, designNum].every(n => Number.isSafeInteger(n) && n > 0)) {
          setErr('若填写 Canva 固定页码，请完整填写样例页、字体表页、图案表页（正整数）')
          setBusy(false)
          return
        }
        canvaPages = { examplePage: exNum, fontPage: fontNum, designPage: designNum }
      }
      await api.saveListingExample(envId, {
        listingId: item.listingId,
        sku: activeSku,
        title: item.title,
        canvaProject: project.trim() || null,
        canvaPages,
        canvaNumbers: numbers.trim(),
        note: note.trim(),
      })
      await onUpdated()
      setStatus('已保存范例配置')
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  async function clearAll() {
    if (!api.saveListingExample || busy) return
    setBusy(true)
    setErr('')
    setStatus('')
    try {
      await api.saveListingExample(envId, {
        listingId: item.listingId,
        sku: activeSku,
        remove: true,
      })
      await onUpdated()
      setStatus('已清空此范例')
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="grid gap-2.5 border-t border-line bg-sidebar/40 px-2.5 py-2.5 text-xs">
      {skuOptions.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-[11px] text-muted">适用范围：</span>
          <button
            type="button"
            disabled={busy}
            className={`rounded px-1.5 py-0.5 text-[11px] border ${
              activeSku === null
                ? 'border-foreground/40 bg-foreground/10 text-foreground font-medium'
                : 'border-line text-muted hover:text-foreground'
            }`}
            onClick={() => setActiveSku(null)}
          >
            整链接通用{findExampleForScope(item.examples, null) ? ' · 已配' : ''}
          </button>
          {skuOptions.map(sku => {
            const hasOverride = Boolean(findExampleForScope(item.examples, sku))
            const selected = activeSku === sku
            return (
              <button
                key={sku}
                type="button"
                disabled={busy}
                className={`rounded px-1.5 py-0.5 text-[11px] border ${
                  selected
                    ? 'border-foreground/40 bg-foreground/10 text-foreground font-medium'
                    : 'border-line text-muted hover:text-foreground'
                }`}
                onClick={() => setActiveSku(sku)}
              >
                {sku}{hasOverride ? ' · 已配' : ''}
              </button>
            )
          })}
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        {([
          { kind: 'effect' as const, label: '效果图范例（推荐）', preview: current?.effectPreview },
          { kind: 'engraving' as const, label: '刻字稿范例（可选）', preview: current?.engravingPreview },
        ]).map(slot => (
          <div key={slot.kind} className="grid gap-1.5 rounded-md border border-line bg-background p-2">
            <div className="text-[11px] font-medium text-foreground/90">{slot.label}</div>
            <div className="flex aspect-square w-full items-center justify-center overflow-hidden rounded border border-line/70 bg-white">
              {slot.preview ? (
                <img src={slot.preview} alt={slot.label} className="h-full w-full object-contain" />
              ) : (
                <div className="flex flex-col items-center gap-1 text-[11px] text-neutral-400">
                  <ImageIcon className="h-5 w-5" />
                  <span>未上传</span>
                </div>
              )}
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={busy}
                className="inline-flex flex-1 items-center justify-center gap-1 rounded border border-line px-1.5 py-1 text-[11px] hover:bg-sidebar"
                onClick={() => void pickImage(slot.kind)}
              >
                <Upload className="h-3 w-3" />
                {slot.preview ? '更换' : '上传'}
              </button>
              {slot.preview && (
                <button
                  type="button"
                  disabled={busy}
                  title="清除图片"
                  className="inline-flex items-center justify-center rounded border border-line px-1.5 py-1 text-[11px] text-muted hover:text-foreground"
                  onClick={() => void clearImage(slot.kind)}
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
          </div>
        ))}
      </div>

      <div className="grid gap-1">
        <label className="text-[11px] text-muted" htmlFor={`listing-project-${item.listingId}`}>
          指定 Canva 项目（可选）
        </label>
        <select
          id={`listing-project-${item.listingId}`}
          value={project}
          disabled={busy}
          className="w-full rounded-md border border-line bg-sidebar px-2 py-1 text-xs"
          onChange={e => { setProject(e.target.value); setNumbers(''); setExamplePage(''); setFontPage(''); setDesignPage('') }}
        >
          <option value="">自动选择（按默认顺序）</option>
          {projectChoices.map(name => (
            <option key={name} value={name}>{name}</option>
          ))}
        </select>
      </div>

      <div className="grid gap-1">
        <span className="text-[11px] text-muted">Canva 固定页码，依次为样例、字体表、图案表</span>
        <div className="grid grid-cols-3 gap-1.5">
          <input
            type="number"
            min={1}
            max={500}
            value={examplePage}
            disabled={busy}
            placeholder="样例页"
            className="w-full rounded-md border border-line bg-sidebar px-2 py-1 text-xs"
            onChange={e => { setExamplePage(e.target.value); setNumbers('') }}
          />
          <input
            type="number"
            min={1}
            max={500}
            value={fontPage}
            disabled={busy}
            placeholder="字体表页"
            className="w-full rounded-md border border-line bg-sidebar px-2 py-1 text-xs"
            onChange={e => { setFontPage(e.target.value); setNumbers('') }}
          />
          <input
            type="number"
            min={1}
            max={500}
            value={designPage}
            disabled={busy}
            placeholder="图案表页"
            className="w-full rounded-md border border-line bg-sidebar px-2 py-1 text-xs"
            onChange={e => { setDesignPage(e.target.value); setNumbers('') }}
          />
        </div>
      </div>

      <div className="grid gap-1">
        <label className="text-[11px] text-muted" htmlFor={`listing-chart-${item.listingId}`}>Etsy → Canva 编号（可选）</label>
        <input id={`listing-chart-${item.listingId}`} type="text" maxLength={1000} value={numbers}
          disabled={busy || !project || !examplePage || !fontPage || !designPage}
          className="w-full rounded-md border border-line bg-sidebar px-2 py-1 text-xs"
          placeholder="同号 或 F5=3 D2=7" onChange={e => setNumbers(e.target.value)} />
        <p className="text-[11px] leading-relaxed text-muted">
          两张表的编号都一致时填写“同号”。编号不同可填 F5=3 D2=7，表示字体 5 对应 3、图案 2 对应 7。留空优先用已核实的记录。
        </p>
      </div>
      <div className="grid gap-1">
        <label className="text-[11px] text-muted" htmlFor={`listing-note-${item.listingId}`}>
          排版/比图说明（可选）
        </label>
        <input
          id={`listing-note-${item.listingId}`}
          value={note}
          disabled={busy}
          placeholder="例如：三件套横向排列，刻字在木柄右侧居中"
          className="w-full rounded-md border border-line bg-sidebar px-2 py-1 text-xs"
          onChange={e => setNote(e.target.value)}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="primary"
          disabled={busy || !metaChanged}
          onClick={() => void saveMeta()}
        >
          {busy ? '处理中…' : '保存配置'}
        </button>
        {current && (
          <button
            type="button"
            disabled={busy}
            className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-[11px] text-muted hover:text-foreground"
            onClick={() => void clearAll()}
          >
            <Trash2 className="h-3 w-3" />
            清空此范例
          </button>
        )}
        {status && <span className="text-[11px] text-emerald-600">{status}</span>}
        {err && <span className="text-[11px] text-red-500">{err}</span>}
      </div>
    </div>
  )
}

export function ShopSettingsPanel({ api, envId }: { api: AgentApi; envId: string }) {
  const [saved, setSaved] = useState<ShopSettings>()
  const [rows, setRows] = useState<string[]>([''])
  const [semantics, setSemantics] = useState('')
  const [saving, setSaving] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [error, setError] = useState('')

  const [listings, setListings] = useState<ShopListingEntry[]>([])
  const [listingsLoading, setListingsLoading] = useState(false)
  const [listingsWarning, setListingsWarning] = useState('')
  const [listingsError, setListingsError] = useState('')
  const [search, setSearch] = useState('')
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [addingManual, setAddingManual] = useState(false)
  const [manualInput, setManualInput] = useState('')
  const [manualError, setManualError] = useState('')

  useEffect(() => {
    let live = true
    void api.getShopSettings(envId).then(settings => {
      if (live) {
        setSaved(settings)
        const list = savedProjects(settings)
        setRows(list.length ? list : [''])
        setSemantics(settings.engravingSemantics)
      }
    }).catch(e => { if (live) setError(errorText(e)) })
    return () => { live = false }
  }, [api, envId])

  const loadListings = useCallback(async (refresh = false) => {
    if (!api.listShopListings) return
    setListingsLoading(true)
    setListingsError('')
    try {
      const result = await api.listShopListings(envId, { refresh })
      setListings(result.listings || [])
      setListingsWarning(result.warning || '')
    } catch (e) {
      setListingsError(errorText(e))
    } finally {
      setListingsLoading(false)
    }
  }, [api, envId])

  useEffect(() => {
    setListings([])
    setExpandedId(null)
    setListingsWarning('')
    setListingsError('')
    void loadListings(false)
  }, [loadListings])

  const projects = normalizeProjects(rows)
  const prevProjects = savedProjects(saved)
  const projectsChanged =
    projects.length !== prevProjects.length || projects.some((p, i) => p !== prevProjects[i])
  const rules = semantics.trim()
  const changed = saved && (projectsChanged || saved.engravingSemantics !== rules)
  function edit() { setConfirmed(false); setError('') }

  function updateRow(index: number, value: string) {
    setRows(old => old.map((item, i) => (i === index ? value : item)))
    edit()
  }

  function addRow() {
    setRows(old => [...old, ''])
    edit()
  }

  function removeRow(index: number) {
    setRows(old => {
      const next = old.filter((_, i) => i !== index)
      return next.length ? next : ['']
    })
    edit()
  }

  async function save(event: FormEvent) {
    event.preventDefault()
    if (!changed || saving) return
    setSaving(true)
    setError('')
    try {
      const settings = await api.setShopSettings(envId, {
        ...(projectsChanged && { canvaProject: projects[0] ?? null, canvaProjects: projects }),
        ...(saved.engravingSemantics !== rules && { engravingSemantics: rules }),
      })
      const nextList = savedProjects(settings)
      setRows(nextList.length ? nextList : [''])
      setSemantics(settings.engravingSemantics)
      setSaved(settings)
      setConfirmed(true)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setSaving(false)
    }
  }

  function addManualListing() {
    const id = parseManualListingId(manualInput)
    if (!id) {
      setManualError('请输入有效的 Listing ID（纯数字）或 Etsy 商品链接')
      return
    }
    setManualError('')
    setListings(prev => {
      if (prev.some(item => item.listingId === id)) return prev
      return [{
        listingId: id,
        title: '手动添加的 Listing',
        skus: [],
        orderCount: 0,
        thumbDataUrl: null,
        configured: false,
        examples: [],
      }, ...prev]
    })
    setExpandedId(id)
    setManualInput('')
    setAddingManual(false)
  }

  const filteredListings = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return listings
    return listings.filter(item =>
      item.listingId.includes(q) ||
      item.title.toLowerCase().includes(q) ||
      item.skus.some(sku => sku.toLowerCase().includes(q))
    )
  }, [listings, search])

  const configuredCount = useMemo(
    () => listings.filter(item => item.configured).length,
    [listings]
  )

  return (
    <div className="panel-scroll">
      <h2 className="panel-heading"><Settings2 />店铺设置</h2>
      <form className="grid gap-2 text-xs" onSubmit={save}>
        <label htmlFor="shop-canva-project-0">Canva 项目名称（可添加多个）</label>
        <div className="grid gap-1.5">
          {rows.map((value, index) => (
            <div key={index} className="flex items-center gap-1.5">
              <input
                id={`shop-canva-project-${index}`}
                aria-describedby="shop-project-hint"
                aria-label={`Canva 项目名称 ${index + 1}`}
                placeholder={index === 0 ? '例如：本店素材模板 1.0' : '输入另一个 Canva 项目名称'}
                value={value}
                className="w-full rounded-md border border-line bg-sidebar px-2 py-1.5"
                disabled={saved === undefined || saving}
                onChange={event => updateRow(index, event.target.value)}
              />
              {(rows.length > 1 || value.trim()) && (
                <button
                  type="button"
                  title="移除此项目"
                  aria-label={`移除项目 ${index + 1}`}
                  disabled={saved === undefined || saving}
                  className="shrink-0 rounded-md border border-line px-1.5 py-1.5 text-muted hover:text-foreground"
                  onClick={() => removeRow(index)}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          ))}
          <button
            type="button"
            disabled={saved === undefined || saving}
            className="inline-flex w-fit items-center gap-1 rounded-md border border-line px-2 py-1 text-muted hover:text-foreground"
            onClick={addRow}
          >
            <Plus className="h-3.5 w-3.5" />
            添加 Canva 项目
          </button>
        </div>
        <p className="hint" id="shop-project-hint">出图时会依次在这些 Canva 项目里找素材。缺少素材的订单会标为「待补素材」，补齐后可单独重试。</p>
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

      {api.listShopListings && (
        <section className="mt-5 grid gap-2 border-t border-line pt-4 text-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="font-medium text-foreground">Listing 产出图范例</span>
              <span className="rounded-full bg-sidebar px-1.5 py-0.5 text-[11px] text-muted">
                已配 {configuredCount} / {listings.length}
              </span>
            </div>
            <button
              type="button"
              disabled={listingsLoading}
              className="inline-flex items-center gap-1 rounded-md border border-line px-2 py-1 text-[11px] text-muted hover:text-foreground"
              onClick={() => void loadListings(true)}
            >
              <RefreshCw className={`h-3 w-3 ${listingsLoading ? 'animate-spin' : ''}`} />
              {listingsLoading ? '读取中…' : '刷新 Listing'}
            </button>
          </div>
          <p className="hint">
            给商品 Listing 配置标准效果图范例后，AI 会直接拿产出图范例去对比 Canva 模板页并校准最终排版。
          </p>

          <div className="flex items-center gap-1.5">
            <input
              value={search}
              placeholder="搜索 Listing ID / SKU / 标题"
              className="w-full rounded-md border border-line bg-sidebar px-2 py-1 text-xs"
              onChange={e => setSearch(e.target.value)}
            />
            <button
              type="button"
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-line px-2 py-1 text-[11px] text-muted hover:text-foreground"
              onClick={() => { setAddingManual(v => !v); setManualError('') }}
            >
              <Plus className="h-3 w-3" />
              添加
            </button>
          </div>

          {addingManual && (
            <div className="grid gap-1.5 rounded-md border border-line bg-sidebar/50 p-2">
              <div className="flex items-center gap-1.5">
                <input
                  value={manualInput}
                  placeholder="粘贴 Etsy Listing ID 或商品链接"
                  className="w-full rounded-md border border-line bg-background px-2 py-1 text-xs"
                  onChange={e => { setManualInput(e.target.value); setManualError('') }}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addManualListing() } }}
                />
                <button type="button" className="primary shrink-0" onClick={addManualListing}>
                  确定
                </button>
              </div>
              {manualError && <p className="error">{manualError}</p>}
            </div>
          )}

          {listingsWarning && <p className="hint text-amber-600">{listingsWarning}</p>}
          {listingsError && <p role="alert" className="error">{listingsError}</p>}

          {filteredListings.length === 0 && !listingsLoading ? (
            <p className="hint py-2">
              {listings.length === 0
                ? '暂未读取到本店 Listing，请点击「刷新 Listing」（需打开专用 Edge 并登录店小秘），或点击「添加」手动输入 Listing ID。'
                : '没有匹配的 Listing。'}
            </p>
          ) : (
            <div className="grid gap-1.5">
              {filteredListings.map(item => {
                const open = expandedId === item.listingId
                const previewThumb =
                  findExampleForScope(item.examples, null)?.effectPreview ||
                  item.examples.find(e => e.effectPreview)?.effectPreview ||
                  item.thumbDataUrl
                return (
                  <div key={item.listingId} className="overflow-hidden rounded-md border border-line bg-background">
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 px-2 py-1.5 text-left hover:bg-sidebar/60"
                      onClick={() => setExpandedId(open ? null : item.listingId)}
                    >
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded border border-line/70 bg-white">
                        {previewThumb ? (
                          <img src={previewThumb} alt={item.listingId} className="h-full w-full object-contain" />
                        ) : (
                          <ImageIcon className="h-4 w-4 text-neutral-400" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-[11px] font-medium text-foreground">#{item.listingId}</span>
                          {item.configured ? (
                            <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700">
                              已配范例
                            </span>
                          ) : (
                            <span className="rounded bg-sidebar px-1.5 py-0.5 text-[10px] text-muted">
                              未配置
                            </span>
                          )}
                          {item.orderCount > 0 && (
                            <span className="text-[10px] text-muted">{item.orderCount} 单</span>
                          )}
                        </div>
                        <div className="truncate text-[11px] text-muted">
                          {item.skus.length > 0 ? `${item.skus.slice(0, 3).join(' / ')}${item.title ? ` · ${item.title}` : ''}` : (item.title || '点击配置产出图范例')}
                        </div>
                      </div>
                      {open ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted" />}
                    </button>

                    {open && (
                      <ListingExampleEditor
                        api={api}
                        envId={envId}
                        item={item}
                        canvaProjects={projects}
                        onUpdated={async () => { await loadListings(false) }}
                      />
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </section>
      )}
    </div>
  )
}
