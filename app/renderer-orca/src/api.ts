export type Shop = {
  envId: string
  displayName?: string
  shopName?: string
  name?: string
  readable?: boolean
  needsOrdersTab?: boolean
  error?: string
  orderCount?: number
  folder?: string
  fetchedAt?: string
  pendingCount?: number
  incomplete?: boolean
}
export type Manager = { id: string; title: string; managedShops: string[]; avatar?: string | null }
export type ShopRole = 'shipper' | 'kefu' | 'meishu'
export type RoleInfo = { id: ShopRole; name: string; icon: 'Truck' | 'MessagesSquare' | 'Palette'; panel: 'orders' | 'kefu' | 'meishu' }
export type TaskMeta = {
  kind?: string
  conversationId?: string
  buyerName?: string
  tags?: string[]
  messageCount?: number
  workerLabel?: string
  cliName?: string
  listingLabel?: string
  listingIds?: string[]
  sharedByImages?: boolean
  orderIds?: string[]
  action?: 'ship' | 'audit'
  waveIndex?: number
  status?: 'queued' | 'running' | 'waiting' | 'done' | 'failed'
  statusText?: string
  createdAt?: number
  updatedAt?: number
}
export type Session = {
  replyMode?: 'auto' | 'approval'
  shopRole?: ShopRole
  hasHistory?: boolean
  unread?: number
  id: string
  title?: string
  role?: string
  shop?: Shop
  parentId?: string
  taskParentId?: string | null
  taskMeta?: TaskMeta | null
  managerState?: { status: string; statusText: string; canStop?: boolean; orders: { orderId: string; status?: string; stage?: string; error?: string }[] }
  modelId?: string
  effort?: string
  busy?: boolean
  orderReview?: {
    stage: string
    stopped?: boolean
    action: 'audit' | 'ship'
    kind?: string
    orderIds: string[]
  } | null
}
export type Model = {
  id: string
  label?: string
  available?: boolean
  cli?: string
  cliName?: string
  efforts?: { id: string; label: string }[]
  defaultEffort?: string
  reason?: string
}
export type PermissionMode = 'ask' | 'acceptEdits'
export type Settings = {
  maxSteps?: number
  workspaceDir?: string
  permissions?: { mode: PermissionMode; allow: string[]; deny: string[] }
  allowedClis?: string[] | null
}
export type Result = {
  ok?: boolean
  cancelled?: boolean
  message?: string
  error?: string | { code?: string; message?: string }
  warnings?: string[]
  shops?: Array<{ envId: string; ok: boolean; error?: string; warning?: string }>
  summary?: string
  id?: string
}
export type Attachment = { id: string; name: string; mime: string; kind: 'image' | 'file'; size?: number }
export type AttachmentApi = {
  pick(): Promise<Attachment[]>
  save(file: { name: string; mime: string; dataBase64: string }): Promise<Attachment | Attachment[]>
  preview(id: string): Promise<string | null>
}
export type KefuHistoryMessage = {
  id: string
  conversationId: string
  buyerName?: string
  from: 'buyer' | 'shop' | string
  text: string
  zh?: string
  translationState?: string
  at?: number | null
  timeLabel?: string
  dateLabel?: string
  localImages?: string[]
  imageDataUrls?: string[]
  avatarDataUrl?: string | null
}
export type Message = {
  attachments?: Attachment[]
  id: string
  role: string
  kind?: string
  at?: number
  text?: string
  ts?: number
  kefuMessage?: KefuHistoryMessage
  toolCalls?: { id: string; name: string; args?: unknown }[]
  toolResult?: { name?: string; ok?: boolean; error?: string; data?: unknown; callId?: string }
  shopReceipt?: { childId?: string; shop?: Shop; ok?: boolean; summary?: string; error?: string; tasks?: {sessionId:string}[] }
}
export type ReviewPick = { sku: string; quantity: number }
export type ReviewCandidate = {
  sku: string; quantity?: number; name?: string; image?: string; isCombo?: boolean
  pieces?: number; stock?: number | null; variantOk?: boolean | 'unknown'; variantReason?: string
}
export type ReviewLine = {
  lineId: string; platformSku: string; title?: string; quantity: number
  image?: string; attributes?: { label: string; value: string }[]
  action: 'keep' | 'repair' | 'pair' | 'choose'; current: ReviewPick[]; picks: ReviewPick[]
  candidates: ReviewCandidate[]; inventoryMatches?: ReviewCandidate[]; reason?: string
  nameCh?: string; nameEn?: string
}
export type ReviewPackage = {
  packageId: string; packageNumber?: string; orderId?: string; country?: string
  status: 'pending' | 'ready' | 'planned' | 'audited' | 'intercepted' | 'failed'; lines: ReviewLine[]
  warnings: string[]; error?: string; unitValueUsd?: number; unitWeightG?: number
}
export type ReviewCard = {
  kind: 'review-card'; cardId: string; shopId: string; shop: string; dryRun: boolean; packages: ReviewPackage[]
}
export type ReviewChoices = Record<string, ReviewPick[]>
export function isReviewCard(data: unknown): data is ReviewCard {
  return !!data && typeof data === 'object' && 'kind' in data && data.kind === 'review-card' &&
    'cardId' in data && typeof data.cardId === 'string' && 'packages' in data && Array.isArray(data.packages)
}
export type CliCatalogEntry = {
  id: string
  name: string
  vendor: string
  description: string
  installCmd: string
  loginCmd: string
  docsUrl: string
}
export type ApiPreset = {
  id: string
  name: string
  protocol: 'openai' | 'anthropic'
  baseUrl: string
  defaultModels: string[]
  supportsVision: boolean
}
export type ApiProviderConfig = {
  id: string
  name: string
  protocol: 'openai' | 'anthropic'
  baseUrl: string
  hasApiKey: boolean
  apiKeyMasked: string
  models: string[]
  enabled: boolean
  supportsVision: boolean
  updatedAt?: string | null
}
export type ConnectorsSnapshot = {
  ok?: boolean
  canceled?: boolean
  clis: NonNullable<Status['clis']>
  catalog: CliCatalogEntry[]
  presets: ApiPreset[]
  cliOverrides: Record<string, { customPath?: string }>
  apiProviders: ApiProviderConfig[]
}
export type UpdateStage =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'verifying'
  | 'ready'
  | 'installing'
  | 'error'
