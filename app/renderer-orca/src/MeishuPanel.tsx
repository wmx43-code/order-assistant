import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  ChartColumn,
  LoaderCircle,
  PackageCheck,
  Palette,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  TrendingUp,
} from 'lucide-react'
import type { Workbench } from './useWorkbench'
import { errorText, label } from './api'
import { ImageDialog, type ImagePreview } from './Cards'
import { IconButton } from './Shell'
import { ShopSales } from './ShopSales'
import {
  DesignCard,
  TrendCard,
  type CaptureResult,
  type DesignMockupItem,
  type DesignMockupRecord,
  type DesignPlan,
  type DesignStatus,
  type DesignThemeItem,
  type DesignThemeScenario,
  type MeishuOverview,
  type MockupJobSnapshot,
  type MockupPrepareResult,
  type SlotRegenProgress,
  type TrendKind,
  type TrendRecommendation,
} from './MeishuCard'

type Section = 'trends' | 'sales' | 'designs'
type TrendFilter = 'all' | TrendKind
type DesignFilter = 'all' | DesignStatus

// 记住各美术会话最后所在的子页签（竞品趋势 / 新品设计），切去别的对话再切回时直接回到原分区
const lastSectionBySession = new Map<string, Section>()

function shouldReplaceMockupJob(
  prev: MockupJobSnapshot | undefined,
  next: MockupJobSnapshot,
): boolean {
  if (!prev) return true
  if (prev.jobId === next.jobId) return (next.seq ?? 0) >= (prev.seq ?? 0)
  if (prev.startedAt && next.startedAt) return next.startedAt >= prev.startedAt
  return true
}

type DraftRowForm = {
  scenarioId: string
  scenario: string
  costPlain: string
  costCustom: string
  doubleSided: string
  variantDesign: string
  textTemplates: string
  bgPrompts: string
  tags: string
}

type DraftForm = {
  title: string
  warehouseSku: string
  themeId: string
  themeLabel: string
  rows: DraftRowForm[]
  trendRef: TrendRecommendation | null
}

function ceil1Preview(raw: string, divisor: number): string {
  const cleaned = raw.trim()
  if (!cleaned || !/^\d+(?:\.\d+)?$/.test(cleaned)) return '—'
  const n = Number(cleaned)
  if (!Number.isFinite(n) || n < 0) return '—'
  return String(Math.ceil((n / divisor) * 10 - 1e-9) / 10)
}

function buildRowFromScenario(
  theme?: DesignThemeItem | null,
  scenario?: DesignThemeScenario | null,
  comboHint = '',
  costs?: { plain: number | null; custom: number | null },
): DraftRowForm {
  const scName = scenario?.label || ''
  const combinedScenario = [scName, comboHint].filter(Boolean).join('｜')
  const tagPool = theme ? [...(theme.popularTags || []).slice(0, 6), ...(theme.normalTags || []).slice(0, 4)] : []
  return {
    scenarioId: scenario?.id || '',
    scenario: combinedScenario,
    costPlain: costs?.plain != null ? String(costs.plain) : '',
    costCustom: costs?.custom != null ? String(costs.custom) : '',
    doubleSided: '',
    variantDesign: '自定义文字＋祝福文字模板',
    textTemplates: (scenario?.keywords || []).join(' / '),
    bgPrompts: (scenario?.elements || []).join('、'),
    tags: tagPool.join(' / '),
  }
}

const emptyDraft = (
  defaultSku = '',
  themes: DesignThemeItem[] = [],
  costs?: { plain: number | null; custom: number | null },
): DraftForm => {
  const firstTheme = themes[0] || null
  const firstScenario = firstTheme?.scenarios?.[0] || null
  return {
    title: '',
    warehouseSku: defaultSku,
    themeId: firstTheme?.id || '',
    themeLabel: firstTheme?.label || '',
    rows: [buildRowFromScenario(firstTheme, firstScenario, '', costs)],
    trendRef: null,
  }
}

const fieldClass =
  'mt-1 block w-full rounded-md border border-[var(--line)] bg-[var(--sidebar)] px-2 py-1.5 text-[12px] text-[var(--foreground)] outline-none focus:border-[var(--accent)]'

