import { useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  Check,
  ExternalLink,
  FileText,
  FolderOpen,
  History,
  Image as ImageIcon,
  Images,
  LoaderCircle,
  MessageSquare,
  Minus,
  PackageCheck,
  RefreshCw,
  Sparkles,
  Trash2,
  TrendingDown,
  TrendingUp,
  Upload,
  ZoomIn,
} from 'lucide-react'

export type TrendKind = 'potential' | 'stable' | 'fading'
export type DesignStatus = 'draft' | 'approved' | 'archived'

export type ProductCosts = {
  plain: number | null
  custom: number | null
}

export type OwnProductSummary = {
  id: string
  salesName: string
  warehouseSku: string
  primaryCode: string
  warehouseCodes?: string[]
  inWarehouse: boolean
  inShop: boolean
  shopOrderCount?: number
  specs?: Record<string, string>
  costs?: ProductCosts
  score?: number
  matchedBy?: string | null
}

export type DesignThemeScenario = {
  id: string
  nameEn: string
  nameZh: string
  label: string
  holiday?: { type: string; month: number; day?: number; weekday?: number; nth?: number; note?: string }
  keywords: string[]
  elements: string[]
}

export type DesignThemeItem = {
  id: string
  nameEn: string
  nameZh: string
  label: string
  scenarios: DesignThemeScenario[]
  popularTags: string[]
  normalTags: string[]
}

export type UpcomingHolidayItem = {
  themeId: string
  themeLabel: string
  scenarioId: string
  scenarioLabel: string
  date: string
  daysAway: number
}

export type DesignThemesConfig = {
  version: number
  title?: string
  themes: DesignThemeItem[]
  commonTags: string[]
  asOf?: string
  upcomingHolidays?: UpcomingHolidayItem[]
}

export type DesignSheetRow = {
  theme: string
  scenario: string
  warehouseSkus?: string[]
  costPlain: number | null
  costCustom: number | null
  price70Plain: number | null
  price70Custom: number | null
  price75Plain: number | null
  price75Custom: number | null
  doubleSided: string
  customCostPending?: boolean
  variantDesign: string
  textTemplates: string[]
  bgPrompts: string[]
  tags: string[]
  legacy?: boolean
}

export type TrendHistoryPoint = {
  date: string
  rank: number | null
  reviews: number | null
  favorites: number | null
  inCarts: number | null
  recentSales: number | null
  price: number | null
}

export type TrendRecommendation = {
  listingId: string
  title: string
  url: string
  shopName: string | null
  price: number | null
  currency: string
  badges: string[]
  tags?: string[]
  query?: string
  trend: TrendKind
  trendLabel: string
  confidence: 'multi-day' | 'single-day'
  daysObserved: number
  spanDays: number
  firstDate: string
  latestDate: string
  metrics: {
    reviews: number | null
    reviewDelta: number | null
    reviewsPerDay: number | null
    favorites: number | null
    favoriteDelta: number | null
    inCarts: number | null
    inCartsDelta: number | null
    recentSales: number | null
    recentSalesDelta: number | null
    rank: number | null
    rankDelta: number | null
    velocityRatio: number | null
  }
  reasons: string[]
  history: TrendHistoryPoint[]
  ownedMatch: true
  recommendable: true
  ownProducts: OwnProductSummary[]
  advice: string
}

export type ExcludedTrendItem = {
  listingId: string
  title: string
  url: string
  shopName: string | null
  price: number | null
  currency: string
  trend: TrendKind
  trendLabel: string
  daysObserved: number
  ownedMatch: false
  recommendable: false
  excludeReason: string
}

export type SalesProduct = { key: string; title: string; units: number; orders: number }
export type WeeklySales = {
  asOf: string
  stale: boolean
  days: { date: string; units: number; orders: number }[]
  units: number
  orders: number
  revenue: number | null
  currency: string
  products: SalesProduct[]
  listings: SalesProduct[]
  missingListingUnits: number
  excluded: number
}

export type TrendAnalysis = {
  sales?: WeeklySales | null
  nextSteps?: string[]
  latestQuery?: string
  catalog: {
    source: string
    sheetPath: string | null
    totalProducts: number
    warehouseCount: number
    shopMatchedCount: number
  }
  summary: {
    totalObserved: number
    matchedOwnCount: number
    excludedUnownedCount: number
    potential: number
    stable: number
    fading: number
    allPotential: number
    allStable: number
    allFading: number
    daysCovered: number
    dates: string[]
    singleDayOnly: boolean
    trendFilter: string
  }
  queries: { query: string; days: number; latestDate: string | null }[]
  recommendations: TrendRecommendation[]
  excludedUnowned?: ExcludedTrendItem[]
  warnings: string[]
  updatedAt: string | null
}

export type DesignMockupItem = {
  index: number
  slotKey?: string
  slotLabel?: string
  shortLabel?: string
  source?: 'ai' | 'shop-listing' | string
  allowText?: boolean | null
  status?: 'done' | 'failed'
  error?: string | null
  sku: string
  template: string
  examplePage?: number | null
  text: string
  font?: string
  design?: string
  workspaceRelPath: string
  fileName?: string
  mimeType?: string
  canvaDesignPath?: string | null
  canvaDesignUrl?: string | null
  placementWarning?: string | null
  textWarning?: string | null
  textCheck?: {
    checked?: boolean
    passed?: boolean
    hasAnyText?: boolean
    detectedText?: string
    retried?: boolean
  } | null
  listingId?: string | null
  listingTitle?: string | null
  listingUrl?: string | null
  imagePosition?: number | null
  alt?: string | null
  fileExists?: boolean
  previewDataUrl?: string | null
  regenerated?: boolean
  reusedFromVersion?: number | null
  revisedFromVersion?: number | null
  revisionFeedback?: string | null
  keptPreviousOnFailure?: boolean
  regenError?: string | null
}

export type SlotRegenProgress = {
  stage: 'queued' | 'generating' | 'checking' | 'retrying' | 'done' | 'failed'
  slotKey: string
  slotLabel?: string
  error?: string
}

export type MockupJobSnapshot = {
  jobId: string
  designId: string
  shopKey?: string
  sessionId?: string | null
  kind: 'full' | 'slots'
  status: 'running' | 'done' | 'failed'
  seq: number
  baseVersion?: number | null
  targetVersion?: number | null
  slotKeys: string[]
  feedback?: string
  progressBySlot: Record<string, SlotRegenProgress>
  startedAt?: string
  updatedAt?: string
  finishedAt?: string | null
  resultVersion?: number | null
  partialFailure?: boolean
  error?: string
  code?: string | null
  failedItems?: { slotKey?: string; slotLabel: string; error: string; keptPrevious?: boolean }[]
  failedBySlot?: Record<string, string>
  keptPrevious?: boolean
}

export type SlotRegenState = {
  running: boolean
  slotKeys: string[]
  progressBySlot: Record<string, SlotRegenProgress>
  error?: string
  failedBySlot?: Record<string, string>
}

export type DesignMockupRecord = {
  id: string
  version: number
  mode?: 'ai-image' | 'canva' | string
  channel?: string | null
  channelLabel?: string | null
  createdAt: string
  canvaDesignName: string
  canvaDesignPath?: string | null
  canvaDesignUrl?: string | null
  workspaceDirRel?: string | null
  workspaceRelPath: string
  referenceImage?: {
    sku?: string
    source?: string
    sourceLabel?: string
    title?: string
    url?: string
    workspaceRelPath?: string
  } | null
  revision?: {
    baseVersion?: number
    selectedSlotKeys?: string[]
    regeneratedSlotKeys?: string[]
    reusedSlotKeys?: string[]
    failedSlotKeys?: string[]
    feedback?: string
  } | null
  summary?: {
    totalSlots?: number
    aiTotal?: number
    aiSucceeded?: number
    aiFailed?: number
    realPhotoCount?: number
    textCheckWarnings?: number
    regeneratedCount?: number
    reusedCount?: number
    failedRetainedCount?: number
  } | null
  failedItems?: { slotKey?: string; slotLabel: string; error: string; keptPrevious?: boolean }[]
  realPhotosWarning?: string | null
  items: DesignMockupItem[]
  previewDataUrl?: string | null
}

export type PreparedMockupItem = {
  sku: string
  status: 'matched'
  kind?: 'template' | 'order-design'
  designId?: string
  source?: string
  remembered?: boolean
  sourceOrderId?: string | null
  visualScore?: number | null
  pieces?: number
  text: string
  template: string
  templateUrl?: string
  examplePage?: number | null
  fontPage?: number | null
  designPage?: number | null
  canvaFont?: number | null
  canvaDesign?: number | null
  font?: string
  design?: string
  previewDataUrl?: string | null
}

export type OwnProductImageRef = {
  url?: string | null
  upgradeUrl?: string | null
  dataUrl?: string | null
  source?: string | null
  sku?: string
  title?: string
  listingId?: string | null
}

export type MockupDesignCandidate = {
  designId: string
  name: string
  label?: string
  url: string
  kind?: 'order-design' | 'template'
  examplePage?: number
  matchedOrderId?: string | null
  matchReasons?: string[]
  score?: number
  visualScore?: number | null
  visualMatched?: boolean | null
  visualReason?: string | null
  thumbnailUrl?: string | null
  thumbnailDataUrl?: string | null
  source?: string
}

export type MockupNeedsDesignConfirmationItem = {
  sku: string
  status: 'needs_design_confirmation'
  ownProductImage?: OwnProductImageRef | null
  evidence?: {
    matchType?: string
    matchedShopSkus?: string[]
    orderIds?: string[]
    listingIds?: string[]
    searchedOrderIds?: string[]
    dxmScannedPackages?: number
    visualCompared?: boolean
  } | null
  candidates: MockupDesignCandidate[]
  reason?: string
}

export type MockupNeedsSelectionItem = {
  sku: string
  status: 'needs_page_selection'
  candidates?: { name: string; label?: string; url: string }[]
  reason?: string
}

export type PlannedAiSlot = {
  index: number
  slotKey: string
  slotLabel: string
  shortLabel: string
  allowText: boolean
  source: 'ai'
  description?: string
}

export type SourceListingInfo = {
  listingId: string
  title?: string
  url?: string
  sourceChannel?: string
  sourceLabel?: string
  matchStatus?: string
  photoCount?: number
}

export type ListingGalleryPhoto = {
  listingId?: string | null
  listingTitle?: string
  listingUrl?: string
  position?: number | null
  url: string
  thumbUrl?: string
  dataUrl?: string | null
  alt?: string
  isChartOrText?: boolean
  sourceChannel?: string
  sourceLabel?: string
}

export type CandidateShopListing = {
  listingId: string
  title: string
  url?: string
  thumbUrl?: string
  thumbDataUrl?: string | null
  score?: number
  exactSkuMatch?: boolean
  strongProductMatch?: boolean
  subtypeConflict?: boolean
  matchReason?: string
  selected?: boolean
}

export type RealPhotoPreview = {
  index: number
  slotKey: string
  slotLabel: string
  shortLabel: string
  source: 'shop-listing' | 'user-upload' | string
  sourceChannel?: string
  sourceLabel?: string
  listingId?: string | null
  listingTitle?: string | null
  listingUrl?: string | null
  imagePosition?: number | null
  alt?: string | null
  url?: string
  dataUrl?: string | null
  workspaceRelPath?: string | null
  fileName?: string | null
}