export type UpdateStatus = {
  currentVersion: string
  latestVersion: string | null
  hasUpdate: boolean
  releaseUrl: string
  downloadUrl: string | null
  assetName: string | null
  notes: string
  publishedAt: string | null
  checkedAt: string | null
  error: string | null
  stage?: UpdateStage
  downloadedBytes?: number
  totalBytes?: number
  percent?: number
  speedBps?: number
  downloadedPath?: string | null
  verified?: boolean
  inAppSupported?: boolean
}
export type AgentEvent = {
  update?: UpdateStatus
  unread?: number
  card?: ReviewCard
  cardId?: string
  packageId?: string
  stage?: string
  type: string
  sessionId?: string | null
  envId?: string
  orderIds?: string[]
  text?: string
  name?: string
  chunk?: string
  output?: string
  ok?: boolean
  error?: string
  data?: unknown
  message?: string | Message
  requestId?: string
  summary?: string
  tool?: string
  callId?: string
  decision?: string
  args?: unknown
  category?: string
  by?: string
  reason?: string
  detail?: Record<string, unknown>
}
export type FileEntry = { name: string; isDir: boolean; size?: number }
export type BrowserStatus = {
  edge: { running: boolean; port: number; name?: string }
  dxm: { tab: boolean; loggedIn: boolean | null }
  canva: { materialsTab: boolean; makeTab: boolean; loggedIn: boolean | null; verificationRequired?: boolean }
  hint: string
}
export type Status = {
  ads?: { ok?: boolean; detail?: string }
  dxm?: { ok?: boolean; edgeRunning?: boolean; loggedIn?: boolean; detail?: string }
  clis?: {
    id?: string
    kind?: 'api' | 'cli'
    protocol?: string
    baseUrl?: string
    version?: string
    available?: boolean
    installed?: boolean
    name?: string
    label?: string
    path?: string
    reason?: string
    models?: { id: string; label?: string }[]
  }[]
}
export type Item = {
  id: string
  kind?: 'reply' | 'design'
  preview?: string
  statusText?: string
  childId?: string
  roleName?: string
  shop?: Shop
  title: string
  status: string
  updatedAt?: string | number
}
export type Automation = {
  id: string
  taskKind?: 'general' | 'art-analysis' | 'art-design'
  title: string
  enabled: boolean
  schedule?: { kind?: string; time?: string; days?: number[]; everyHours?: number; at?: string; delayMinutes?: number }
  scheduledAt?: number
  lastRunAt?: number | null
  nextRunAt?: string | number | null
  lastResult?: { ok?: boolean; summary?: string }
}
export type OrderScope = { sessionId: string; envId: string }
export type OrderAction = 'audit' | 'ship'
export type OrderRow = {
  orderId: string
  groups?: string[]
  found?: boolean
  lookupError?: string
  buyer?: string
  etsyTotal?: string
  dxmStateCn?: string
  dxmState?: string
  dxmStatus?: { main?: string; sub?: string; label?: string }
  // 仓库组行：勾选前就能看到的运单号申请状态和能否移入待打单。
  applyTrackNumStatus?: string
  applyTrackNumStatusLabel?: string
  warehouseMovable?: boolean
  warehouseBlocker?: string
  [key: string]: unknown
}
export type OrderGroupCount = {
  label: string
  count?: number
  reportedCount?: number
  actualCount?: number
  packageCount?: number
}
export type OrderList = {
  orders: OrderRow[]
  total?: number
  envId?: string
  source?: string
  warnings?: string[]
  groupCounts?: OrderGroupCount[]
  sidebarCounts?: OrderGroupCount[]
  rangeCounts?: OrderGroupCount[]
  fetchedAt?: string
  snapshotFetchedAt?: string
}
export type OrderPackage = Record<string, unknown> & {
  orderState?: string
  dxmStatus?: { main?: string }
  isRemoved?: string | number
  isVoided?: string | number
}
export type OrderDetail = Record<string, unknown> & {
  orderId: string
  packages?: OrderPackage[]
  dxmStatus?: { main?: string; label?: string }
}
export type DeclareSettings = {
  us: { valueUsd: number; weightG: number }
  other: { valueUsd: number; weightG: number }
  valueStepUsd: number
  weightStepG: number
}
export type LogisticsRule = { country: string; method: string; authId?: string }
export type LogisticsSettings = { defaultMethod: string; defaultAuthId: string; rules: LogisticsRule[] }
export type ProductSheetStatus = {
  source: 'imported' | 'default' | 'none'
  path: string | null
  sourceName: string | null
  importedAt: string | null
  rows: number | null
}
export type ShopSettings = { canvaProject: string | null; canvaProjects?: string[]; engravingSemantics: string }
export type ListingCanvaPages = {
  examplePage: number
  fontPage: number
  designPage: number
}
export type ListingExampleItem = {
  key: string
  listingId: string
  sku: string | null
  title?: string
  canvaProject: string | null
  canvaPages?: ListingCanvaPages | null
  canvaNumbers?: string
  note: string
  hasEffect: boolean
  hasEngraving: boolean
  effectPreview: string | null
  engravingPreview: string | null
  updatedAt: string | null
}
export type ShopListingEntry = {
  listingId: string
  title: string
  skus: string[]
  orderCount: number
  thumbDataUrl: string | null
  configured: boolean
  examples: ListingExampleItem[]
}
export type ShopListingsResult = {
  shopName: string
  displayName: string
  listings: ShopListingEntry[]
  refreshedAt: string | null
  warning: string | null
}
export type ListingExampleSavePayload = {
  listingId: string
  sku?: string | null
  title?: string
  canvaProject?: string | null
  canvaPages?: ListingCanvaPages | null
  canvaNumbers?: string
  note?: string
  clearEffect?: boolean
  clearEngraving?: boolean
  remove?: boolean
}
export type ListingExampleSaveResult = {
  canceled?: boolean
  removed?: boolean
  key?: string
  config?: {
    key: string
    listingId: string
    sku: string | null
    title?: string
    canvaProject: string | null
    canvaPages?: ListingCanvaPages | null
    canvaNumbers?: string
    note: string
    effectImage: string | null
    engravingImage: string | null
    updatedAt: string | null
  } | null
  effectDataUrl?: string | null
  engravingDataUrl?: string | null
}
export type SkillRole = 'shipper' | 'meishu' | 'kefu' | 'manager'
export type SkillSummary = { name: string; title: string; role: SkillRole; description: string }
export type SkillDetail = SkillSummary & { tools: string[]; instructions: string; panelTrigger?: string }
export type AgentApi = {
  windowBar?: {
    platform: 'darwin' | 'win32'
    theme(dark: boolean): Promise<void>
  }
  skills?: { list(): Promise<SkillSummary[]>; read(name: string): Promise<SkillDetail> }
  getShopSettings(envId: string): Promise<ShopSettings>
  setShopSettings(envId: string, patch: Partial<ShopSettings>): Promise<ShopSettings>
  listShopListings?(envId: string, options?: { refresh?: boolean }): Promise<ShopListingsResult>
  pickListingExampleImage?(envId: string, payload: { listingId: string; sku?: string | null; kind: 'effect' | 'engraving'; title?: string }): Promise<ListingExampleSaveResult>
  saveListingExample?(envId: string, payload: ListingExampleSavePayload): Promise<ListingExampleSaveResult>
  shopRoles?: { list(): Promise<RoleInfo[]>; panel(sessionId: string, action: string, payload?: unknown): Promise<unknown> }
  productSheet?: {
    status(): Promise<ProductSheetStatus>
    import(): Promise<ProductSheetStatus | { canceled: true }>
  }
  declareSettings?: {
    get(): Promise<DeclareSettings>
    set(settings: DeclareSettings): Promise<DeclareSettings>
    reset(): Promise<DeclareSettings>
  }
  logisticsSettings?: {
    get(): Promise<LogisticsSettings>
    set(settings: LogisticsSettings): Promise<LogisticsSettings>
    reset(): Promise<LogisticsSettings>
    providers?(orderId: string): Promise<unknown>
  }
  review?: {
    run(options: { sessionId: string; shop?: string; packageIds?: string[]; dryRun?: boolean }): Promise<ReviewCard>
    choose(packageId: string, choices: ReviewChoices, cardId: string): Promise<ReviewCard>
    confirm(cardId: string, packageIds: string[]): Promise<ReviewCard>
  }
  browser?: {
    status(): Promise<BrowserStatus>
    open(): Promise<BrowserStatus & { launched: boolean }>
  }
  updater?: {
    status(): Promise<UpdateStatus>
    check(): Promise<UpdateStatus>
    download?(): Promise<UpdateStatus>
    cancelDownload?(): Promise<UpdateStatus>
    install?(): Promise<{ ok: boolean; mode?: string; path?: string }>
    updateAndRestart?(): Promise<{ ok: boolean; mode?: string }>
    buildLocalMac?(): Promise<{ cancelled: boolean }>
    openDownload(kind?: 'asset' | 'release'): Promise<{ ok: boolean; url: string }>
  }
  getOrderStates?(scope: OrderScope): Promise<OrderList>
  getOrderDetail?(scope: OrderScope & { orderId: string }): Promise<OrderDetail>
  runOrderAction?(args: OrderScope & { orderId: string; action: OrderAction }): Promise<void>
  runOrderActions?(args: OrderScope & { orderIds: string[]; action: OrderAction }): Promise<void>
  decidePermission?(id: string, decision: string): Promise<unknown>

  manager?: {
    stopTask?(managerId:string,sessionId:string,includeChildren:boolean): Promise<{stopped:boolean;stoppedTasks:{sessionId:string;orderIds:string[]}[]}>
    items(id: string): Promise<Item[]>
    inbox?(id: string): Promise<Item[]>
    review?(managerId:string,childId:string,id:string,action:string,payload?:unknown): Promise<{
      card?: import('./KefuCard').KefuReplyCard; plan?: import('./MeishuCard').DesignPlan
      adsConnected?: boolean; rehearsal?: boolean; message?: string; confirmed?: boolean
    }>
    onItemsChanged?(fn: () => void): () => void
  }
  automations?: {
    create?(managerId: string, row: { title: string; prompt: string; taskKind: Automation['taskKind']; schedule: NonNullable<Automation['schedule']>; scope: { shops: 'all' | string[] } }): Promise<Automation>
    list(id: string): Promise<Automation[]>
    setEnabled?(id: string, enabled: boolean): Promise<Result | void>
    runNow?(id: string): Promise<Result | void>
    remove?(id: string): Promise<Result | void>
    onChanged?(fn: () => void): () => void
  }
  chooseWorkspaceDir?(): Promise<string | null>
  revealWorkspacePath?(path: string): Promise<void>
  renameSession?(id: string, title: string): Promise<void>
  deleteSession?(id: string): Promise<void>
  rescanClis?(): Promise<unknown>
  connectors?: {
    get(refresh?: boolean): Promise<ConnectorsSnapshot>
    saveCliConfig(payload: { id: string; customPath: string }): Promise<ConnectorsSnapshot>
    pickCliPath(id: string): Promise<ConnectorsSnapshot>
    installCli(id: string): Promise<{ ok: boolean; command?: string; message?: string }>
    loginCli(id: string): Promise<{ ok: boolean; command?: string; message?: string }>
    openCliDocs(id: string): Promise<{ ok: boolean; url?: string }>
    saveApiProvider(payload: {
      id?: string
      name: string
      protocol: 'openai' | 'anthropic'
      baseUrl: string
      apiKey?: string
      clearApiKey?: boolean
      models: string[] | string
      enabled?: boolean
      supportsVision?: boolean
    }): Promise<ConnectorsSnapshot>
    deleteApiProvider(id: string): Promise<ConnectorsSnapshot>
    testApiProvider(payload: {
      id?: string
      protocol: 'openai' | 'anthropic'
      baseUrl: string
      apiKey?: string
    }): Promise<{ ok: boolean; models: string[]; message: string }>
  }
  managers?: {
    list(): Promise<Manager[]>
    create(options: { title: string; managedShops: string[] }): Promise<Result>
    setShops?(id: string, envIds: string[]): Promise<Result>
    pickAvatar?(id: string): Promise<Result>
    clearAvatar?(id: string): Promise<Result>
    remove?(managerId: string): Promise<Result>
  }
  shops?: {
    list(): Promise<Shop[] | { shops: Shop[] }>
    detect?(): Promise<{ shops: Shop[]; warnings?: string[] }>
    detectAndImport?(envId: string, openOrdersPage?: boolean): Promise<Result>
    refresh?(envId: string): Promise<Result>
    remove?(envId: string): Promise<Result>
  }
  listSessions(): Promise<Session[]>
  createSession(options: Partial<Session>): Promise<Session>
  listModels(): Promise<Model[]>
  getSettings(): Promise<Settings>
  saveSettings(settings: Settings): Promise<Settings>
  getHistory(id: string, managerId?: string): Promise<Message[]>
  generatedImageAction?(sessionId: string, callId: string, action: 'preview' | 'open' | 'reveal'): Promise<string | void>
  etsyListingVerification?(sessionId: string, verificationId: string, action: 'open' | 'retry'): Promise<void>
  setSessionModel(id: string, model: string): Promise<void>
  setSessionEffort?(id: string, effort: string): Promise<unknown>
  attachments?: AttachmentApi
  send(id: string, text: string, options?: { attachments?: string[]; managerId?: string }): Promise<Result | void>
  stop(id: string): Promise<void>
  getStatus(): Promise<Status>
  listWorkspace(path?: string): Promise<FileEntry[]>
  openWorkspacePath(path: string): Promise<void>
  onEvent(listener: (event: AgentEvent) => void): () => void
}
type LegacyShopApi = {
  shopCacheList?: NonNullable<AgentApi['shops']>['list']
  shopDetect?: () => Promise<Shop[] | { shops: Shop[]; warnings?: string[] }>
  shopImportOrRefresh?: (args: { envId: string; openOrdersPage?: boolean }) => Promise<Result>
}
declare global {
  interface Window {
    agentApi?: AgentApi & LegacyShopApi
  }
}
export function adaptApi(api: AgentApi & LegacyShopApi): AgentApi {
  if (api.shops || !api.shopCacheList) return api
  const sync = api.shopImportOrRefresh,
    detect = api.shopDetect
  return {
    ...api,
    shops: {
      list: api.shopCacheList,
      detect:
        detect &&
        (async () => {
          const result = await detect()
          return Array.isArray(result) ? { shops: result } : result
        }),
      detectAndImport: sync && ((envId, openOrdersPage) => sync({ envId, ...(openOrdersPage && { openOrdersPage }) })),
      refresh: sync && ((envId) => sync({ envId })),
    },
  }
}
export function label(shop: Shop) {
  return shop.displayName || shop.shopName || shop.name || shop.envId
}
export function shopAlreadyImported(shop: Shop, existing: Shop[]) {
  return existing.some(s => s.envId === shop.envId ||
    (!!s.shopName && s.shopName.toLowerCase() === shop.shopName?.toLowerCase()))
}
export function preferredShop(shops: Shop[], existing: Shop[], previous = '') {
  const fresh = shops.filter(s => !shopAlreadyImported(s, existing))
  return fresh.find(s => s.envId === previous) ?? fresh.find(s => s.readable)
    ?? fresh.find(s => s.needsOrdersTab) ?? fresh[0] ?? shops[0]
}
function resultMessage(result: Result) {
  const error = typeof result.error === 'string' ? result.error : result.error?.message
  const failed = result.shops?.find(s => !s.ok)
  return result.message || failed?.error || failed?.warning || error || result.summary || result.warnings?.[0]
}
export function assertShopImported(result: Result | undefined, envId: string) {
  if (!result || result.cancelled) throw Error('未完成店铺导入，请重新检测后重试')
  const shop = result.shops?.find(s => s.envId === envId)
  if (result.ok === false || (result.shops ? !shop?.ok : result.ok !== true)) {
    throw Error(shop?.error || shop?.warning || resultMessage(result) || '未确认所选环境导入成功，请重新检测')
  }
}
export function assertSuccess(result?: Result | void) {
  if (result?.ok === false && !result.cancelled)
    throw Error(resultMessage(result) || '操作失败')
}
export function errorText(error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
}