export function MeishuPanel({ w }: { w: Workbench }) {
  const [section, setSectionState] = useState<Section>(() =>
    (w.selected && lastSectionBySession.get(w.selected)) || 'trends',
  )
  const setSection = useCallback(
    (next: Section) => {
      if (w.selected) lastSectionBySession.set(w.selected, next)
      setSectionState(next)
    },
    [w.selected],
  )
  const [overview, setOverview] = useState<MeishuOverview | null>(null)
  const [loading, setLoading] = useState(false)
  const [capturing, setCapturing] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [captureNotice, setCaptureNotice] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [captchaNotice, setCaptchaNotice] = useState('')

  const [captureQuery, setCaptureQuery] = useState('')
  const [queryFilter, setQueryFilter] = useState('')
  const [trendFilter, setTrendFilter] = useState<TrendFilter>('all')
  const [designFilter, setDesignFilter] = useState<DesignFilter>('all')

  const [showForm, setShowForm] = useState(false)
  const [draft, setDraft] = useState<DraftForm>(() => emptyDraft())

  const [previewImage, setPreviewImage] = useState<ImagePreview | null>(null)
  const [mockupPlanId, setMockupPlanId] = useState<string | null>(null)
  const [mockupStage, setMockupStage] = useState<'idle' | 'preparing' | 'ready' | 'generating'>('idle')
  const [mockupPrep, setMockupPrep] = useState<MockupPrepareResult | null>(null)
  const [mockupError, setMockupError] = useState('')
  const [mockupRefUpdating, setMockupRefUpdating] = useState(false)
  const [mockupImageCache, setMockupImageCache] = useState<Record<string, string>>({})
  const [mockupJobsByPlan, setMockupJobsByPlan] = useState<Record<string, MockupJobSnapshot>>({})
  const activeSessionRef = useRef(w.selected)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    activeSessionRef.current = w.selected
  }, [w.selected])

  const mergeJobSnapshot = useCallback((job: MockupJobSnapshot) => {
    if (!job?.designId) return
    setMockupJobsByPlan((prev) => {
      const cur = prev[job.designId]
      if (!shouldReplaceMockupJob(cur, job)) return prev
      return { ...prev, [job.designId]: job }
    })
  }, [])

  const applyOverview = useCallback((data: MeishuOverview) => {
    setOverview(data)
    setMockupJobsByPlan((prev) => {
      const incoming = data.mockupJobs || {}
      const next: Record<string, MockupJobSnapshot> = {}
      const allIds = new Set([...Object.keys(prev), ...Object.keys(incoming)])
      for (const id of allIds) {
        const cur = prev[id]
        const inc = incoming[id]
        if (inc) {
          next[id] = shouldReplaceMockupJob(cur, inc) ? inc : cur!
        } else if (cur && cur.status === 'running') {
          next[id] = cur
        }
      }
      return next
    })
  }, [])

  const callPanel = useCallback(
    async <T,>(action: string, payload?: unknown): Promise<T> => {
      if (!w.api.shopRoles?.panel || !w.selected) {
        throw new Error('当前环境未启用美术面板接口')
      }
      return (await w.api.shopRoles.panel(w.selected, action, payload)) as T
    },
    [w.api.shopRoles, w.selected],
  )

  const loadOverview = useCallback(
    async (opts?: { query?: string; filter?: TrendFilter }) => {
      const reqSession = w.selected
      if (!w.api.shopRoles?.panel || !reqSession) return
      setLoading(true)
      setError('')
      try {
        const data = await callPanel<MeishuOverview>('overview', {
          query: (opts?.query ?? queryFilter) || undefined,
          trendFilter: opts?.filter ?? trendFilter,
        })
        if (!mountedRef.current || activeSessionRef.current !== reqSession) return
        applyOverview(data)
      } catch (e) {
        if (!mountedRef.current || activeSessionRef.current !== reqSession) return
        setError(errorText(e))
      } finally {
        if (mountedRef.current && activeSessionRef.current === reqSession) {
          setLoading(false)
        }
      }
    },
    [applyOverview, callPanel, queryFilter, trendFilter, w.api.shopRoles, w.selected],
  )

  useEffect(() => {
    void loadOverview()
  }, [loadOverview])

  useEffect(() => {
    setSectionState((w.selected && lastSectionBySession.get(w.selected)) || 'trends')
    setMockupPlanId(null)
    setMockupPrep(null)
    setMockupError('')
    setMockupRefUpdating(false)
    setMockupStage('idle')
    setMockupImageCache({})
    setMockupJobsByPlan({})
  }, [w.selected])

  useEffect(() => {
    const unsub = w.api.onEvent((event) => {
      if (event.type !== 'shop-role-update' || event.sessionId !== w.selected) return
      const payload = event.data as
        | {
            kind?: string
            message?: string
            designId?: string
            slotKey?: string
            slotLabel?: string
            stage?: SlotRegenProgress['stage']
            error?: string
            job?: MockupJobSnapshot
          }
        | undefined
      if (payload?.kind === 'captcha' && payload.message) {
        setCaptchaNotice(payload.message)
        return
      }
      if (payload?.kind === 'mockup-job-started' && payload.job) {
        mergeJobSnapshot(payload.job)
        return
      }
      if (payload?.kind === 'mockup-slot-progress') {
        if (payload.job) {
          mergeJobSnapshot(payload.job)
          return
        }
        if (payload.designId && payload.slotKey && payload.stage) {
          const designId = payload.designId
          const slotKey = payload.slotKey
          const stage = payload.stage
          setMockupJobsByPlan((prev) => {
            const cur = prev[designId]
            if (!cur || cur.status !== 'running') return prev
            return {
              ...prev,
              [designId]: {
                ...cur,
                progressBySlot: {
                  ...cur.progressBySlot,
                  [slotKey]: {
                    stage,
                    slotKey,
                    slotLabel: payload.slotLabel,
                    error: payload.error,
                  },
                },
              },
            }
          })
        }
        return
      }
      if (payload?.kind === 'mockup-job-failed') {
        if (payload.job) {
          mergeJobSnapshot(payload.job)
        }
        return
      }
      if (payload?.kind === 'mockup-saved') {
        if (payload.job) {
          mergeJobSnapshot(payload.job)
        }
        void loadOverview()
        return
      }
      if (payload?.kind !== 'read') void loadOverview()
    })
    return () => unsub()
  }, [loadOverview, mergeJobSnapshot, w.api, w.selected])

  const lastTopic = queryFilter || overview?.trends.latestQuery || ''
  async function syncSales() {
    if (syncing || capturing) return
    setSyncing(true)
    setError('')
    setCaptureNotice('')
    try {
      const data = await callPanel<MeishuOverview>('syncSales', { query: queryFilter || undefined, trendFilter })
      if (mountedRef.current) applyOverview(data)
    } catch (err) {
      setError('同步店小秘失败，' + errorText(err) + (overview?.trends.sales ? '。当前仍展示上次同步结果。' : ''))
    } finally {
      setSyncing(false)
    }
  }

  async function handleCapture(q: string) {
    if (!q || capturing) return
    setCapturing(true)
    setCaptureNotice('')
    setError('')
    setCaptchaNotice('')
    try {
      const res = await callPanel<CaptureResult>('capture', {
        query: q,
        keepAllQueries: true,
        trendFilter: 'all',
      })
      if (res.captcha) {
        setCaptchaNotice(res.message || '请在该店铺的 AdsPower 浏览器里完成验证后再试。')
        return
      }
      if (res.ok === false) {
        setError(res.message || '采集失败')
        return
      }
      if (!mountedRef.current) return
      setQueryFilter('')
      setTrendFilter('all')
      if (res.overview) applyOverview(res.overview)
      else await loadOverview()
      setCaptureNotice(`已更新「${res.overview?.trends.latestQuery || q}」的趋势，同一天只保留最新结果。`)
      setCaptureQuery('')
    } catch (err) {
      setError(errorText(err))
    } finally {
      setCapturing(false)
    }
  }

  function findCatalogCosts(sku: string) {
    const hit = overview?.catalog.items.find((i) => i.primaryCode === sku)
    return hit?.costs
  }

  function startDesignFromTrend(item: TrendRecommendation) {
    const sku = item.ownProducts[0]?.primaryCode || overview?.catalog.items[0]?.primaryCode || ''
    const baseName = item.ownProducts[0]?.salesName.split(/\r?\n/)[0] || '新品'
    const themeList = overview?.themes?.themes || []
    const costs = findCatalogCosts(sku)
    const next = emptyDraft(sku, themeList, costs)
    next.title = `${next.themeLabel ? `${next.themeLabel}｜` : ''}${baseName}`
    if (next.rows[0]) {
      next.rows[0].scenario = [next.rows[0].scenario, baseName].filter(Boolean).join('｜')
    }
    next.trendRef = item
    setDraft(next)
    setSection('designs')
    setShowForm(true)
  }

  function startBlankDesign() {
    const sku = overview?.catalog.items[0]?.primaryCode || ''
    const themeList = overview?.themes?.themes || []
    setDraft(emptyDraft(sku, themeList, findCatalogCosts(sku)))
    setSection('designs')
    setShowForm(true)
  }

  function handleSelectTheme(themeId: string) {
    const themeList = overview?.themes?.themes || []
    const theme = themeList.find((t) => t.id === themeId) || null
    const firstScenario = theme?.scenarios?.[0] || null
    const costs = findCatalogCosts(draft.warehouseSku)
    setDraft((prev) => ({
      ...prev,
      themeId: theme?.id || '',
      themeLabel: theme?.label || '',
      rows: [buildRowFromScenario(theme, firstScenario, '', costs)],
    }))
  }

  function handleSelectProduct(sku: string) {
    const costs = findCatalogCosts(sku)
    setDraft((prev) => ({
      ...prev,
      warehouseSku: sku,
      rows: prev.rows.map((r, i) =>
        i === 0
          ? {
              ...r,
              costPlain: costs?.plain != null ? String(costs.plain) : r.costPlain,
              costCustom: costs?.custom != null ? String(costs.custom) : r.costCustom,
            }
          : r,
      ),
    }))
  }

  function handleSelectRowScenario(rowIdx: number, scenarioId: string) {
    const themeList = overview?.themes?.themes || []
    const theme = themeList.find((t) => t.id === draft.themeId) || null
    const sc = theme?.scenarios?.find((s) => s.id === scenarioId) || null
    setDraft((prev) => ({
      ...prev,
      rows: prev.rows.map((r, idx) =>
        idx === rowIdx
          ? {
              ...r,
              scenarioId,
              scenario: sc?.label || r.scenario,
              textTemplates: sc ? sc.keywords.join(' / ') : r.textTemplates,
              bgPrompts: sc ? sc.elements.join('、') : r.bgPrompts,
            }
          : r,
      ),
    }))
  }

  function updateDraftRow(rowIdx: number, patch: Partial<DraftRowForm>) {
    setDraft((prev) => ({
      ...prev,
      rows: prev.rows.map((r, idx) => (idx === rowIdx ? { ...r, ...patch } : r)),
    }))
  }

  function addDraftRow() {
    const themeList = overview?.themes?.themes || []
    const theme = themeList.find((t) => t.id === draft.themeId) || null
    const nextScenario = theme?.scenarios?.[draft.rows.length % Math.max(1, theme.scenarios.length)] || null
    const costs = findCatalogCosts(draft.warehouseSku)
    setDraft((prev) => ({
      ...prev,
      rows: [...prev.rows, buildRowFromScenario(theme, nextScenario, '', costs)],
    }))
  }

  function removeDraftRow(rowIdx: number) {
    setDraft((prev) => ({
      ...prev,
      rows: prev.rows.length > 1 ? prev.rows.filter((_, idx) => idx !== rowIdx) : prev.rows,
    }))
  }

  async function handleSaveDesign(e: React.FormEvent) {
    e.preventDefault()
    if (saving) return
    setSaving(true)
    setError('')
    try {
      const res = await callPanel<{ ok: boolean; overview?: MeishuOverview }>('saveDesign', {
        title: draft.title.trim() || undefined,
        theme: draft.themeLabel,
        warehouseSku: draft.warehouseSku,
        trendListingId: draft.trendRef?.listingId,
        rows: draft.rows.map((r) => ({
          theme: draft.themeLabel,
          scenario: r.scenario,
          warehouseSkus: draft.warehouseSku ? [draft.warehouseSku] : [],
          costPlain: r.costPlain.trim() === '' ? undefined : Number(r.costPlain),
          costCustom: r.costCustom.trim() === '' ? null : Number(r.costCustom),
          doubleSided: r.doubleSided,
          variantDesign: r.variantDesign,
          textTemplates: r.textTemplates,
          bgPrompts: r.bgPrompts,
          tags: r.tags,
        })),
      })
      if (res.overview) applyOverview(res.overview)
      else await loadOverview()
      setShowForm(false)
      const themeList = overview?.themes?.themes || []
      const firstSku = overview?.catalog.items[0]?.primaryCode || ''
      setDraft(emptyDraft(firstSku, themeList, findCatalogCosts(firstSku)))
    } catch (err) {
      setError(errorText(err))
    } finally {
      setSaving(false)
    }
  }

  async function handleStatusChange(plan: DesignPlan, status: DesignStatus) {
    setSaving(true)
    setError('')
    try {
      const res = await callPanel<{ ok: boolean; overview?: MeishuOverview }>('updateDesignStatus', {
        designId: plan.id,
        status,
      })
      if (res.overview) applyOverview(res.overview)
      else await loadOverview()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setSaving(false)
    }
  }

  async function handleDeleteDesign(plan: DesignPlan) {
    setSaving(true)
    setError('')
    try {
      const res = await callPanel<{ ok: boolean; overview?: MeishuOverview }>('deleteDesign', {
        designId: plan.id,
      })
      if (res.overview) applyOverview(res.overview)
      else await loadOverview()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setSaving(false)
    }
  }

  function discussTrendInChat(item: TrendRecommendation) {
    const sku = item.ownProducts[0]
      ? `${item.ownProducts[0].salesName.split(/\r?\n/)[0]}（仓库 SKU：${item.ownProducts[0].primaryCode}）`
      : '仓库已有货物'
    void w
      .send(
        `请先调用 meishu_list_themes 与 meishu_list_own_catalog，结合竞品趋势「${item.title}」和自家货物 ${sku}，按「店铺设计表」格式选思维导图主题与细分场景出新品方案并用 meishu_save_design_plan 保存；回复只输出设计表内容加一句结论。`,
      )
      .catch(w.report)
  }

  function discussDesignInChat(plan: DesignPlan) {
    void w
      .send(
        `请按「店铺设计表」格式优化方案「${plan.title}」（自家货物：${plan.ownProduct.salesName.split(/\r?\n/)[0]} / ${plan.ownProduct.primaryCode}），从思维导图配置核对主题、细分场景、文字模板、背景提示词和 TAG，并按公式核对标价；回复只输出设计表内容加一句结论。`,
      )
      .catch(w.report)
  }

  async function handlePrepareMockup(plan: DesignPlan) {
    if (mockupJobsByPlan[plan.id]?.status === 'running') return
    setMockupPlanId(plan.id)
    setMockupStage('preparing')
    setMockupPrep(null)
    setMockupError('')
    setError('')
    try {
      const res = await callPanel<
        MockupPrepareResult & { inProgress?: boolean; job?: MockupJobSnapshot }
      >('prepareMockup', { designId: plan.id })
      if (!mountedRef.current) return
      if (res.inProgress && res.job) {
        mergeJobSnapshot(res.job)
        handleCancelMockup()
        return
      }
      setMockupPrep(res)
      setMockupStage('ready')
    } catch (err) {
      if (!mountedRef.current) return
      setMockupPrep({ ok: false, message: errorText(err) })
      setMockupStage('ready')
    }
  }

  async function handleConfirmMockup(
    plan: DesignPlan,
    opts: { confirmationToken?: string | null; engravingText?: string },
  ) {
    if (mockupStage === 'generating' || mockupJobsByPlan[plan.id]?.status === 'running') return
    setMockupStage('generating')
    setMockupError('')
    setError('')
    try {
      const res = await callPanel<{
        ok: boolean
        started?: boolean
        inProgress?: boolean
        job?: MockupJobSnapshot
        message?: string
        overview?: MeishuOverview
      }>('generateMockup', {
        designId: plan.id,
        confirm: true,
        confirmationToken: opts.confirmationToken,
        overrides: opts.engravingText ? { engravingText: opts.engravingText } : {},
        background: true,
      })
      if (!mountedRef.current) return
      if (!res.ok) {
        if (res.inProgress && res.job) {
          mergeJobSnapshot(res.job)
          handleCancelMockup()
          return
        }
        setMockupError(res.message || '生成效果图失败')
        setMockupStage('ready')
        return
      }
      if (res.job) mergeJobSnapshot(res.job)
      if (res.overview) applyOverview(res.overview)
      setMockupPlanId(null)
      setMockupPrep(null)
      setMockupStage('idle')
    } catch (err) {
      if (!mountedRef.current) return
      setMockupError(errorText(err))
      setMockupStage('ready')
    }
  }

  async function handleUpdateMockupRefs(plan: DesignPlan, patch: Record<string, unknown>) {
    if (mockupRefUpdating || mockupStage === 'generating' || mockupJobsByPlan[plan.id]?.status === 'running') {
      return
    }
    setMockupRefUpdating(true)
    setMockupError('')
    try {
      const res = await callPanel<
        MockupPrepareResult & { inProgress?: boolean; job?: MockupJobSnapshot }
      >('updateMockupRefs', {
        designId: plan.id,
        ...patch,
      })
      if (!mountedRef.current) return
      if (res.inProgress && res.job) {
        mergeJobSnapshot(res.job)
        handleCancelMockup()
        return
      }
      setMockupPrep(res)
      setMockupStage('ready')
    } catch (err) {
      if (!mountedRef.current) return
      setMockupError(errorText(err))
    } finally {
      if (mountedRef.current) setMockupRefUpdating(false)
    }
  }

  function handleCancelMockup() {
    setMockupPlanId(null)
    setMockupPrep(null)
    setMockupError('')
    setMockupRefUpdating(false)
    setMockupStage('idle')
  }

  async function handleRegenerateSlots(
    plan: DesignPlan,
    opts: { slotKeys: string[]; feedback: string; baseVersion: number },
  ) {
    if (mockupJobsByPlan[plan.id]?.status === 'running') return
    setError('')
    try {
      const res = await callPanel<{
        ok: boolean
        started?: boolean
        inProgress?: boolean
        job?: MockupJobSnapshot
        message?: string
        failedItems?: { slotKey?: string; slotLabel: string; error: string; keptPrevious?: boolean }[]
        overview?: MeishuOverview
      }>('regenerateMockupSlots', {
        designId: plan.id,
        slotKeys: opts.slotKeys,
        feedback: opts.feedback,
        baseVersion: opts.baseVersion,
        confirm: true,
        background: true,
      })
      if (!mountedRef.current) return
      if (!res.ok) {
        if (res.inProgress && res.job) {
          mergeJobSnapshot(res.job)
          return
        }
        const failedBySlot: Record<string, string> = {}
        for (const f of res.failedItems || []) {
          if (f.slotKey) failedBySlot[f.slotKey] = f.error
        }
        setMockupJobsByPlan((prev) => ({
          ...prev,
          [plan.id]: {
            jobId: prev[plan.id]?.jobId || `local_err_${Date.now()}`,
            designId: plan.id,
            kind: 'slots',
            status: 'failed',
            seq: (prev[plan.id]?.seq || 0) + 1,
            slotKeys: opts.slotKeys,
            feedback: opts.feedback,
            progressBySlot: {},
            error: res.message || '重新生成所选图失败',
            failedBySlot,
          },
        }))
        return
      }
      if (res.job) mergeJobSnapshot(res.job)
      if (res.overview) applyOverview(res.overview)
    } catch (err) {
      if (!mountedRef.current) return
      setMockupJobsByPlan((prev) => ({
        ...prev,
        [plan.id]: {
          jobId: prev[plan.id]?.jobId || `local_err_${Date.now()}`,
          designId: plan.id,
          kind: 'slots',
          status: 'failed',
          seq: (prev[plan.id]?.seq || 0) + 1,
          slotKeys: opts.slotKeys,
          feedback: opts.feedback,
          progressBySlot: {},
          error: errorText(err),
          failedBySlot: {},
        },
      }))
    }
  }

  function discussMockupInChat(plan: DesignPlan, prep?: MockupPrepareResult | null) {
    const extra = prep?.noReferenceImage
      ? '（尚未自动找到该商品的实物参考图，需要核对来源）'
      : prep?.realPhotosWarning
        ? `（${prep.realPhotosWarning}）`
        : ''
    void w
      .send(
        `请帮我为新品设计方案「${plan.title}」（ID：${plan.id}，自家货物：${plan.ownProduct.primaryCode}）调整 AI 效果图生图参数或实物参考图${extra}，先用 meishu_prepare_mockup 核对参考图和套图清单给我确认，我同意后再生成保存。`,
      )
      .catch(w.report)
  }

  async function handlePreviewMockup(
    plan: DesignPlan,
    mockup: DesignMockupRecord,
    item: DesignMockupItem,
  ) {
    const isAiSet = mockup.mode === 'ai-image' || Boolean(item.slotLabel)
    const title = isAiSet
      ? `${plan.title} · 效果图 v${mockup.version}（${item.slotLabel || item.sku}）`
      : `${plan.title} · 效果图 v${mockup.version}（${item.sku}）`
    const subtitle = isAiSet
      ? [
          item.source === 'shop-listing'
            ? item.listingId
              ? `店铺现有 Listing #${item.listingId} 实拍图`
              : '店铺现有实拍图'
            : `AI 生图（${item.allowText ? '允许文字' : '无文字'}）`,
          item.textWarning || '',
          item.workspaceRelPath,
        ]
          .filter(Boolean)
          .join(' · ')
      : [
          `模板「${item.template}」${item.examplePage ? `第 ${item.examplePage} 页` : ''}`,
          `刻字「${item.text}」`,
          item.workspaceRelPath,
        ]
          .filter(Boolean)
          .join(' · ')

    if (item.previewDataUrl) {
      setPreviewImage({ src: item.previewDataUrl, title, subtitle })
      return
    }
    const cached = item.workspaceRelPath ? mockupImageCache[item.workspaceRelPath] : ''
    if (cached) {
      setPreviewImage({ src: cached, title, subtitle })
      return
    }
    if (!item.workspaceRelPath) return
    try {
      const loaded = await callPanel<{ ok: boolean; dataUrl: string }>('readMockupImage', {
        relPath: item.workspaceRelPath,
      })
      if (loaded?.dataUrl) {
        setMockupImageCache((prev) => ({ ...prev, [item.workspaceRelPath]: loaded.dataUrl }))
        setPreviewImage({ src: loaded.dataUrl, title, subtitle })
      }
    } catch (err) {
      setError(errorText(err))
    }
  }

  const catalog = overview?.catalog
  const trends = overview?.trends
  const summary = trends?.summary
  const recommendations = trends?.recommendations || []
  const excludedUnowned = trends?.excludedUnowned || []
  const allDesigns = overview?.designs || []
  const filteredDesigns =
    designFilter === 'all' ? allDesigns : allDesigns.filter((d) => d.status === designFilter)
  const hasRunningMockupJob = Object.values(mockupJobsByPlan).some((j) => j?.status === 'running')

  return (
    <div className="panel-scroll orders">
      <div>
        <h2 className="panel-heading">
          <Palette />
          店铺设计
          <IconButton
            label="刷新趋势与设计"
            disabled={loading || capturing || syncing}
            onClick={() => void loadOverview()}
          >
            {loading ? <LoaderCircle className="animate-spin" /> : <RefreshCw />}
          </IconButton>
        </h2>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {w.shop && <small>{label(w.shop)}</small>}
          {catalog && (
            <small className="!text-[var(--accent)]">
              <PackageCheck className="mr-0.5 inline !w-3 !h-3 align-[-2px]" />
              {catalog.totalProducts > 0
                ? `自家已有货物 ${catalog.totalProducts} 款（本店在售 ${catalog.shopMatchedCount}）`
                : '未导入自家产品表'}
            </small>
          )}
        </div>
      </div>

      {/* 子页签 */}
      <div
        className="design-sections flex flex-wrap gap-1 border-b border-[var(--line)]"
        role="tablist"
        aria-label="美术功能分区"
      >
        <button
          type="button"
          role="tab"
          aria-selected={section === 'trends'}
          onClick={() => setSection('trends')}
          className={`flex items-center gap-1.5 border-b-2 px-2.5 py-1.5 text-[12px] ${
            section === 'trends'
              ? 'border-[var(--accent)] font-semibold text-[var(--foreground)]'
              : 'border-transparent text-[var(--muted)]'
          }`}
        >
          <TrendingUp className="!w-3.5 !h-3.5" />
          竞品趋势
          {summary ? <span className="count">{summary.matchedOwnCount}</span> : null}
        </button>
        <button
          type="button" role="tab" aria-selected={section === 'sales'}
          onClick={() => setSection('sales')}
          className={`flex items-center gap-1.5 border-b-2 px-2.5 py-1.5 text-[12px] ${
            section === 'sales' ? 'border-[var(--accent)] font-semibold text-[var(--foreground)]'
              : 'border-transparent text-[var(--muted)]'
          }`}
        >
          <ChartColumn className="!w-3.5 !h-3.5" />
          本店销量
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={section === 'designs'}
          onClick={() => setSection('designs')}
          className={`flex items-center gap-1.5 border-b-2 px-2.5 py-1.5 text-[12px] ${
            section === 'designs'
              ? 'border-[var(--accent)] font-semibold text-[var(--foreground)]'
              : 'border-transparent text-[var(--muted)]'
          }`}
        >
          <Sparkles className="!w-3.5 !h-3.5" />
          新品设计
          <span className="count">{allDesigns.length}</span>
          {hasRunningMockupJob && (
            <LoaderCircle
              className="!w-3 !h-3 animate-spin text-[var(--accent)]"
              aria-label="后台生图中"
            />
          )}
        </button>
      </div>

      {error && (
        <p className="error text-[12px]" role="alert">
          {error}
        </p>
      )}

      {captchaNotice && (
        <div className="order-warning flex items-start gap-2 text-[12px]" role="alert">
          <AlertTriangle className="mt-0.5 !w-4 !h-4 shrink-0 text-[#b15039]" />
          <div className="min-w-0 flex-1">
            <strong>遇到 Etsy 验证码，已暂停采集</strong>
            <p className="mt-0.5 text-[11px] text-[var(--muted)]">{captchaNotice}</p>
          </div>
        </div>
      )}

      {captureNotice && section !== 'designs' && <small role="status">{captureNotice}</small>}
      {section !== 'sales' && catalog?.warnings?.map((warn, i) => (
        <p key={i} className="order-warning text-[11.5px]">
          {warn}
        </p>
      ))}

      {section === 'sales' && (
        <ShopSales trends={trends} syncing={syncing} busy={loading || capturing || syncing}
          onSync={syncSales} topic={lastTopic} capturing={capturing}
          onRegenerate={() => lastTopic ? void handleCapture(lastTopic) : setSection('trends')}
          onSearch={(title) => { setCaptureQuery(title); setSection('trends') }} />
      )}

      {section === 'trends' && (
        <div className="flex flex-col gap-2.5">
          {/* 采集 Etsy 公开页快照 */}
          <form onSubmit={(e) => { e.preventDefault(); void handleCapture(captureQuery.trim() || lastTopic) }} className="flex flex-col gap-1.5">
            <div className="search">
              <Search />
              <input
                value={captureQuery}
                onChange={(e) => setCaptureQuery(e.target.value)}
                placeholder={lastTopic ? '上次主题 · ' + lastTopic : '输入 Etsy 关键词或公开店铺/商品链接'}
                aria-label="输入 Etsy 关键词或公开链接"
                disabled={capturing}
              />
            </div>
            <div className="flex items-center gap-2">
              <button
                type="submit"
                className="primary !px-2.5 !py-1 !text-[11.5px]"
                disabled={capturing || syncing || (!captureQuery.trim() && !lastTopic)}
              >
                {capturing ? (
                  <>
                    <LoaderCircle className="!w-3.5 !h-3.5 animate-spin" />
                    采集中…
                  </>
                ) : (
                  <>
                    <TrendingUp className="!w-3.5 !h-3.5" />
                    {captureQuery.trim() || !lastTopic ? '生成产品趋势' : '重新生成趋势'}
                  </>
                )}
              </button>
              <small className="min-w-0 flex-1 !text-[10px]">
                近 7 天 · Etsy 公开数据 · 遇验证暂停
              </small>
            </div>
          </form>

          {/* 趋势概览与筛选（潜力 / 稳定 / 乏力） */}
          {summary && (
            <div className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center gap-1">
                {(
                  [
                    ['all', '全部', summary.matchedOwnCount],
                    ['potential', '潜力', summary.potential],
                    ['stable', '稳定', summary.stable],
                    ['fading', '乏力', summary.fading],
                  ] as const
                ).map(([key, name, count]) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={trendFilter === key}
                    onClick={() => setTrendFilter(key)}
                    className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] ${
                      trendFilter === key
                        ? 'border-[var(--accent)] bg-[var(--tint)] font-semibold text-[var(--accent)]'
                        : 'border-[var(--line)] bg-[var(--background)] text-[var(--muted)]'
                    }`}
                  >
                    {name}
                    <span className="tabular-nums">{count}</span>
                  </button>
                ))}
                {summary.daysCovered > 0 && (
                  <small className="ml-auto !text-[10.5px]">
                    已追踪 {summary.daysCovered} 天
                  </small>
                )}
              </div>

              {trends && trends.queries.length > 1 && (
                <select
                  aria-label="按监控关键词筛选"
                  disabled={capturing || syncing}
                  value={queryFilter}
                  onChange={(e) => setQueryFilter(e.target.value)}
                  className="rounded-md border border-[var(--line)] bg-[var(--background)] px-2 py-1 text-[11.5px]"
                >
                  <option value="">全部监控主题（{trends.queries.length}）</option>
                  {trends.queries.map((q) => (
                    <option key={q.query} value={q.query}>
                      {q.query}（{q.days} 天）
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

          {trends?.warnings
            ?.filter((msg) => !catalog?.warnings?.includes(msg))
            .map((msg, idx) => (
              <p key={idx} className="hint text-[11px]">
                {msg}
              </p>
            ))}

          {/* 仅推荐自家已有货物的趋势卡片 */}
          {recommendations.length > 0 ? (
            <div className="flex flex-col gap-2">
              {recommendations.map((item) => (
                <TrendCard
                  key={item.listingId}
                  item={item}
                  busy={saving || w.working}
                  onCreateDesign={startDesignFromTrend}
                  onDiscuss={discussTrendInChat}
                />
              ))}
            </div>
          ) : (
            !loading && (
              <div className="order-record flex flex-col gap-2 text-[12px]">
                <p className="text-[var(--muted)]">
                  {summary && summary.totalObserved > 0
                    ? '当前筛选下没有匹配自家已有货物的竞品趋势。'
                    : '暂无多日竞品快照。输入关键词采集公开页快照，或直接在左侧让美术分析本店产品。'}
                </p>
                {catalog && catalog.totalProducts > 0 && (
                  <button
                    type="button"
                    className="secondary self-start !px-2.5 !py-1 !text-[11px]"
                    disabled={w.working}
                    onClick={() =>
                      void w
                        .send(
                          '请先查看本店的产品表与已有货物目录（meishu_list_own_catalog），给我建议 3 个值得持续追踪的 Etsy 竞品关键词。',
                        )
                        .catch(w.report)
                    }
                  >
                    <Sparkles className="!w-3 !h-3" />
                    让美术推荐监控关键词
                  </button>
                )}
              </div>
            )
          )}

          {/* 透明展示被排除的非自家货物（绝不推荐） */}
          {excludedUnowned.length > 0 && (
            <details className="order-group">
              <summary>
                未匹配自家货物（不推荐）<span>{excludedUnowned.length}</span>
              </summary>
              <div className="mt-2 flex flex-col gap-1.5">
                <small>以下竞品在自家产品表/仓库暂无对应货物，已自动过滤不予推荐：</small>
                {excludedUnowned.map((item) => (
                  <div
                    key={item.listingId}
                    className="border-t border-[var(--line)] pt-1.5 text-[11px]"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="min-w-0 flex-1 text-[var(--muted)]">{item.title}</span>
                      <span className="shrink-0 text-[10px] text-[var(--muted)]">
                        {item.trendLabel}
                      </span>
                    </div>
                    <small>{item.excludeReason}</small>
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
      )}

      {section === 'designs' && (
        <div className="flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              className="primary !px-2.5 !py-1 !text-[11.5px]"
              disabled={saving || !catalog?.items?.length}
              title={!catalog?.items?.length ? '请先在设置中导入产品表' : '基于自家已有货物新建方案'}
              onClick={startBlankDesign}
            >
              <Plus className="!w-3.5 !h-3.5" />
              新建设计方案
            </button>
            <div className="ml-auto flex items-center gap-1">
              {(
                [
                  ['all', '全部'],
                  ['draft', '草稿'],
                  ['approved', '已采纳'],
                  ['archived', '归档'],
                ] as const
              ).map(([key, name]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={designFilter === key}
                  onClick={() => setDesignFilter(key)}
                  className={`rounded border px-1.5 py-0.5 text-[10.5px] ${
                    designFilter === key
                      ? 'border-[var(--accent)] bg-[var(--tint)] font-semibold text-[var(--accent)]'
                      : 'border-[var(--line)] bg-[var(--background)] text-[var(--muted)]'
                  }`}
                >
                  {name}
                </button>
              ))}
            </div>
          </div>

          {/* 新建新品设计方案表单（按店铺设计表 + 思维导图配置） */}
          {showForm && (() => {
            const themeList = overview?.themes?.themes || []
            const activeTheme = themeList.find((t) => t.id === draft.themeId) || null
            const scenarios = activeTheme?.scenarios || []
            const nextHoliday = overview?.themes?.upcomingHolidays?.[0] || null
            return (
              <form onSubmit={handleSaveDesign} className="order-record flex flex-col gap-2">
                <strong className="text-[12.5px]">新建新品设计方案（店铺设计表）</strong>

                {draft.trendRef && (
                  <div className="rounded bg-[var(--tint)] px-2 py-1 text-[11px] text-[var(--accent)]">
                    参考竞品：{draft.trendRef.title}（{draft.trendRef.trendLabel}）
                  </div>
                )}

                <label className="text-[11px] text-[var(--muted)]">
                  自家仓库货物 *
                  <select
                    required
                    value={draft.warehouseSku}
                    onChange={(e) => handleSelectProduct(e.target.value)}
                    className={fieldClass}
                  >
                    <option value="">请选择产品表/仓库已有货物</option>
                    {(catalog?.items || []).map((item) => (
                      <option key={item.id} value={item.primaryCode}>
                        {item.salesName.split(/\r?\n/)[0]} — {item.primaryCode}
                        {item.costs?.plain != null ? `（成本 ${item.costs.plain}）` : ''}
                        {item.inShop ? '（在售）' : ''}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="text-[11px] text-[var(--muted)]">
                  主题（思维导图）
                  <select
                    value={draft.themeId}
                    onChange={(e) => handleSelectTheme(e.target.value)}
                    className={fieldClass}
                  >
                    <option value="">请选择主题</option>
                    {themeList.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </label>

                {nextHoliday && (
                  <small className="!text-[10.5px] text-[var(--muted)]">
                    临近节日参考：{nextHoliday.scenarioLabel}（{nextHoliday.date}，距今{' '}
                    {nextHoliday.daysAway} 天）
                  </small>
                )}

                <label className="text-[11px] text-[var(--muted)]">
                  方案标题（留空自动用 主题｜细分场景）
                  <input
                    value={draft.title}
                    onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                    placeholder="例如：Housewarming｜派对聚餐3件套"
                    className={fieldClass}
                  />
                </label>

                {draft.rows.map((row, rowIdx) => (
                  <div
                    key={rowIdx}
                    className="flex flex-col gap-1.5 rounded border border-[var(--line)] bg-[var(--sidebar)] p-2"
                  >
                    <div className="flex items-center justify-between gap-1 text-[11px]">
                      <span className="font-semibold text-[var(--foreground)]">
                        设计行 #{rowIdx + 1}
                      </span>
                      {draft.rows.length > 1 && (
                        <button
                          type="button"
                          className="text-[10.5px] text-[#b15039] hover:underline"
                          onClick={() => removeDraftRow(rowIdx)}
                        >
                          移除行
                        </button>
                      )}
                    </div>

                    {scenarios.length > 0 && (
                      <label className="text-[10.5px] text-[var(--muted)]">
                        导图细分场景
                        <select
                          value={row.scenarioId}
                          onChange={(e) => handleSelectRowScenario(rowIdx, e.target.value)}
                          className={fieldClass}
                        >
                          <option value="">选择场景自动带出关键词与元素</option>
                          {scenarios.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}

                    <label className="text-[10.5px] text-[var(--muted)]">
                      细分场景 + 产品组合 *
                      <input
                        required
                        value={row.scenario}
                        onChange={(e) => updateDraftRow(rowIdx, { scenario: e.target.value })}
                        placeholder="如：「派对聚餐3件套」披萨刀 + 开瓶器 + 冰淇淋勺"
                        className={fieldClass}
                      />
                    </label>

                    <div className="grid grid-cols-3 gap-1.5">
                      <label className="text-[10.5px] text-[var(--muted)]">
                        不定制成本
                        <input
                          value={row.costPlain}
                          onChange={(e) => updateDraftRow(rowIdx, { costPlain: e.target.value })}
                          placeholder="如 8.69"
                          className={fieldClass}
                        />
                      </label>
                      <label className="text-[10.5px] text-[var(--muted)]">
                        定制成本（空=待补）
                        <input
                          value={row.costCustom}
                          onChange={(e) => updateDraftRow(rowIdx, { costCustom: e.target.value })}
                          placeholder="待补"
                          className={fieldClass}
                        />
                      </label>
                      <label className="text-[10.5px] text-[var(--muted)]">
                        双面雕刻
                        <input
                          value={row.doubleSided}
                          onChange={(e) => updateDraftRow(rowIdx, { doubleSided: e.target.value })}
                          placeholder="如 13.5/45"
                          className={fieldClass}
                        />
                      </label>
                    </div>

                    <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] text-[var(--muted)] tabular-nums">
                      <span>
                        70%off：{ceil1Preview(row.costPlain, 0.3)} /{' '}
                        {ceil1Preview(row.costCustom, 0.3)}
                      </span>
                      <span>
                        75%off：{ceil1Preview(row.costPlain, 0.25)} /{' '}
                        {ceil1Preview(row.costCustom, 0.25)}
                      </span>
                    </div>

                    <label className="text-[10.5px] text-[var(--muted)]">
                      变体设计
                      <input
                        value={row.variantDesign}
                        onChange={(e) => updateDraftRow(rowIdx, { variantDesign: e.target.value })}
                        placeholder="自定义文字＋祝福文字模板"
                        className={fieldClass}
                      />
                    </label>

                    <label className="text-[10.5px] text-[var(--muted)]">
                      文字模板（从关键词选，用 / 分隔）
                      <input
                        value={row.textTemplates}
                        onChange={(e) => updateDraftRow(rowIdx, { textTemplates: e.target.value })}
                        placeholder="New Home / Home Sweet Home"
                        className={fieldClass}
                      />
                    </label>

                    <label className="text-[10.5px] text-[var(--muted)]">
                      背景提示词（从元素选，用 、 分隔）
                      <input
                        value={row.bgPrompts}
                        onChange={(e) => updateDraftRow(rowIdx, { bgPrompts: e.target.value })}
                        placeholder="房屋剪影、爱心、餐具"
                        className={fieldClass}
                      />
                    </label>

                    <label className="text-[10.5px] text-[var(--muted)]">
                      TAG（英文，用 / 分隔）
                      <input
                        value={row.tags}
                        onChange={(e) => updateDraftRow(rowIdx, { tags: e.target.value })}
                        placeholder="housewarming gift / new home gift"
                        className={fieldClass}
                      />
                    </label>
                  </div>
                ))}

                <div className="flex items-center gap-1.5 pt-1">
                  <button
                    type="button"
                    className="secondary !px-2 !py-1 !text-[11px]"
                    disabled={saving}
                    onClick={addDraftRow}
                  >
                    <Plus className="!w-3 !h-3" />
                    同主题加一行
                  </button>
                  <button
                    type="button"
                    className="secondary ml-auto !px-2.5 !py-1 !text-[11.5px]"
                    disabled={saving}
                    onClick={() => setShowForm(false)}
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    className="primary !px-2.5 !py-1 !text-[11.5px]"
                    disabled={
                      saving || !draft.warehouseSku || !draft.rows.some((r) => r.scenario.trim())
                    }
                  >
                    {saving ? '保存中…' : '保存方案'}
                  </button>
                </div>
              </form>
            )
          })()}

          {filteredDesigns.length > 0 ? (
            <div className="flex flex-col gap-2">
              {filteredDesigns.map((plan) => (
                <DesignCard
                  key={plan.id}
                  plan={plan}
                  busy={saving || w.working}
                  mockupStage={mockupPlanId === plan.id ? mockupStage : 'idle'}
                  mockupPrep={mockupPlanId === plan.id ? mockupPrep : null}
                  mockupError={mockupPlanId === plan.id ? mockupError : ''}
                  mockupJob={mockupJobsByPlan[plan.id] || null}
                  mockupRefUpdating={mockupPlanId === plan.id ? mockupRefUpdating : false}
                  onUpdateStatus={handleStatusChange}
                  onDelete={handleDeleteDesign}
                  onOpenFile={
                    w.api.openWorkspacePath
                      ? (relPath) => void w.api.openWorkspacePath(relPath).catch(w.report)
                      : undefined
                  }
                  onRevealFile={
                    w.api.revealWorkspacePath
                      ? (relPath) => void w.api.revealWorkspacePath!(relPath).catch(w.report)
                      : undefined
                  }
                  onDiscuss={discussDesignInChat}
                  onPrepareMockup={(p) => void handlePrepareMockup(p)}
                  onConfirmMockup={(p, opts) => void handleConfirmMockup(p, opts)}
                  onUpdateMockupRefs={(p, patch) => handleUpdateMockupRefs(p, patch)}
                  onCancelMockup={handleCancelMockup}
                  onDiscussMockup={discussMockupInChat}
                  onRegenerateSlots={(p, opts) => void handleRegenerateSlots(p, opts)}
                  onPreviewMockup={(p, mk, item) => void handlePreviewMockup(p, mk, item)}
                  onPreviewDataUrl={setPreviewImage}
                />
              ))}
            </div>
          ) : (
            !showForm && (
              <p className="empty-small">
                {allDesigns.length ? '当前状态筛选下暂无方案' : '暂无已保存的新品设计方案'}
              </p>
            )
          )}
        </div>
      )}

      {previewImage && <ImageDialog image={previewImage} close={() => setPreviewImage(null)} />}
    </div>
  )
}