export type MockupPrepareResult = {
  ok: boolean
  mode?: 'ai-image' | 'canva' | string
  code?: string
  canGenerate?: boolean
  channelUnavailable?: boolean
  noReferenceImage?: boolean
  captcha?: boolean
  channel?: string | null
  channelLabel?: string | null
  channelVersion?: string | null
  browserNotOpen?: boolean
  loginRequired?: boolean
  noTemplate?: boolean
  stage?: 'awaiting_confirmation' | 'awaiting_design_confirmation' | 'inspect_template' | null
  sessionId?: string | null
  designId?: string
  designTitle?: string
  confirmationToken?: string | null
  targetDirRel?: string
  nextVersion?: number
  skus?: string[]
  sampleText?: string
  sourceListing?: SourceListingInfo | null
  listingGalleryPhotos?: ListingGalleryPhoto[]
  candidateListings?: CandidateShopListing[]
  matchStatus?: 'matched' | 'ambiguous' | 'not_found' | 'manual' | string
  matchReason?: string | null
  listingSourceChannel?: string | null
  adsAvailable?: boolean
  adsNotice?: string | null
  referenceImage?:
    | (OwnProductImageRef & {
        sourceChannel?: string
        sourceLabel?: string
        matchType?: string
        listingId?: string | null
        listingTitle?: string | null
        listingUrl?: string | null
        imagePosition?: number | null
        workspaceRelPath?: string | null
        fileName?: string | null
      })
    | null
  plannedSlots?: PlannedAiSlot[]
  realPhotos?: RealPhotoPreview[]
  realPhotosWarning?: string | null
  matchedItems?: PreparedMockupItem[]
  needsDesignConfirmationItems?: MockupNeedsDesignConfirmationItem[]
  needsSelectionItems?: MockupNeedsSelectionItem[]
  missingItems?: { sku: string; reason?: string }[]
  confirmationChecklist?: string[] | string
  message?: string
}

export type DesignPlan = {
  id: string
  title: string
  theme?: string
  rows?: DesignSheetRow[]
  status: DesignStatus
  statusLabel: string
  createdAt: string
  updatedAt: string
  ownProduct: OwnProductSummary
  trendRef?: {
    listingId: string | null
    title: string
    url: string | null
    trend: TrendKind
    trendLabel: string
    latestDate: string | null
  } | null
  positioning?: string
  visualSpec?: {
    style?: string
    colorPalette?: string
    typography?: string
    motif?: string
    layout?: string
    personalization?: string
  }
  copywriting?: {
    titleEn?: string
    titleZh?: string
    tags?: string[]
    bulletPoints?: string[]
  }
  differentiation?: string
  notes?: string
  workspaceRelPath?: string | null
  mockups?: DesignMockupRecord[]
}

export type MeishuOverview = {
  shop: { envId: string | null; name: string; displayName: string; folder: string }
  catalog: {
    source: string
    sheetPath: string | null
    totalProducts: number
    warehouseCount: number
    shopMatchedCount: number
    items: OwnProductSummary[]
    warnings: string[]
  }
  themes?: DesignThemesConfig
  trends: TrendAnalysis
  designs: DesignPlan[]
  mockupJobs?: Record<string, MockupJobSnapshot>
  updatedAt: string
}

export type CaptureResult = {
  ok: boolean
  captcha?: boolean
  url?: string
  message?: string
  overview?: MeishuOverview
}

const trendBadgeClass: Record<TrendKind, string> = {
  potential:
    'text-[var(--accent)] bg-[var(--tint)] border-[color-mix(in_srgb,var(--accent)_28%,transparent)]',
  stable: 'text-[var(--muted)] bg-[var(--soft)] border-[var(--line)]',
  fading:
    'text-[#b15039] bg-[color-mix(in_srgb,#b15039_12%,var(--background))] border-[color-mix(in_srgb,#b15039_30%,transparent)]',
}

const statusBadgeClass: Record<DesignStatus, string> = {
  draft: 'text-[var(--muted)] bg-[var(--soft)] border-[var(--line)]',
  approved:
    'text-[var(--accent)] bg-[var(--tint)] border-[color-mix(in_srgb,var(--accent)_28%,transparent)]',
  archived: 'text-[var(--muted)] bg-transparent border-[var(--line)]',
}

export function TrendBadge({ trend, label }: { trend: TrendKind; label: string }) {
  const Icon = trend === 'potential' ? TrendingUp : trend === 'fading' ? TrendingDown : Minus
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-semibold leading-none ${trendBadgeClass[trend]}`}
    >
      <Icon className="!w-3 !h-3" />
      {label}
    </span>
  )
}

export function TrendSparkline({
  history,
  trend,
}: {
  history: TrendHistoryPoint[]
  trend: TrendKind
}) {
  if (history.length < 2) return null
  // 优先画评论数曲线；无评论数据时画反向排名（越高越好）
  const reviews = history.map((h) => h.reviews)
  const useReviews = reviews.every((v) => typeof v === 'number')
  const values = useReviews
    ? (reviews as number[])
    : history.map((h) => (typeof h.rank === 'number' ? -h.rank : 0))
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min || 1
  const width = 56
  const height = 18
  const coords = values
    .map((v, idx) => {
      const x = (idx / (values.length - 1)) * (width - 4) + 2
      const y = height - 2 - ((v - min) / span) * (height - 4)
      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(' ')
  const tone =
    trend === 'potential'
      ? 'text-[var(--accent)]'
      : trend === 'fading'
        ? 'text-[#b15039]'
        : 'text-[var(--muted)]'
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className={`!w-14 !h-[18px] shrink-0 ${tone}`}
      role="img"
      aria-label={`${history.length} 天趋势折线`}
    >
      <polyline
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={coords}
      />
    </svg>
  )
}

function formatSigned(n: number | null, suffix = '') {
  if (n === null || n === undefined) return null
  if (n > 0) return `+${n}${suffix}`
  return `${n}${suffix}`
}

export function TrendCard({
  item,
  busy,
  onCreateDesign,
  onDiscuss,
}: {
  item: TrendRecommendation
  busy?: boolean
  onCreateDesign: (item: TrendRecommendation) => void
  onDiscuss: (item: TrendRecommendation) => void
}) {
  const primary = item.ownProducts[0]
  const m = item.metrics
  const metricParts = [
    m.rank != null && `排名 #${m.rank}${m.rankDelta ? ` (${formatSigned(m.rankDelta)})` : ''}`,
    m.reviews != null &&
      `评论 ${m.reviews}${m.reviewDelta != null && item.daysObserved > 1 ? ` (${formatSigned(m.reviewDelta)})` : ''}`,
    m.reviewsPerDay != null && item.daysObserved > 1 && `${m.reviewsPerDay}/天`,
    m.inCarts != null && `加购 ${m.inCarts}+`,
    item.price != null && `$${item.price.toFixed(2)}`,
  ].filter(Boolean)

  return (
    <article className="order-record flex flex-col gap-2" data-trend={item.trend}>
      <div className="flex items-start gap-2">
        <strong className="min-w-0 flex-1 text-[12px] font-semibold leading-snug">
          {item.title}
        </strong>
        <TrendBadge trend={item.trend} label={item.trendLabel} />
      </div>

      {primary && (
        <div className="flex items-center gap-1.5 rounded bg-[var(--tint)] px-2 py-1 text-[11px] text-[var(--accent)]">
          <PackageCheck className="!w-3.5 !h-3.5 shrink-0" />
          <span className="min-w-0 flex-1 truncate font-medium">
            自家货物：{primary.salesName.split(/\r?\n/)[0]} · {primary.primaryCode}
          </span>
          {primary.inShop && (
            <span className="shrink-0 rounded border border-[color-mix(in_srgb,var(--accent)_35%,transparent)] px-1 text-[10px]">
              在售
            </span>
          )}
        </div>
      )}

      <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--muted)] tabular-nums">
        <span className="min-w-0 flex-1 leading-relaxed">
          {metricParts.join(' · ') || '暂无指标'}
        </span>
        <TrendSparkline history={item.history} trend={item.trend} />
      </div>

      <small className="!text-[10.5px]">
        {item.confidence === 'multi-day'
          ? `多日快照 ${item.daysObserved} 天（${item.firstDate} ~ ${item.latestDate}）`
          : `单日基线（${item.latestDate}，待多日复核）`}
        {item.shopName ? ` · 竞品店 ${item.shopName}` : ''}
      </small>

      {item.reasons.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-4 text-[11px] text-[var(--muted)]">
          {item.reasons.slice(0, 3).map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
      )}

      <p className="text-[11px] leading-relaxed text-[var(--foreground)]">{item.advice}</p>

      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
        <button
          type="button"
          className="primary !px-2.5 !py-1 !text-[11px]"
          disabled={busy}
          onClick={() => onCreateDesign(item)}
        >
          <Sparkles className="!w-3 !h-3" />
          以此出设计
        </button>
        <button
          type="button"
          className="secondary !px-2.5 !py-1 !text-[11px]"
          disabled={busy}
          onClick={() => onDiscuss(item)}
        >
          <MessageSquare className="!w-3 !h-3" />
          让美术细聊
        </button>
        {item.url && /^https:\/\//i.test(item.url) && (
          <a
            href={item.url}
            target="_blank"
            rel="noreferrer"
            className="ml-auto inline-flex items-center gap-1 rounded px-1.5 py-1 text-[11px] text-[var(--muted)] hover:bg-[var(--soft)] hover:text-[var(--foreground)]"
            title="在浏览器打开 Etsy 公开页"
          >
            公开页
            <ExternalLink className="!w-3 !h-3" />
          </a>
        )}
      </div>
    </article>
  )
}

function fmtPrice(v: number | null | undefined, emptyText = '—') {
  if (v === null || v === undefined || !Number.isFinite(v)) return emptyText
  return String(Number(v.toFixed(2)))
}

function fmtList(v: string[] | string | null | undefined, sep: string) {
  if (Array.isArray(v)) {
    const items = v.map(x => String(x || '').trim()).filter(Boolean)
    return items.length ? items.join(sep) : '—'
  }
  if (typeof v === 'string' && v.trim()) return v.trim()
  return '—'
}

function resolveDisplayRows(plan: DesignPlan): DesignSheetRow[] {
  if (Array.isArray(plan.rows) && plan.rows.length > 0) return plan.rows
  // 兜底兼容未经后端归一化的旧草稿：保留已有 tags，缺的字段留空
  const legacyTags = Array.isArray(plan.copywriting?.tags)
    ? plan.copywriting!.tags!.filter(Boolean)
    : []
  return [
    {
      theme: plan.theme || '',
      scenario: '',
      warehouseSkus: plan.ownProduct?.primaryCode ? [plan.ownProduct.primaryCode] : [],
      costPlain: null,
      costCustom: null,
      price70Plain: null,
      price70Custom: null,
      price75Plain: null,
      price75Custom: null,
      doubleSided: '',
      customCostPending: false,
      variantDesign: '',
      textTemplates: [],
      bgPrompts: [],
      tags: legacyTags,
      legacy: true,
    },
  ]
}

export function DesignCard({
  plan,
  busy,
  mockupStage = 'idle',
  mockupPrep,
  mockupError,
  mockupJob,
  mockupRefUpdating = false,
  onUpdateStatus,
  onDelete,
  onOpenFile,
  onRevealFile,
  onDiscuss,
  onPrepareMockup,
  onConfirmMockup,
  onUpdateMockupRefs,
  onCancelMockup,
  onDiscussMockup,
  onRegenerateSlots,
  onPreviewMockup,
  onPreviewDataUrl,
}: {
  plan: DesignPlan
  busy?: boolean
  mockupStage?: 'idle' | 'preparing' | 'ready' | 'generating'
  mockupPrep?: MockupPrepareResult | null
  mockupError?: string
  mockupJob?: MockupJobSnapshot | null
  mockupRefUpdating?: boolean
  onUpdateStatus: (plan: DesignPlan, status: DesignStatus) => void
  onDelete?: (plan: DesignPlan) => void
  onOpenFile?: (relPath: string) => void
  onRevealFile?: (relPath: string) => void
  onDiscuss: (plan: DesignPlan) => void
  onPrepareMockup?: (plan: DesignPlan) => void
  onConfirmMockup?: (
    plan: DesignPlan,
    opts: { confirmationToken?: string | null; engravingText?: string },
  ) => void
  onUpdateMockupRefs?: (plan: DesignPlan, patch: Record<string, unknown>) => Promise<void> | void
  onCancelMockup?: () => void
  onDiscussMockup?: (plan: DesignPlan, prep?: MockupPrepareResult | null) => void
  onRegenerateSlots?: (
    plan: DesignPlan,
    opts: { slotKeys: string[]; feedback: string; baseVersion: number },
  ) => void
  onPreviewMockup?: (plan: DesignPlan, mockup: DesignMockupRecord, item: DesignMockupItem) => void
  onPreviewDataUrl?: (img: { src: string; title: string; subtitle?: string }) => void
}) {
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [engravingDraft, setEngravingDraft] = useState('')
  const [confirmingCandidateKey, setConfirmingCandidateKey] = useState<string | null>(null)
  const [matchActionError, setMatchActionError] = useState('')
  const [selectedSlots, setSelectedSlots] = useState<string[]>([])
  const [feedbackDraft, setFeedbackDraft] = useState('')
  const [showListingPicker, setShowListingPicker] = useState(false)
  const [galleryPickerTarget, setGalleryPickerTarget] = useState<
    null | { kind: 'reference' } | { kind: 'real'; index: number }
  >(null)
  const [pendingRealUploadIndex, setPendingRealUploadIndex] = useState<number | null>(null)
  const refFileInputRef = useRef<HTMLInputElement | null>(null)
  const realFileInputRef = useRef<HTMLInputElement | null>(null)
  const rows = resolveDisplayRows(plan)
  const themeLabel = plan.theme || rows[0]?.theme || ''
  const mockups = plan.mockups || []
  const latestMockup = mockups[0] || null
  const olderMockups = mockups.slice(1)
  const jobRunning = mockupJob?.status === 'running'
  const jobFailed = mockupJob?.status === 'failed'
  const jobKind = mockupJob?.kind || 'slots'
  const slotRegenRunning = Boolean(jobRunning && jobKind === 'slots')
  const fullGenRunning = Boolean(jobRunning && jobKind === 'full')
  const activeJobSlotKeys = jobRunning ? mockupJob?.slotKeys || [] : []
  const completedJobSlots = activeJobSlotKeys.filter((k) => {
    const st = mockupJob?.progressBySlot?.[k]?.stage
    return st === 'done' || st === 'failed'
  }).length
  const mockupBusy =
    mockupStage === 'preparing' ||
    mockupStage === 'generating' ||
    mockupRefUpdating ||
    confirmingCandidateKey !== null ||
    jobRunning

  useEffect(() => {
    setSelectedSlots([])
    setFeedbackDraft('')
  }, [latestMockup?.id])

  function toggleSlotSelect(slotKey: string) {
    if (busy || mockupBusy) return
    setSelectedSlots((prev) =>
      prev.includes(slotKey) ? prev.filter((k) => k !== slotKey) : [...prev, slotKey],
    )
  }

  function slotStageText(stage?: SlotRegenProgress['stage'], kind: 'full' | 'slots' = jobKind) {
    const isFull = kind === 'full'
    if (stage === 'generating') return isFull ? 'AI 生图中…' : 'AI 重绘中…'
    if (stage === 'checking') return '核对参考图…'
    if (stage === 'retrying') return '按核对结果重试…'
    if (stage === 'done') return isFull ? '生图完成' : '重绘完成'
    if (stage === 'failed') return isFull ? '生成失败' : '重绘失败'
    return isFull ? '排队生图…' : '排队重绘…'
  }

  useEffect(() => {
    const firstText = mockupPrep?.sampleText || mockupPrep?.matchedItems?.[0]?.text || ''
    setEngravingDraft(firstText)
    setMatchActionError('')
    setGalleryPickerTarget(null)
    if (mockupPrep?.sourceListing?.listingId) {
      setShowListingPicker(false)
    }
  }, [mockupPrep?.confirmationToken, mockupPrep?.designId, mockupPrep?.matchedItems, mockupPrep?.sampleText, mockupPrep?.sourceListing?.listingId, mockupPrep?.stage])

  function readFileAsDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result || ''))
      reader.onerror = () => reject(new Error('读取本地图片失败'))
      reader.readAsDataURL(file)
    })
  }

  function serializeCurrentRealPhotos() {
    return (mockupPrep?.realPhotos || []).map((rp) => ({
      source: rp.source,
      sourceChannel: rp.sourceChannel,
      sourceLabel: rp.sourceLabel,
      listingId: rp.listingId || null,
      listingTitle: rp.listingTitle || '',
      listingUrl: rp.listingUrl || null,
      imagePosition: rp.imagePosition ?? null,
      alt: rp.alt || '',
      url: rp.url || '',
      workspaceRelPath: rp.workspaceRelPath || null,
      fileName: rp.fileName || null,
    }))
  }

  async function handleLocalRefUpload(file: File | undefined | null) {
    if (!file || !onUpdateMockupRefs) return
    try {
      const dataUrl = await readFileAsDataUrl(file)
      await onUpdateMockupRefs(plan, {
        action: 'uploadReference',
        name: file.name,
        dataUrl,
      })
    } catch (err) {
      setMatchActionError(err instanceof Error ? err.message : String(err))
    }
  }

  async function handleLocalRealUpload(file: File | undefined | null, index: number | null) {
    if (!file || !onUpdateMockupRefs) return
    try {
      const dataUrl = await readFileAsDataUrl(file)
      await onUpdateMockupRefs(plan, {
        action: 'uploadRealPhoto',
        index: index ?? undefined,
        name: file.name,
        dataUrl,
        currentRealPhotos: serializeCurrentRealPhotos(),
      })
    } catch (err) {
      setMatchActionError(err instanceof Error ? err.message : String(err))
    }
  }

  async function handleConfirmCandidate(sku: string, candidate: MockupDesignCandidate) {
    const sessionId = mockupPrep?.sessionId
    const panel = typeof window !== 'undefined' ? window.agentApi?.shopRoles?.panel : undefined
    if (!sessionId || !panel) {
      onDiscussMockup?.(plan, mockupPrep)
      return
    }
    const key = `${sku}:${candidate.designId}`
    setConfirmingCandidateKey(key)
    setMatchActionError('')
    try {
      await panel(sessionId, 'confirmSkuMatch', {
        designId: plan.id,
        sku,
        candidate: {
          designId: candidate.designId,
          template: candidate.name,
          templateUrl: candidate.url,
          kind: candidate.kind || 'order-design',
          examplePage: candidate.examplePage || 1,
          sourceOrderId: candidate.matchedOrderId || null,
          visualScore: candidate.visualScore ?? null,
          thumbnailUrl: candidate.thumbnailUrl || null,
        },
      })
      onPrepareMockup?.(plan)
    } catch (err) {
      setMatchActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setConfirmingCandidateKey(null)
    }
  }

  async function handleForgetRemembered(sku: string) {
    const sessionId = mockupPrep?.sessionId
    const panel = typeof window !== 'undefined' ? window.agentApi?.shopRoles?.panel : undefined
    if (!sessionId || !panel) return
    setConfirmingCandidateKey(`forget:${sku}`)
    setMatchActionError('')
    try {
      await panel(sessionId, 'forgetSkuMatch', { designId: plan.id, sku })
      onPrepareMockup?.(plan)
    } catch (err) {
      setMatchActionError(err instanceof Error ? err.message : String(err))
    } finally {
      setConfirmingCandidateKey(null)
    }
  }

  return (
    <article
      className="order-record flex flex-col gap-2"
      data-design-status={plan.status}
      data-design-id={plan.id}
    >
      <div className="flex items-start gap-2">
        <strong className="min-w-0 flex-1 text-[12px] font-semibold leading-snug">
          {plan.title}
        </strong>
        <span
          className={`inline-flex shrink-0 items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold leading-none ${statusBadgeClass[plan.status]}`}
        >
          {plan.statusLabel}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        <span className="inline-flex items-center gap-1 rounded bg-[var(--tint)] px-1.5 py-0.5 text-[var(--accent)]">
          <PackageCheck className="!w-3 !h-3" />
          {plan.ownProduct.salesName.split(/\r?\n/)[0]} · {plan.ownProduct.primaryCode}
        </span>
        {themeLabel && (
          <span className="inline-flex items-center rounded border border-[var(--line)] bg-[var(--soft)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--foreground)]">
            {themeLabel}
          </span>
        )}
        {latestMockup && (
          <span className="inline-flex items-center gap-1 rounded border border-[var(--line)] bg-[var(--soft)] px-1.5 py-0.5 text-[10px] text-[var(--foreground)]">
            <ImageIcon className="!w-3 !h-3 text-[var(--accent)]" />
            效果图 v{latestMockup.version}
            {mockups.length > 1 ? `（共 ${mockups.length} 版）` : ''}
          </span>
        )}
      </div>

      {/* 店铺设计表紧凑视图（单行或同主题多行，兼容旧草稿缺字段留空） */}
      <div className="flex flex-col gap-1.5" data-design-sheet={plan.id}>
        {rows.map((row, idx) => {
          const isLegacy = Boolean(row.legacy)
          const showPendingCustom = !isLegacy && row.costCustom === null
          const rowTheme = row.theme && row.theme !== themeLabel ? row.theme : ''
          return (
            <div
              key={idx}
              className="rounded-md border border-[var(--line)] bg-[var(--sidebar)] p-2 text-[11px]"
              data-design-row={idx}
            >
              {(rows.length > 1 || rowTheme || row.scenario) && (
                <div className="mb-1.5 flex flex-wrap items-baseline gap-1.5 border-b border-[var(--line)] pb-1">
                  {rows.length > 1 && (
                    <span className="rounded bg-[var(--soft)] px-1 py-0.5 text-[10px] font-semibold text-[var(--muted)]">
                      #{idx + 1}
                    </span>
                  )}
                  {rowTheme && (
                    <span className="text-[10.5px] font-medium text-[var(--accent)]">
                      {rowTheme}
                    </span>
                  )}
                  <span className="min-w-0 flex-1 font-medium text-[var(--foreground)]">
                    {row.scenario || '—'}
                  </span>
                </div>
              )}

              {/* 价格小表：成本 / 70%off / 75%off / 双面雕刻 */}
              <table className="w-full border-collapse text-[10.5px] tabular-nums">
                <thead>
                  <tr className="border-b border-[var(--line)] text-[var(--muted)]">
                    <th className="py-0.5 pr-1 text-left font-normal">价格项</th>
                    <th className="py-0.5 px-1 text-right font-normal">不定制</th>
                    <th className="py-0.5 pl-1 text-right font-normal">定制</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-b border-[var(--line)]/60">
                    <td className="py-0.5 pr-1 text-[var(--muted)]">成本价格</td>
                    <td className="py-0.5 px-1 text-right text-[var(--foreground)]">
                      {fmtPrice(row.costPlain)}
                    </td>
                    <td
                      className={`py-0.5 pl-1 text-right ${
                        showPendingCustom ? 'text-[#b15039]' : 'text-[var(--foreground)]'
                      }`}
                    >
                      {showPendingCustom ? '待补' : fmtPrice(row.costCustom)}
                    </td>
                  </tr>
                  <tr className="border-b border-[var(--line)]/60">
                    <td className="py-0.5 pr-1 text-[var(--muted)]">70%off标价</td>
                    <td className="py-0.5 px-1 text-right font-medium text-[var(--foreground)]">
                      {fmtPrice(row.price70Plain)}
                    </td>
                    <td className="py-0.5 pl-1 text-right font-medium text-[var(--foreground)]">
                      {fmtPrice(row.price70Custom)}
                    </td>
                  </tr>
                  <tr className={row.doubleSided ? 'border-b border-[var(--line)]/60' : ''}>
                    <td className="py-0.5 pr-1 text-[var(--muted)]">75%off标价</td>
                    <td className="py-0.5 px-1 text-right text-[var(--foreground)]">
                      {fmtPrice(row.price75Plain)}
                    </td>
                    <td className="py-0.5 pl-1 text-right text-[var(--foreground)]">
                      {fmtPrice(row.price75Custom)}
                    </td>
                  </tr>
                  {row.doubleSided && (
                    <tr>
                      <td className="py-0.5 pr-1 text-[var(--muted)]">双面雕刻</td>
                      <td
                        colSpan={2}
                        className="py-0.5 pl-1 text-right text-[var(--foreground)]"
                      >
                        {row.doubleSided}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>

              {/* 变体 / 文字模板 / 背景提示词 / TAG 紧凑字段列表 */}
              <dl className="mt-1.5 space-y-1 border-t border-[var(--line)] pt-1.5 text-[10.5px]">
                <div className="grid grid-cols-[4.25rem_1fr] gap-1.5">
                  <dt className="text-[var(--muted)]">主题</dt>
                  <dd className="min-w-0 break-words text-[var(--foreground)]">
                    {row.theme || themeLabel || '—'}
                  </dd>
                </div>
                <div className="grid grid-cols-[4.25rem_1fr] gap-1.5">
                  <dt className="text-[var(--muted)]">细分场景</dt>
                  <dd className="min-w-0 break-words text-[var(--foreground)]">
                    {row.scenario || '—'}
                  </dd>
                </div>
                <div className="grid grid-cols-[4.25rem_1fr] gap-1.5">
                  <dt className="text-[var(--muted)]">变体设计</dt>
                  <dd className="min-w-0 break-words text-[var(--foreground)]">
                    {row.variantDesign || '—'}
                  </dd>
                </div>
                <div className="grid grid-cols-[4.25rem_1fr] gap-1.5">
                  <dt className="text-[var(--muted)]">文字模板</dt>
                  <dd className="min-w-0 break-words text-[var(--foreground)]">
                    {fmtList(row.textTemplates, ' / ')}
                  </dd>
                </div>
                <div className="grid grid-cols-[4.25rem_1fr] gap-1.5">
                  <dt className="text-[var(--muted)]">背景提示词</dt>
                  <dd className="min-w-0 break-words text-[var(--foreground)]">
                    {fmtList(row.bgPrompts, '、')}
                  </dd>
                </div>
                <div className="grid grid-cols-[4.25rem_1fr] gap-1.5">
                  <dt className="text-[var(--muted)]">TAG</dt>
                  <dd className="min-w-0 break-words text-[var(--muted)]">
                    {fmtList(row.tags, ' / ')}
                  </dd>
                </div>
              </dl>
            </div>
          )
        })}
      </div>

      {/* 最新效果图缩略图展示（按图类型标注，点击放大）+ 历史版本保留 */}
      {latestMockup && (
        <div
          className="rounded-md border border-[var(--line)] bg-[var(--sidebar)] p-2"
          data-mockup-version={latestMockup.version}
        >
          <div className="mb-1.5 flex flex-wrap items-center gap-1.5 text-[10.5px] text-[var(--muted)]">
            <strong className="font-semibold text-[var(--foreground)]">
              最新效果图 v{latestMockup.version}
            </strong>
            <span>{latestMockup.createdAt.slice(0, 16).replace('T', ' ')}</span>
            {latestMockup.mode === 'ai-image' && (
              <span className="rounded bg-[var(--tint)] px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--accent)]">
                AI 生图
                {latestMockup.summary
                  ? ` · ${latestMockup.summary.aiSucceeded ?? 0}/${latestMockup.summary.aiTotal ?? 7} + 实拍 ${latestMockup.summary.realPhotoCount ?? 0}`
                  : ''}
              </span>
            )}
            {latestMockup.canvaDesignUrl && /^https:\/\//i.test(latestMockup.canvaDesignUrl) && (
              <a
                href={latestMockup.canvaDesignUrl}
                target="_blank"
                rel="noreferrer"
                className="ml-auto inline-flex items-center gap-0.5 text-[var(--accent)] hover:underline"
                title={`Canva 设计：${latestMockup.canvaDesignName}`}
              >
                Canva 设计
                <ExternalLink className="!w-2.5 !h-2.5" />
              </a>
            )}
            {onRevealFile && latestMockup.workspaceRelPath && (
              <button
                type="button"
                className={`${latestMockup.canvaDesignUrl ? '' : 'ml-auto '}rounded p-0.5 text-[var(--muted)] hover:bg-[var(--soft)] hover:text-[var(--foreground)]`}
                title="在资源管理器中定位效果图"
                onClick={() => onRevealFile(latestMockup.workspaceRelPath)}
              >
                <FolderOpen className="!w-3 !h-3" />
              </button>
            )}
          </div>

          {(latestMockup.failedItems?.length || 0) > 0 && (
            <div className="mb-1.5 rounded border border-[#e3c2b8] bg-[#fdf4f1] px-2 py-1 text-[10px] text-[#b15039]">
              <div className="font-medium">
                {latestMockup.failedItems!.some((f) => f.keptPrevious)
                  ? `部分图片重新生成失败（${latestMockup.failedItems!.length} 张，已保留旧图）：`
                  : `部分图片生成失败（${latestMockup.failedItems!.length} 张）：`}
              </div>
              {latestMockup.failedItems!.map((f, idx) => (
                <div key={`${f.slotKey || f.slotLabel}-${idx}`}>
                  · {f.slotLabel}：{f.error}
                </div>
              ))}
            </div>
          )}

          {jobRunning && (
            <div
              className="mb-1.5 flex items-center gap-1.5 rounded border border-[color-mix(in_srgb,var(--accent)_40%,var(--line))] bg-[var(--tint)]/45 px-2 py-1 text-[10.5px] text-[var(--foreground)]"
              data-mockup-job-status="running"
              data-mockup-job-kind={jobKind}
            >
              <LoaderCircle className="!w-3.5 !h-3.5 shrink-0 animate-spin text-[var(--accent)]" />
              <span className="min-w-0 flex-1">
                {fullGenRunning
                  ? `正在后台重新生成整套效果图（目标 v${mockupJob?.targetVersion ?? latestMockup.version + 1}，已完成 ${completedJobSlots}/${activeJobSlotKeys.length}）· 切换对话不会打断`
                  : `正在后台按意见重绘 ${activeJobSlotKeys.length} 张图（目标 v${mockupJob?.targetVersion ?? latestMockup.version + 1}，已完成 ${completedJobSlots}/${activeJobSlotKeys.length}）· 切换对话不会打断`}
              </span>
            </div>
          )}

          {jobFailed && mockupJob?.error && (
            <div
              className="mb-1.5 flex items-start gap-1.5 rounded border border-[#e3c2b8] bg-[#fdf4f1] px-2 py-1 text-[10.5px] text-[#b15039]"
              role="alert"
              data-mockup-job-status="failed"
              data-mockup-job-kind={jobKind}
            >
              <AlertTriangle className="mt-0.5 !w-3.5 !h-3.5 shrink-0" />
              <span className="min-w-0 flex-1">{mockupJob.error}</span>
            </div>
          )}

          {latestMockup.realPhotosWarning && (
            <p className="mb-1.5 text-[10px] text-[var(--muted)]">
              {latestMockup.realPhotosWarning}
            </p>
          )}

          <div
            className={
              latestMockup.items.length > 1 ? 'grid grid-cols-2 gap-1.5' : 'flex flex-col gap-1.5'
            }
          >
            {latestMockup.items.map((item) => {
              const isAiSet = latestMockup.mode === 'ai-image' || Boolean(item.slotLabel)
              const typeBadge = item.shortLabel || item.slotLabel || item.sku
              const isReal = item.source === 'shop-listing'
              const slotKey = item.slotKey || ''
              const canSelectSlot =
                latestMockup.mode === 'ai-image' &&
                !isReal &&
                Boolean(slotKey) &&
                Boolean(onRegenerateSlots)
              const isSelected = canSelectSlot && (
                slotRegenRunning
                  ? activeJobSlotKeys.includes(slotKey)
                  : selectedSlots.includes(slotKey)
              )
              const isThisSlotRegenerating = Boolean(
                jobRunning && slotKey && activeJobSlotKeys.includes(slotKey),
              )
              const slotProgress =
                isThisSlotRegenerating && slotKey ? mockupJob?.progressBySlot?.[slotKey] : undefined
              const retainedFailMsg = item.keptPreviousOnFailure && item.regenError
                ? `重绘失败，已保留 v${item.reusedFromVersion || latestMockup.revision?.baseVersion || '旧'} 旧图：${item.regenError}`
                : jobFailed && slotKey && mockupJob?.failedBySlot?.[slotKey]
                  ? `重绘失败，已保留原图：${mockupJob.failedBySlot[slotKey]}`
                  : ''
              const itemWarning = item.textWarning || item.placementWarning
              const selectedRingClass = isSelected
                ? 'border-[var(--accent)] ring-2 ring-[color-mix(in_srgb,var(--accent)_30%,transparent)]'
                : canSelectSlot
                  ? 'border-[var(--line)] hover:border-[color-mix(in_srgb,var(--accent)_55%,var(--line))]'
                  : 'border-[var(--line)]'

              return (
                <div
                  key={`${latestMockup.id}-${item.index}-${slotKey || item.sku}`}
                  className="min-w-0"
                  data-mockup-slot={slotKey || undefined}
                  data-mockup-selected={isSelected ? 'true' : undefined}
                >
                  {item.status === 'failed' ? (
                    <div
                      role={canSelectSlot ? 'button' : undefined}
                      tabIndex={canSelectSlot && !busy && !mockupBusy ? 0 : undefined}
                      aria-pressed={canSelectSlot ? isSelected : undefined}
                      onClick={canSelectSlot ? () => toggleSlotSelect(slotKey) : undefined}
                      onKeyDown={
                        canSelectSlot
                          ? (e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault()
                                toggleSlotSelect(slotKey)
                              }
                            }
                          : undefined
                      }
                      className={`relative flex h-24 w-full flex-col items-center justify-center gap-1 rounded border p-2 text-center text-[10px] text-[#b15039] ${
                        isSelected
                          ? 'border-[var(--accent)] bg-[var(--tint)]/40 ring-2 ring-[color-mix(in_srgb,var(--accent)_30%,transparent)]'
                          : 'border-dashed border-[#e3c2b8] bg-[#fdf4f1]'
                      } ${canSelectSlot && !busy && !mockupBusy ? 'cursor-pointer' : ''}`}
                    >
                      <AlertTriangle className="!w-3.5 !h-3.5 shrink-0" />
                      <span className="font-medium">{item.slotLabel || typeBadge}生成失败</span>
                      <span className="line-clamp-2 text-[9.5px] opacity-90">
                        {item.error || '请重试'}
                      </span>
                      {canSelectSlot && (
                        <span
                          className={`pointer-events-none absolute top-1 right-1 inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[9.5px] font-medium ${
                            isSelected
                              ? 'bg-[var(--accent)] text-white'
                              : 'border border-[#e3c2b8] bg-white/90 text-[#b15039]'
                          }`}
                        >
                          {isSelected ? (
                            <>
                              <Check className="!w-2.5 !h-2.5" />
                              已选
                            </>
                          ) : (
                            '选择'
                          )}
                        </span>
                      )}
                      {isThisSlotRegenerating && (
                        <div
                          className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-[var(--background)]/85 px-2 text-center text-[10px] text-[var(--foreground)] backdrop-blur-[1px]"
                          data-slot-progress={slotProgress?.stage || 'queued'}
                        >
                          <LoaderCircle className="!w-4 !h-4 animate-spin text-[var(--accent)]" />
                          <span className="font-medium">
                            {slotStageText(slotProgress?.stage)}
                          </span>
                        </div>
                      )}
                    </div>
                  ) : item.previewDataUrl ? (
                    canSelectSlot ? (
                      <div
                        role="button"
                        tabIndex={busy || mockupBusy ? -1 : 0}
                        aria-pressed={isSelected}
                        aria-disabled={busy || mockupBusy}
                        className={`group relative block w-full overflow-hidden rounded border bg-[var(--background)] text-left transition-colors ${selectedRingClass} ${
                          busy || mockupBusy ? 'cursor-default' : 'cursor-pointer'
                        }`}
                        title={
                          isSelected
                            ? `已选中「${item.slotLabel || typeBadge}」，再次点击取消选择`
                            : `点击选中「${item.slotLabel || typeBadge}」按意见重新生成`
                        }
                        onClick={() => toggleSlotSelect(slotKey)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            toggleSlotSelect(slotKey)
                          }
                        }}
                      >
                        <img
                          src={item.previewDataUrl}
                          alt={`${plan.title} 效果图 v${latestMockup.version} - ${item.slotLabel || item.sku}`}
                          className={
                            latestMockup.items.length > 1
                              ? 'h-28 w-full object-contain'
                              : 'max-h-44 w-full object-contain'
                          }
                        />
                        {isAiSet && (
                          <span className="pointer-events-none absolute top-1 left-1 rounded bg-black/65 px-1.5 py-0.5 text-[9.5px] font-medium text-white">
                            {typeBadge}
                          </span>
                        )}
                        <span
                          className={`pointer-events-none absolute top-1 right-1 inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[9.5px] font-medium transition-colors ${
                            isSelected
                              ? 'bg-[var(--accent)] text-white shadow-sm'
                              : 'border border-white/60 bg-black/45 text-white/90 group-hover:bg-black/65'
                          }`}
                        >
                          {isSelected ? (
                            <>
                              <Check className="!w-2.5 !h-2.5" />
                              已选
                            </>
                          ) : (
                            '选择'
                          )}
                        </span>
                        <button
                          type="button"
                          className="absolute right-1.5 bottom-1.5 inline-flex items-center gap-0.5 rounded bg-black/65 px-1.5 py-0.5 text-[10px] text-white opacity-85 hover:bg-black/80 hover:opacity-100"
                          title={`放大查看${item.slotLabel || '效果图'}`}
                          onClick={(e) => {
                            e.stopPropagation()
                            onPreviewMockup?.(plan, latestMockup, item)
                          }}
                        >
                          <ZoomIn className="!w-2.5 !h-2.5" />
                          放大
                        </button>
                        {isThisSlotRegenerating && (
                          <div
                            className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-[var(--background)]/85 px-2 text-center text-[10px] text-[var(--foreground)] backdrop-blur-[1px]"
                            data-slot-progress={slotProgress?.stage || 'queued'}
                          >
                            {slotProgress?.stage === 'done' ? (
                              <Check className="!w-4 !h-4 text-[#2d6a3e]" />
                            ) : slotProgress?.stage === 'failed' ? (
                              <AlertTriangle className="!w-4 !h-4 text-[#b15039]" />
                            ) : (
                              <LoaderCircle className="!w-4 !h-4 animate-spin text-[var(--accent)]" />
                            )}
                            <span className="font-medium">
                              {slotStageText(slotProgress?.stage)}
                            </span>
                          </div>
                        )}
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="group relative block w-full overflow-hidden rounded border border-[var(--line)] bg-[var(--background)] text-left"
                        title={`点击放大查看${item.slotLabel || '效果图'}`}
                        onClick={() => onPreviewMockup?.(plan, latestMockup, item)}
                      >
                        <img
                          src={item.previewDataUrl}
                          alt={`${plan.title} 效果图 v${latestMockup.version} - ${item.slotLabel || item.sku}`}
                          className={
                            latestMockup.items.length > 1
                              ? 'h-28 w-full object-contain'
                              : 'max-h-44 w-full object-contain'
                          }
                        />
                        {isAiSet && (
                          <span
                            className={`pointer-events-none absolute top-1 left-1 rounded px-1.5 py-0.5 text-[9.5px] font-medium ${
                              isReal
                                ? 'bg-[#2d6a3e]/85 text-white'
                                : 'bg-black/65 text-white'
                            }`}
                          >
                            {typeBadge}
                          </span>
                        )}
                        <span className="pointer-events-none absolute right-1.5 bottom-1.5 inline-flex items-center gap-0.5 rounded bg-black/65 px-1.5 py-0.5 text-[10px] text-white opacity-85 group-hover:opacity-100">
                          <ZoomIn className="!w-2.5 !h-2.5" />
                          放大
                        </span>
                      </button>
                    )
                  ) : (
                    <button
                      type="button"
                      className={`relative flex h-20 w-full flex-col items-center justify-center gap-1 rounded border border-dashed bg-[var(--background)] text-[11px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--foreground)] ${
                        isSelected ? 'border-[var(--accent)] ring-2 ring-[color-mix(in_srgb,var(--accent)_30%,transparent)]' : 'border-[var(--line)]'
                      }`}
                      onClick={() =>
                        canSelectSlot
                          ? toggleSlotSelect(slotKey)
                          : onPreviewMockup?.(plan, latestMockup, item)
                      }
                    >
                      <ImageIcon className="!w-4 !h-4" />
                      <span>{item.fileExists === false ? '文件已移动' : '点击查看效果图'}</span>
                    </button>
                  )}
                  <div className="mt-1 flex items-center gap-1 truncate text-[10px] text-[var(--muted)]">
                    {isAiSet ? (
                      <>
                        <span className="truncate font-medium text-[var(--foreground)]">
                          {item.slotLabel || typeBadge}
                        </span>
                        <span className="shrink-0">
                          {isReal
                            ? item.listingId
                              ? `· 店铺实拍 #${item.listingId}`
                              : '· 店铺实拍'
                            : item.allowText
                              ? '· 含文字'
                              : '· 无文字'}
                        </span>
                      </>
                    ) : (
                      <span>
                        {item.sku} · 刻字「{item.text}」
                      </span>
                    )}
                  </div>
                  {retainedFailMsg && (
                    <div className="mt-0.5 text-[10px] text-[#b15039]">{retainedFailMsg}</div>
                  )}
                  {itemWarning && (
                    <div className="mt-0.5 text-[10px] text-[#b15039]">{itemWarning}</div>
                  )}
                </div>
              )
            })}
          </div>

          {/* 选中不满意的 AI 图后，填写意见并仅重新生成所选图 */}
          {latestMockup.mode === 'ai-image' &&
            onRegenerateSlots &&
            !fullGenRunning &&
            (selectedSlots.length > 0 || slotRegenRunning) && (
              <div
                className="mt-2 space-y-2 rounded border border-[color-mix(in_srgb,var(--accent)_40%,var(--line))] bg-[var(--background)] p-2 text-[11px]"
                data-mockup-slot-regen-box={plan.id}
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="font-medium text-[var(--foreground)]">
                    已选 {(slotRegenRunning ? activeJobSlotKeys : selectedSlots).length} 张 AI 图：
                    {(slotRegenRunning ? activeJobSlotKeys : selectedSlots)
                      .map((key) => {
                        const hit = latestMockup.items.find((it) => it.slotKey === key)
                        return hit?.shortLabel || hit?.slotLabel || key
                      })
                      .join('、')}
                  </span>
                  {!slotRegenRunning && (
                    <button
                      type="button"
                      className="text-[10.5px] text-[var(--muted)] hover:text-[var(--foreground)] hover:underline"
                      onClick={() => setSelectedSlots([])}
                    >
                      清空选择
                    </button>
                  )}
                </div>
                <label className="block text-[10.5px] text-[var(--muted)]">
                  修改意见（所选图共用）
                  <textarea
                    rows={2}
                    value={slotRegenRunning ? (mockupJob?.feedback || feedbackDraft) : feedbackDraft}
                    onChange={(e) => setFeedbackDraft(e.target.value)}
                    disabled={busy || mockupBusy}
                    placeholder="写下不满意的地方与调整要求，例如：背景换成浅暖木桌、产品占比放大一点、光线更柔和"
                    className="mt-1 block w-full resize-none rounded border border-[var(--line)] bg-[var(--sidebar)] px-2 py-1 text-[11.5px] text-[var(--foreground)] outline-none focus:border-[var(--accent)]"
                  />
                </label>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    className="primary !px-2.5 !py-1 !text-[11px]"
                    disabled={
                      busy ||
                      mockupBusy ||
                      selectedSlots.length === 0 ||
                      !feedbackDraft.trim()
                    }
                    onClick={() =>
                      onRegenerateSlots(plan, {
                        slotKeys: selectedSlots,
                        feedback: feedbackDraft.trim(),
                        baseVersion: latestMockup.version,
                      })
                    }
                  >
                    {slotRegenRunning ? (
                      <>
                        <LoaderCircle className="!w-3 !h-3 animate-spin" />
                        正在按意见重绘所选图…
                      </>
                    ) : (
                      <>
                        <Sparkles className="!w-3 !h-3" />
                        按意见重新生成所选图
                      </>
                    )}
                  </button>
                  <span className="text-[10px] text-[var(--muted)]">
                    保存为 v{latestMockup.version + 1}，未选图原样保留
                  </span>
                </div>
              </div>
            )}

          {olderMockups.length > 0 && (
            <div className="mt-2 flex flex-wrap items-center gap-1 border-t border-[var(--line)] pt-1.5 text-[10.5px]">
              <span className="inline-flex items-center gap-0.5 text-[var(--muted)]">
                <History className="!w-3 !h-3" />
                历史版本：
              </span>
              {olderMockups.flatMap((mk) =>
                mk.items
                  .filter((item) => item.status !== 'failed' && Boolean(item.workspaceRelPath))
                  .map((item) => (
                    <button
                      key={`${mk.id}-${item.index}-${item.slotKey || item.sku}`}
                      type="button"
                      className="rounded border border-[var(--line)] bg-[var(--background)] px-1.5 py-0.5 text-[10px] text-[var(--foreground)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
                      title={`查看历史效果图 v${mk.version} · ${item.slotLabel || item.sku}（${item.workspaceRelPath}）`}
                      onClick={() => onPreviewMockup?.(plan, mk, item)}
                    >
                      v{mk.version}
                      {mk.items.length > 1 ? ` · ${item.shortLabel || item.sku}` : ''}
                    </button>
                  )),
              )}
            </div>
          )}
        </div>
      )}

      {/* 首次生成效果图（尚未有 v1 时）的后台生图进度 / 失败提示 */}
      {!latestMockup && (jobRunning || (jobFailed && mockupJob?.error)) && (
        <div
          className="rounded-md border border-[color-mix(in_srgb,var(--accent)_40%,var(--line))] bg-[var(--sidebar)] p-2 text-[11px]"
          data-mockup-job-status={jobRunning ? 'running' : 'failed'}
          data-mockup-job-kind={jobKind}
        >
          {jobRunning ? (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 font-medium text-[var(--foreground)]">
                <LoaderCircle className="!w-3.5 !h-3.5 shrink-0 animate-spin text-[var(--accent)]" />
                <span>
                  正在后台生成整套效果图（目标 v{mockupJob?.targetVersion ?? 1}，已完成{' '}
                  {completedJobSlots}/{activeJobSlotKeys.length}）· 切换对话不会打断
                </span>
              </div>
              <div className="grid grid-cols-2 gap-1 text-[10px]">
                {activeJobSlotKeys.map((key) => {
                  const prog = mockupJob?.progressBySlot?.[key]
                  const st = prog?.stage || 'queued'
                  return (
                    <div
                      key={key}
                      className="flex items-center gap-1 rounded border border-[var(--line)] bg-[var(--background)] px-1.5 py-1"
                      data-slot-progress={st}
                    >
                      {st === 'done' ? (
                        <Check className="!w-3 !h-3 shrink-0 text-[#2d6a3e]" />
                      ) : st === 'failed' ? (
                        <AlertTriangle className="!w-3 !h-3 shrink-0 text-[#b15039]" />
                      ) : (
                        <LoaderCircle className="!w-3 !h-3 shrink-0 animate-spin text-[var(--accent)]" />
                      )}
                      <span className="truncate font-medium text-[var(--foreground)]">
                        {prog?.slotLabel || key}
                      </span>
                      <span className="ml-auto shrink-0 text-[var(--muted)]">
                        {slotStageText(st, 'full')}
                      </span>
                    </div>
                  )
                })}
              </div>
            </div>
          ) : (
            <div className="flex items-start gap-1.5 text-[#b15039]" role="alert">
              <AlertTriangle className="mt-0.5 !w-3.5 !h-3.5 shrink-0" />
              <span>{mockupJob?.error}</span>
            </div>
          )}
        </div>
      )}

      {/* AI 效果图两步确认框（准备阶段只读核对实物参考图与店铺实拍图，确认后生成整套） */}
      {mockupStage !== 'idle' && (
        <div
          className="rounded-md border border-[color-mix(in_srgb,var(--accent)_40%,var(--line))] bg-[var(--sidebar)] p-2.5 text-[11px]"
          data-mockup-confirm-box={plan.id}
        >
          {mockupStage === 'preparing' && (
            <div className="flex items-center gap-2 text-[var(--foreground)]">
              <LoaderCircle className="!w-3.5 !h-3.5 animate-spin text-[var(--accent)]" />
              <span>正在检查 AI 生图通道，从 ADS 店铺 Etsy Listing 匹配参考实物图与实拍图…</span>
            </div>
          )}

          {mockupStage !== 'preparing' &&
            mockupPrep &&
            !mockupPrep.ok &&
            mockupPrep.stage !== 'awaiting_confirmation' && (
            <div className="space-y-2">
              <div className="flex items-start gap-1.5 text-[#b15039]">
                <AlertTriangle className="mt-0.5 !w-3.5 !h-3.5 shrink-0" />
                <span>{mockupPrep.message || '暂无法准备 AI 效果图'}</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {onPrepareMockup && (
                  <button
                    type="button"
                    className="secondary !px-2 !py-1 !text-[11px]"
                    disabled={busy || mockupBusy}
                    onClick={() => onPrepareMockup(plan)}
                  >
                    重试检查
                  </button>
                )}
                {onDiscussMockup && !mockupPrep.channelUnavailable && (
                  <button
                    type="button"
                    className="secondary !px-2 !py-1 !text-[11px]"
                    disabled={busy || mockupBusy}
                    onClick={() => onDiscussMockup(plan, mockupPrep)}
                  >
                    <MessageSquare className="!w-3 !h-3" />
                    在对话中处理
                  </button>
                )}
                {onCancelMockup && (
                  <button
                    type="button"
                    className="secondary ml-auto !px-2 !py-1 !text-[11px]"
                    disabled={mockupBusy}
                    onClick={onCancelMockup}
                  >
                    关闭
                  </button>
                )}
              </div>
            </div>
          )}

          {mockupStage !== 'preparing' &&
            mockupPrep?.ok &&
            mockupPrep.stage === 'awaiting_design_confirmation' && (
              <div className="space-y-2.5" data-mockup-design-candidates={plan.id}>
                <div className="flex items-center justify-between gap-2">
                  <strong className="text-[11.5px] text-[var(--foreground)]">
                    对照自家商品图确认对应设计
                  </strong>
                  <span className="text-[10px] text-[var(--muted)]">确认后记住</span>
                </div>

                {(mockupPrep.needsDesignConfirmationItems || []).map((pending) => (
                  <div
                    key={pending.sku}
                    className="space-y-2 rounded border border-[var(--line)] bg-[var(--background)] p-2"
                  >
                    <div className="flex items-start gap-2">
                      {pending.ownProductImage?.dataUrl && (
                        <button
                          type="button"
                          className="shrink-0 overflow-hidden rounded border border-[var(--line)]"
                          title="点击放大自家商品图"
                          onClick={() =>
                            onPreviewDataUrl?.({
                              src: pending.ownProductImage!.dataUrl!,
                              title: `自家商品参考图 · ${pending.sku}`,
                              subtitle: pending.ownProductImage?.title || pending.sku,
                            })
                          }
                        >
                          <img
                            src={pending.ownProductImage.dataUrl}
                            alt={`自家商品图 ${pending.sku}`}
                            className="h-14 w-14 object-cover"
                          />
                        </button>
                      )}
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="font-semibold text-[var(--foreground)]">
                            自家商品 · {pending.sku}
                          </span>
                        </div>
                        {pending.ownProductImage?.title && (
                          <p className="line-clamp-2 text-[10px] text-[var(--muted)]">
                            {pending.ownProductImage.title}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      {(pending.candidates || []).map((cand) => {
                        const candKey = `${pending.sku}:${cand.designId}`
                        const isConfirming = confirmingCandidateKey === candKey
                        return (
                          <div
                            key={candKey}
                            className="flex items-start gap-2 rounded border border-[var(--line)] bg-[var(--sidebar)] p-1.5"
                          >
                            <div className="min-w-0 flex-1 space-y-0.5">
                              <span className="truncate font-medium text-[var(--foreground)]">
                                {cand.name}
                              </span>
                              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                <button
                                  type="button"
                                  className="primary !px-2 !py-0.5 !text-[10.5px]"
                                  disabled={busy || mockupBusy}
                                  onClick={() => void handleConfirmCandidate(pending.sku, cand)}
                                >
                                  {isConfirming ? '保存中…' : '确认'}
                                </button>
                              </div>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                ))}

                {matchActionError && (
                  <p className="text-[10.5px] text-[#b15039]" role="alert">
                    {matchActionError}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  {onCancelMockup && (
                    <button
                      type="button"
                      className="secondary ml-auto !px-2 !py-1 !text-[11px]"
                      disabled={mockupBusy}
                      onClick={onCancelMockup}
                    >
                      取消
                    </button>
                  )}
                </div>
              </div>
            )}

          {mockupStage !== 'preparing' &&
            mockupPrep &&
            mockupPrep.stage === 'awaiting_confirmation' && (
              <div className="space-y-2">
                <input
                  ref={refFileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  data-mockup-ref-upload-input={plan.id}
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    e.currentTarget.value = ''
                    void handleLocalRefUpload(file)
                  }}
                />
                <input
                  ref={realFileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  data-mockup-real-upload-input={plan.id}
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    const idx = pendingRealUploadIndex
                    setPendingRealUploadIndex(null)
                    e.currentTarget.value = ''
                    void handleLocalRealUpload(file, idx)
                  }}
                />

                <div className="flex items-center justify-between gap-2">
                  <strong className="text-[11.5px] text-[var(--foreground)]">
                    确认 AI 生成效果图（v{mockupPrep.nextVersion || 1}）
                  </strong>
                  <span className="flex items-center gap-1 text-[10px] text-[var(--muted)]">
                    {mockupRefUpdating && (
                      <LoaderCircle className="!w-3 !h-3 animate-spin text-[var(--accent)]" />
                    )}
                    {mockupPrep.channelLabel || 'Codex CLI'}
                  </span>
                </div>

                {/* ADS 环境状态提示（未开 ADS 时明确提示与兜底来源） */}
                {mockupPrep.adsNotice && (
                  <div
                    className="flex items-start gap-1.5 rounded border border-[color-mix(in_srgb,#b15039_30%,var(--line))] bg-[color-mix(in_srgb,#b15039_8%,var(--background))] px-2 py-1 text-[10px] text-[#b15039]"
                    data-mockup-ads-notice={plan.id}
                  >
                    <AlertTriangle className="mt-0.5 !w-3 !h-3 shrink-0" />
                    <span>{mockupPrep.adsNotice}</span>
                  </div>
                )}

                {/* 来源 Listing 栏 */}
                <div
                  className="flex flex-wrap items-center justify-between gap-1.5 rounded border border-[var(--line)] bg-[var(--background)] px-2 py-1 text-[10px]"
                  data-mockup-source-listing={mockupPrep.sourceListing?.listingId || ''}
                >
                  {mockupPrep.sourceListing ? (
                    <div className="flex min-w-0 flex-wrap items-center gap-1">
                      <span className="text-[var(--muted)]">来源：</span>
                      <span className="rounded bg-[var(--tint)] px-1 text-[9.5px] text-[var(--accent)]">
                        {mockupPrep.sourceListing.sourceLabel || 'ADS 店铺 Listing'}
                      </span>
                      <a
                        href={mockupPrep.sourceListing.url || `https://www.etsy.com/listing/${mockupPrep.sourceListing.listingId}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-0.5 font-medium text-[var(--foreground)] hover:text-[var(--accent)] hover:underline"
                        title={mockupPrep.sourceListing.title}
                      >
                        Listing #{mockupPrep.sourceListing.listingId}
                        <ExternalLink className="!w-2.5 !h-2.5" />
                      </a>
                    </div>
                  ) : (
                    <span className="text-[#b15039]">
                      {mockupPrep.matchReason || '未自动唯一匹配到店铺 Listing，请选择候选 Listing 或上传本地参考图'}
                    </span>
                  )}

                  {onUpdateMockupRefs && (
                    <div className="flex items-center gap-1">
                      {(mockupPrep.candidateListings?.length || 0) > 0 && (
                        <button
                          type="button"
                          className="secondary !px-1.5 !py-0.5 !text-[10px]"
                          disabled={busy || mockupBusy}
                          onClick={() => setShowListingPicker((v) => !v)}
                        >
                          {showListingPicker || !mockupPrep.sourceListing ? '收起候选' : '切换 Listing'}
                        </button>
                      )}
                      <button
                        type="button"
                        className="secondary !px-1.5 !py-0.5 !text-[10px]"
                        disabled={busy || mockupBusy}
                        title="清除手动选择，重新从 ADS 店铺 Listing 匹配"
                        onClick={() => void onUpdateMockupRefs(plan, { action: 'autoMatch' })}
                      >
                        <RefreshCw className="!w-2.5 !h-2.5" />
                        重新匹配
                      </button>
                    </div>
                  )}
                </div>

                {/* 候选店铺 Listing 列表（找不到、匹配不唯一、或手动点击切换时展开） */}
                {(mockupPrep.candidateListings?.length || 0) > 0 &&
                  (!mockupPrep.sourceListing || showListingPicker) && (
                    <div
                      className="space-y-1 rounded border border-[var(--line)] bg-[var(--background)] p-1.5"
                      data-mockup-candidate-listings={plan.id}
                    >
                      <div className="text-[10px] text-[var(--muted)]">
                        店铺候选 Listing（共 {mockupPrep.candidateListings!.length} 个，请按商品实物选择）：
                      </div>
                      <div className="max-h-44 space-y-1 overflow-y-auto pr-0.5">
                        {mockupPrep.candidateListings!.map((cand) => (
                          <div
                            key={cand.listingId}
                            className={`flex items-center gap-1.5 rounded border p-1 ${
                              cand.selected
                                ? 'border-[var(--accent)] bg-[var(--tint)]'
                                : 'border-[var(--line)] bg-[var(--sidebar)]'
                            }`}
                          >
                            {cand.thumbDataUrl && (
                              <img
                                src={cand.thumbDataUrl}
                                alt={cand.title}
                                className="h-9 w-9 shrink-0 rounded border border-[var(--line)] bg-white object-cover"
                              />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1 text-[10px]">
                                <span className="font-medium text-[var(--foreground)]">
                                  #{cand.listingId}
                                </span>
                                {cand.matchReason && (
                                  <span className="rounded bg-[var(--soft)] px-1 text-[9.5px] text-[var(--muted)]">
                                    {cand.matchReason}
                                  </span>
                                )}
                              </div>
                              <p className="truncate text-[10px] text-[var(--muted)]" title={cand.title}>
                                {cand.title}
                              </p>
                            </div>
                            {onUpdateMockupRefs && (
                              <button
                                type="button"
                                className={`${cand.selected ? 'secondary' : 'primary'} shrink-0 !px-2 !py-0.5 !text-[10px]`}
                                disabled={busy || mockupBusy || cand.selected}
                                onClick={() =>
                                  void onUpdateMockupRefs(plan, {
                                    action: 'selectListing',
                                    listingId: cand.listingId,
                                    listingTitle: cand.title,
                                    sourceChannel: mockupPrep.listingSourceChannel || 'ads',
                                  })
                                }
                              >
                                {cand.selected ? '已选' : '选用'}
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                {/* 商品实物参考图（支持上传替换、从图册改选、删除） */}
                <div
                  className="rounded border border-[var(--line)] bg-[var(--background)] p-1.5"
                  data-mockup-ref-box={plan.id}
                  data-mockup-ref-source={mockupPrep.referenceImage?.sourceLabel || ''}
                >
                  {mockupPrep.referenceImage ? (
                    <div className="flex items-start gap-2">
                      {mockupPrep.referenceImage.dataUrl && (
                        <button
                          type="button"
                          className="shrink-0 overflow-hidden rounded border border-[var(--line)] bg-white"
                          title="点击放大商品实物参考图"
                          onClick={() =>
                            onPreviewDataUrl?.({
                              src: mockupPrep.referenceImage!.dataUrl!,
                              title: `商品实物参考图 · ${mockupPrep.referenceImage!.sku || ''}`,
                              subtitle:
                                mockupPrep.referenceImage!.sourceLabel ||
                                mockupPrep.referenceImage!.title ||
                                '',
                            })
                          }
                        >
                          <img
                            src={mockupPrep.referenceImage.dataUrl}
                            alt={`商品实物参考图 ${mockupPrep.referenceImage.sku || ''}`}
                            className="h-14 w-14 object-cover"
                          />
                        </button>
                      )}
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1 text-[10.5px] font-medium text-[var(--foreground)]">
                          <span>参考实物：{mockupPrep.referenceImage.sku}</span>
                          {mockupPrep.referenceImage.sourceLabel && (
                            <span className="rounded bg-[var(--tint)] px-1 text-[9.5px] font-normal text-[var(--accent)]">
                              {mockupPrep.referenceImage.sourceLabel}
                            </span>
                          )}
                        </div>
                        {mockupPrep.referenceImage.title && (
                          <p className="line-clamp-1 text-[10px] text-[var(--muted)]">
                            {mockupPrep.referenceImage.title}
                          </p>
                        )}
                        {onUpdateMockupRefs && (
                          <div className="flex flex-wrap items-center gap-1 pt-0.5">
                            <button
                              type="button"
                              className="secondary !px-1.5 !py-0.5 !text-[10px]"
                              disabled={busy || mockupBusy}
                              onClick={() => refFileInputRef.current?.click()}
                            >
                              <Upload className="!w-2.5 !h-2.5" />
                              上传替换
                            </button>
                            {(mockupPrep.listingGalleryPhotos?.length || 0) > 0 && (
                              <button
                                type="button"
                                className="secondary !px-1.5 !py-0.5 !text-[10px]"
                                disabled={busy || mockupBusy}
                                onClick={() =>
                                  setGalleryPickerTarget((cur) =>
                                    cur?.kind === 'reference' ? null : { kind: 'reference' },
                                  )
                                }
                              >
                                <Images className="!w-2.5 !h-2.5" />
                                从图册改选
                              </button>
                            )}
                            <button
                              type="button"
                              className="secondary !px-1.5 !py-0.5 !text-[10px] !text-[#b15039]"
                              disabled={busy || mockupBusy}
                              onClick={() =>
                                void onUpdateMockupRefs(plan, { action: 'deleteReference' })
                              }
                            >
                              <Trash2 className="!w-2.5 !h-2.5" />
                              删除
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-1.5 py-0.5">
                      <div className="flex items-start gap-1.5 text-[10.5px] text-[#b15039]">
                        <AlertTriangle className="mt-0.5 !w-3.5 !h-3.5 shrink-0" />
                        <span>
                          {mockupPrep.message || '尚未确定商品参考实物图，请从上方选择店铺 Listing 或上传本地参考图。'}
                        </span>
                      </div>
                      {onUpdateMockupRefs && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            className="primary !px-2 !py-0.5 !text-[10.5px]"
                            disabled={busy || mockupBusy}
                            onClick={() => refFileInputRef.current?.click()}
                          >
                            <Upload className="!w-3 !h-3" />
                            上传本地参考图
                          </button>
                          {(mockupPrep.listingGalleryPhotos?.length || 0) > 0 && (
                            <button
                              type="button"
                              className="secondary !px-2 !py-0.5 !text-[10.5px]"
                              disabled={busy || mockupBusy}
                              onClick={() => setGalleryPickerTarget({ kind: 'reference' })}
                            >
                              <Images className="!w-3 !h-3" />
                              从当前 Listing 图册选择
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* 当前 Listing 图册挑选器（点「从图册改选 / 从图册添加」时就地展开） */}
                {galleryPickerTarget && (mockupPrep.listingGalleryPhotos?.length || 0) > 0 && onUpdateMockupRefs && (
                  <div
                    className="space-y-1.5 rounded border border-[color-mix(in_srgb,var(--accent)_35%,var(--line))] bg-[var(--background)] p-1.5"
                    data-mockup-gallery-picker={plan.id}
                  >
                    <div className="flex items-center justify-between gap-2 text-[10px]">
                      <span className="font-medium text-[var(--foreground)]">
                        {galleryPickerTarget.kind === 'reference'
                          ? `从 Listing #${mockupPrep.sourceListing?.listingId || ''} 图册选择参考实物图：`
                          : `从 Listing #${mockupPrep.sourceListing?.listingId || ''} 图册选择实拍图 ${galleryPickerTarget.index + 1}：`}
                      </span>
                      <button
                        type="button"
                        className="secondary !px-1.5 !py-0.5 !text-[10px]"
                        onClick={() => setGalleryPickerTarget(null)}
                      >
                        收起
                      </button>
                    </div>
                    <div className="grid grid-cols-4 gap-1">
                      {mockupPrep.listingGalleryPhotos!.map((photo) => (
                        <button
                          key={`${photo.listingId || ''}-${photo.position || photo.url}`}
                          type="button"
                          disabled={busy || mockupBusy}
                          className="group relative overflow-hidden rounded border border-[var(--line)] bg-white hover:border-[var(--accent)]"
                          title={photo.alt || `图 #${photo.position || ''}`}
                          onClick={() => {
                            const target = galleryPickerTarget
                            setGalleryPickerTarget(null)
                            if (target.kind === 'reference') {
                              void onUpdateMockupRefs(plan, {
                                action: 'setReferenceFromGallery',
                                photo,
                              })
                            } else {
                              void onUpdateMockupRefs(plan, {
                                action: 'setRealPhotoFromGallery',
                                index: target.index,
                                photo,
                                currentRealPhotos: serializeCurrentRealPhotos(),
                              })
                            }
                          }}
                        >
                          {photo.dataUrl ? (
                            <img
                              src={photo.dataUrl}
                              alt={`图 #${photo.position || ''}`}
                              className="h-14 w-full object-cover"
                            />
                          ) : (
                            <div className="flex h-14 w-full items-center justify-center bg-[var(--soft)] text-[10px] text-[var(--muted)]">
                              图 #{photo.position || '?'}
                            </div>
                          )}
                          <span className="absolute bottom-0.5 left-0.5 rounded bg-black/65 px-1 text-[9px] text-white">
                            #{photo.position || '?'}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {/* 待生成 7 类 AI 图清单 */}
                {(mockupPrep.plannedSlots?.length || 0) > 0 && (
                  <div className="space-y-1">
                    <div className="text-[10px] text-[var(--muted)]">
                      将用 AI 生成 {mockupPrep.plannedSlots!.length} 张（除模板图与定制步骤图外均严禁文字，生图后自动核验）：
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {mockupPrep.plannedSlots!.map((slot) => (
                        <span
                          key={slot.slotKey}
                          className={`rounded border px-1.5 py-0.5 text-[10px] ${
                            slot.allowText
                              ? 'border-[color-mix(in_srgb,var(--accent)_40%,var(--line))] bg-[var(--tint)] text-[var(--accent)]'
                              : 'border-[var(--line)] bg-[var(--background)] text-[var(--foreground)]'
                          }`}
                          title={slot.description}
                        >
                          {slot.shortLabel}
                          <span className="ml-0.5 opacity-75">
                            {slot.allowText ? '·含字' : '·无字'}
                          </span>
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {/* 实拍图（0-2 张，来自同一 Listing 或用户上传/改选/删除） */}
                <div className="space-y-1" data-mockup-real-photos={plan.id}>
                  <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-[var(--muted)]">
                    <span>
                      附实拍图（{mockupPrep.realPhotos?.length || 0}/2 张，直接保存原图，非 AI 生成）：
                    </span>
                    {onUpdateMockupRefs && (mockupPrep.realPhotos?.length || 0) < 2 && (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          className="secondary !px-1.5 !py-0.5 !text-[10px]"
                          disabled={busy || mockupBusy}
                          onClick={() => {
                            setPendingRealUploadIndex(mockupPrep.realPhotos?.length || 0)
                            realFileInputRef.current?.click()
                          }}
                        >
                          <Upload className="!w-2.5 !h-2.5" />
                          上传实拍图
                        </button>
                        {(mockupPrep.listingGalleryPhotos?.length || 0) > 0 && (
                          <button
                            type="button"
                            className="secondary !px-1.5 !py-0.5 !text-[10px]"
                            disabled={busy || mockupBusy}
                            onClick={() =>
                              setGalleryPickerTarget({
                                kind: 'real',
                                index: mockupPrep.realPhotos?.length || 0,
                              })
                            }
                          >
                            <Images className="!w-2.5 !h-2.5" />
                            从图册添加
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {(mockupPrep.realPhotos?.length || 0) > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {mockupPrep.realPhotos!.map((rp, idx) => (
                        <div
                          key={`${rp.slotKey}-${idx}`}
                          className="flex items-center gap-1.5 rounded border border-[var(--line)] bg-[var(--background)] p-1"
                        >
                          <button
                            type="button"
                            className="shrink-0 overflow-hidden rounded border border-[var(--line)] bg-white"
                            title={rp.listingTitle || rp.slotLabel}
                            onClick={() =>
                              rp.dataUrl &&
                              onPreviewDataUrl?.({
                                src: rp.dataUrl,
                                title: `${rp.slotLabel}${rp.listingId ? ` · Listing #${rp.listingId}` : ''}`,
                                subtitle: rp.sourceLabel || rp.listingTitle || rp.url || '',
                              })
                            }
                          >
                            {rp.dataUrl && (
                              <img
                                src={rp.dataUrl}
                                alt={rp.slotLabel}
                                className="h-10 w-10 object-cover"
                              />
                            )}
                          </button>
                          <div className="min-w-0 space-y-0.5 text-[10px]">
                            <div className="font-medium text-[var(--foreground)]">
                              {rp.slotLabel}
                            </div>
                            <div className="max-w-[140px] truncate text-[9.5px] text-[var(--muted)]">
                              {rp.listingId
                                ? `Listing #${rp.listingId}${rp.imagePosition ? ` · #${rp.imagePosition}` : ''}`
                                : rp.sourceLabel || '本地实拍图'}
                            </div>
                            {onUpdateMockupRefs && (
                              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                                <button
                                  type="button"
                                  className="secondary !px-1 !py-0 !text-[9.5px]"
                                  disabled={busy || mockupBusy}
                                  onClick={() => {
                                    setPendingRealUploadIndex(idx)
                                    realFileInputRef.current?.click()
                                  }}
                                >
                                  上传替换
                                </button>
                                {(mockupPrep.listingGalleryPhotos?.length || 0) > 0 && (
                                  <button
                                    type="button"
                                    className="secondary !px-1 !py-0 !text-[9.5px]"
                                    disabled={busy || mockupBusy}
                                    onClick={() =>
                                      setGalleryPickerTarget({ kind: 'real', index: idx })
                                    }
                                  >
                                    改选
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="secondary !px-1 !py-0 !text-[9.5px] !text-[#b15039]"
                                  disabled={busy || mockupBusy}
                                  onClick={() =>
                                    void onUpdateMockupRefs(plan, {
                                      action: 'deleteRealPhoto',
                                      index: idx,
                                      currentRealPhotos: serializeCurrentRealPhotos(),
                                    })
                                  }
                                >
                                  删除
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    mockupPrep.realPhotosWarning && (
                      <p className="text-[10px] text-[var(--muted)]">
                        {mockupPrep.realPhotosWarning}
                      </p>
                    )
                  )}
                </div>

                {matchActionError && (
                  <p className="text-[10.5px] text-[#b15039]" role="alert">
                    {matchActionError}
                  </p>
                )}

                <label className="block text-[10.5px] text-[var(--muted)]">
                  模板图 / 定制步骤图示例文案（仅用于允许文字的 2 张图）
                  <input
                    value={engravingDraft}
                    onChange={(e) => setEngravingDraft(e.target.value)}
                    disabled={mockupBusy}
                    placeholder="如 Our First Kitchen"
                    className="mt-1 block w-full rounded border border-[var(--line)] bg-[var(--background)] px-2 py-1 text-[11.5px] text-[var(--foreground)] outline-none focus:border-[var(--accent)]"
                  />
                </label>

                <p className="text-[10px] text-[var(--muted)]">
                  将保存在 <code>{mockupPrep.targetDirRel}/</code>
                  ；参考图选择将随方案保存，保留历史版本，不操作 Canva。
                </p>

                {mockupError && (
                  <p className="text-[10.5px] text-[#b15039]" role="alert">
                    {mockupError}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  <button
                    type="button"
                    className="primary !px-2.5 !py-1 !text-[11px]"
                    disabled={
                      busy ||
                      mockupBusy ||
                      !mockupPrep.ok ||
                      !mockupPrep.referenceImage?.dataUrl
                    }
                    onClick={() =>
                      onConfirmMockup?.(plan, {
                        confirmationToken: mockupPrep.confirmationToken,
                        engravingText: engravingDraft.trim() || undefined,
                      })
                    }
                  >
                    {mockupStage === 'generating' ? (
                      <>
                        <LoaderCircle className="!w-3 !h-3 animate-spin" />
                        AI 生图中…
                      </>
                    ) : (
                      <>
                        <Check className="!w-3 !h-3" />
                        确认生成效果图
                      </>
                    )}
                  </button>
                  {onDiscussMockup && (
                    <button
                      type="button"
                      className="secondary !px-2 !py-1 !text-[11px]"
                      disabled={busy || mockupBusy}
                      onClick={() => onDiscussMockup(plan, mockupPrep)}
                    >
                      <MessageSquare className="!w-3 !h-3" />
                      对话调整
                    </button>
                  )}
                  {onCancelMockup && (
                    <button
                      type="button"
                      className="secondary ml-auto !px-2 !py-1 !text-[11px]"
                      disabled={mockupBusy}
                      onClick={onCancelMockup}
                    >
                      取消
                    </button>
                  )}
                </div>
              </div>
            )}
        </div>
      )}

      <small className="!text-[10px]">
        保存于 {plan.updatedAt.slice(0, 16).replace('T', ' ')}
        {plan.workspaceRelPath ? ` · ${plan.workspaceRelPath}` : ''}
      </small>

      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
        {onPrepareMockup && (
          <button
            type="button"
            className="primary !px-2 !py-1 !text-[11px]"
            disabled={busy || mockupBusy}
            onClick={() => onPrepareMockup(plan)}
          >
            {jobRunning ? (
              <>
                <LoaderCircle className="!w-3 !h-3 animate-spin" />
                {slotRegenRunning ? '重绘所选图中…' : '后台生图中…'}
              </>
            ) : (
              <>
                <ImageIcon className="!w-3 !h-3" />
                {latestMockup ? '重新生成效果图' : '生成效果图'}
              </>
            )}
          </button>
        )}
        {plan.status !== 'approved' ? (
          <button
            type="button"
            className="secondary !px-2 !py-1 !text-[11px] !text-[var(--accent)]"
            disabled={busy || mockupBusy}
            onClick={() => onUpdateStatus(plan, 'approved')}
          >
            <Check className="!w-3 !h-3" />
            采纳
          </button>
        ) : (
          <button
            type="button"
            className="secondary !px-2 !py-1 !text-[11px]"
            disabled={busy || mockupBusy}
            onClick={() => onUpdateStatus(plan, 'archived')}
          >
            归档
          </button>
        )}
        {plan.workspaceRelPath && onOpenFile && (
          <button
            type="button"
            className="secondary !px-2 !py-1 !text-[11px]"
            disabled={busy}
            onClick={() => onOpenFile(plan.workspaceRelPath!)}
          >
            <FileText className="!w-3 !h-3" />
            打开文档
          </button>
        )}
        {plan.workspaceRelPath && onRevealFile && (
          <button
            type="button"
            className="secondary !px-2 !py-1 !text-[11px]"
            disabled={busy}
            title="在资源管理器中定位"
            onClick={() => onRevealFile(plan.workspaceRelPath!)}
          >
            <FolderOpen className="!w-3 !h-3" />
          </button>
        )}
        <button
          type="button"
          className="secondary !px-2 !py-1 !text-[11px]"
          disabled={busy}
          onClick={() => onDiscuss(plan)}
        >
          <MessageSquare className="!w-3 !h-3" />
          优化
        </button>

        {!onDelete ? (
          <button type="button" className="secondary" disabled={busy || mockupBusy}
            onClick={() => onUpdateStatus(plan, 'archived')}>不采纳并归档</button>
        ) : confirmDelete ? (
          <span className="ml-auto flex items-center gap-1">
            <button
              type="button"
              className="secondary !px-2 !py-1 !text-[11px] !text-[#b15039]"
              disabled={busy}
              onClick={() => {
                setConfirmDelete(false)
                onDelete(plan)
              }}
            >
              确认删除
            </button>
            <button
              type="button"
              className="secondary !px-2 !py-1 !text-[11px]"
              disabled={busy}
              onClick={() => setConfirmDelete(false)}
            >
              取消
            </button>
          </span>
        ) : (
          <button
            type="button"
            className="ml-auto rounded p-1 text-[var(--muted)] hover:bg-[var(--soft)] hover:text-[#b15039]"
            disabled={busy || mockupBusy}
            aria-label="删除方案"
            title="删除方案"
            onClick={() => setConfirmDelete(true)}
          >
            <Trash2 className="!w-3.5 !h-3.5" />
          </button>
        )}
      </div>
    </article>
  )
}
