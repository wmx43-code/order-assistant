import type { ChatLine } from './useWorkbench'

export type OrderBoxStatus = 'running' | 'ready' | 'waiting' | 'failed' | 'done'
export type OrderPendingAction = 'inscription' | 'process' | 'retry' | 'sample' | 'ship' | 'missing-style' | 'failed' | 'retry-jpg' | 'retry-canva' | 'verify-canva' | 'recheck'

export type OrderBoxEntry =
  | { kind: 'progress'; id: string; text: string }
  | { kind: 'detail'; id: string; text: string; tone?: 'normal' | 'warning' | 'error' }
  | { kind: 'card'; id: string; row: ChatLine; label?: string }

export type OrderBox = {
  orderId: string
  sku?: string
  workerLabel?: string
  status: OrderBoxStatus
  statusText: string
  pendingAction?: OrderPendingAction
  previewCount: number
  entries: OrderBoxEntry[]
}

export type PrepEntry =
  | { kind: 'text'; id: string; text: string }
  | { kind: 'card'; id: string; row: ChatLine }

export type TurnGroup =
  | { kind: 'standalone'; row: ChatLine }
  | {
      kind: 'turn'
      id: string
      user?: ChatLine
      active: boolean
      isLatest: boolean
      mode: 'plain' | 'orders' | 'activity'
      rows: ChatLine[]
      prep: PrepEntry[]
      orders: OrderBox[]
      interactive: ChatLine[]
      summary: ChatLine[]
      activityItems: PrepEntry[]
      activityLiveText: string
    }

const ORDER_ID_SOURCE = '(?:\\d{5,30})'
const SINGLE_ORDER_PREFIX = new RegExp(`^#(${ORDER_ID_SOURCE})(?:\\b|(?=[\\s·：:，,、。（(第]))`)
const MULTI_ORDER_WAIT_PREFIX = new RegExp(`^((?:#${ORDER_ID_SOURCE}[、,，\\s]*){2,})(等待重试|待补齐核对|是否[\\s\\S]*)`)
const CANVA_SHOT_TITLE = /^Canva\s*·\s*(\d{5,30})(?:\s*·\s*第\s*\d+\s*件)?\s*·\s*(实物效果图|刻字稿)$/
const ETSY_LISTING_HEADER = /^Etsy 商品\s+(\d+)\b/
const USER_BATCH_IDS = /订单\s+([\d、,，\s]+)/
const ALL_HASH_IDS = /#(\d{5,30})\b/g

function record(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {}
}

function isInteractiveCard(row: ChatLine): boolean {
  if (row.review || row.permission) return true
  if (!row.work) return false
  const data = record(row.work.data)
  if (row.work.name === 'etsy_listing_verification' || data.kind === 'etsy-listing-verification') return true
  if (row.work.name === 'task_dispatch' || data.kind === 'task-dispatch') return true
  if (data.kind === 'generated-image') return true
  return false
}

function isEtsyGalleryCard(row: ChatLine): boolean {
  if (row.work?.name !== 'browser_screenshot') return false
  const data = record(row.work.data)
  const title = String(data.title || record(row.work.args).title || '')
  return title.includes('Etsy 商品图册')
}

function canvaShotOrderId(row: ChatLine): { orderId: string; label: string } | null {
  if (row.work?.name !== 'browser_screenshot') return null
  const data = record(row.work.data)
  const title = String(data.title || record(row.work.args).title || '')
  const match = CANVA_SHOT_TITLE.exec(title)
  if (!match) return null
  return { orderId: match[1], label: match[2] }
}

function workOrderId(row: ChatLine): string | null {
  const canva = canvaShotOrderId(row)
  if (canva) return canva.orderId
  const data = record(row.work?.data)
  const raw = data.orderId
  if (typeof raw === 'string' && /^\d{5,30}$/.test(raw)) return raw
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw)
  return null
}

function isPrepParagraph(text: string): boolean {
  return (
    /^已通过店小秘实时列表核实订单归属/.test(text) ||
    /^已打开\s+\d+\s+单的 Etsy 商品页/.test(text) ||
    /^Etsy 本地快照时间：/.test(text) ||
    /^发货员已完成(?:商品链接分组|同店铺链接与同图分队)/.test(text)
  )
}

function isProgressLine(text: string): boolean {
  return (
    /^#\d{5,30}\s+(?:正在|Canva 搜索未返回|没有名为|已新建\s+20|第\s*\d+\s*件在「|已分配给子助理)/.test(text) ||
    /^#\d{5,30}\s+读取订单和产品表工艺/.test(text)
  )
}

function extractWorkerLabel(text: string): string | undefined {
  const m = /^#\d{5,30}\s+已分配给(子助理\s*\d+)（([^）·]+)/.exec(text)
  if (!m) return undefined
  return `${m[1]} · ${m[2].trim()}`
}

function extractSku(text: string): string | undefined {
  const patterns = [
    /^#\d{5,30}\s*·\s*([A-Za-z0-9][A-Za-z0-9_-]{2,})/,
    /^#\d{5,30}\s+(?:第\s*\d+\s*件\s+)?([A-Za-z][A-Za-z0-9_-]{2,})\s+(?:刻字待确认|工艺待确认|缺少样式|待补素材)/,
    /^- #\d{5,30}(?:\s+第\s*\d+\s*件)?[：:]\s*([A-Za-z][A-Za-z0-9_-]{2,})\b/,
  ]
  for (const re of patterns) {
    const m = re.exec(text)
    if (m?.[1]) return m[1]
  }
  return undefined
}

function conciseLine(text: string, maxLen = 48): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  if (oneLine.length <= maxLen) return oneLine
  return oneLine.slice(0, maxLen - 1) + '…'
}

function stripOrderPrefix(orderId: string, text: string): string {
  return text.replace(new RegExp(`^#${orderId}[\\s·　:：]*`), '').trim()
}

function splitParagraphs(text: string): string[] {
  return text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
}

function extractUserOrderIds(user?: ChatLine): string[] {
  const text = user?.text || ''
  if (!text) return []
  const ids: string[] = []
  const add = (id: string) => {
    if (id && !ids.includes(id)) ids.push(id)
  }
  const batchMatch = USER_BATCH_IDS.exec(text)
  if (batchMatch) {
    for (const part of batchMatch[1].split(/[、,，\s]+/)) {
      if (/^\d{5,30}$/.test(part)) add(part)
    }
  }
  for (const m of text.matchAll(ALL_HASH_IDS)) add(m[1])
  return ids
}

function hasOrderWorkflowSignals(responses: ChatLine[]): boolean {
  for (const row of responses) {
    if (workOrderId(row)) return true
    if (isEtsyGalleryCard(row)) return true
    if (row.work?.name === 'etsy_listing_verification' || row.work?.name === 'order_action_step') return true
    if (row.role === 'assistant' && row.text) {
      for (const para of splitParagraphs(row.text)) {
        if (SINGLE_ORDER_PREFIX.test(para)) return true
        if (MULTI_ORDER_WAIT_PREFIX.test(para)) return true
        if (ETSY_LISTING_HEADER.test(para)) return true
      }
    }
  }
  return false
}

function inferStatus(box: OrderBox, active: boolean): { status: OrderBoxStatus; statusText: string; pendingAction?: OrderPendingAction } {
  let status: OrderBoxStatus = active ? 'running' : 'done'
  let statusText = active ? '等待处理' : '已记录'
  let pendingAction: OrderPendingAction | undefined

  for (const entry of box.entries) {
    if (entry.kind === 'card') {
      const canva = canvaShotOrderId(entry.row)
      if (canva) {
        status = 'ready'
        statusText = box.previewCount > 0 ? `已出图 · ${box.previewCount} 张预览` : '已生成预览'
        pendingAction = 'sample'
      }
      continue
    }
    const clean = stripOrderPrefix(box.orderId, entry.text)
    if (entry.kind === 'progress') {
      if (status !== 'failed' && status !== 'waiting' && status !== 'ready') {
        status = active ? 'running' : 'done'
      }
      statusText = conciseLine(clean)
      continue
    }
    // Detail entries determine authoritative status
    if (/^Canva 待验证/.test(clean)) {
      status = 'waiting'
      statusText = 'Canva 待验证'
      pendingAction = /^Canva 待验证（保存 JPG）/.test(clean) ? 'retry-jpg' : 'verify-canva'
    } else if (/^素材加载待重试/.test(clean)) {
      status = 'waiting'
      statusText = '素材加载待重试'
      pendingAction = 'retry-canva'
    } else if (/待补素材|缺少样式|里没找到 .* 可核实样例|没找到 .* 可核实刻字样例|请补上/.test(clean) && !/net::ERR_|未加载|超时|连接已中断/.test(clean)) {
      status = 'waiting'
      statusText = '待补素材'
      pendingAction = 'missing-style'
    } else if (/^失败[：:]/.test(clean)) {
      status = 'failed'
      statusText = conciseLine(clean.replace(/^失败[：:]\s*/, '失败：'))
      pendingAction = /^失败[：:]\s*Canva 第 \d+ 页：(未找到分享入口|分享菜单中未找到下载|下载面板未出现文件类型)$/.test(clean)
        ? 'retry-jpg' : 'failed'
    } else if (/读取 Etsy 商品页.*失败[：:]/.test(clean)) {
      if (/人机验证|限制了访问|登录/.test(clean)) {
        status = 'waiting'
        statusText = 'Etsy 需要人机验证'
        pendingAction = 'retry'
      } else {
        status = 'failed'
        statusText = conciseLine(clean)
        pendingAction = 'failed'
      }
    } else if (/刻字待确认/.test(clean)) {
      status = 'waiting'
      statusText = '刻字待确认'
      pendingAction = 'inscription'
    } else if (/工艺待确认/.test(clean)) {
      status = 'waiting'
      statusText = '工艺待确认'
      pendingAction = 'process'
    } else if (/等待重试/.test(clean)) {
      status = 'waiting'
      statusText = '等待验证后重试'
      pendingAction = 'retry'
    } else if (/待补齐核对/.test(clean)) {
      status = 'waiting'
      statusText = '待补齐核对'
      pendingAction = 'recheck'
    } else if (/Etsy Font .* 对应 Canva/.test(clean)) {
      status = 'ready'
      statusText = box.previewCount > 0 ? `已出图 · ${box.previewCount} 张预览` : '已生成预览'
      pendingAction = 'sample'
    } else if (/20 × 20 cm JPG 已保存|已保存本商品/.test(clean)) {
      status = 'done'
      statusText = 'JPG 已保存'
      pendingAction = undefined
    } else if (/已审核|已申请运单号|店小秘已接受运单号申请/.test(clean)) {
      status = 'done'
      statusText = conciseLine(clean)
      pendingAction = undefined
    } else if (/待补填|字段已核对/.test(clean)) {
      status = 'ready'
      statusText = conciseLine(clean)
      pendingAction = undefined
    } else if (/本地目录.*材料齐全.*(?:直接进入申请前核对|跳过重复出图)/.test(clean)) {
      if (status !== 'failed' && status !== 'waiting') {
        status = 'ready'
        statusText = '本地材料齐全 · 待确认发货'
        pendingAction = 'ship'
      }
    } else if (/申请前核对（ADS vs 店小秘）/.test(clean)) {
      if (status !== 'failed' && status !== 'waiting') {
        status = 'ready'
        statusText = '已完成申请前核对'
        pendingAction = 'ship'
      }
    } else if (/^物流[：:]/.test(clean)) {
      if (status !== 'failed' && status !== 'waiting' && pendingAction !== 'sample') {
        status = 'ready'
        statusText = statusText === '本地材料齐全 · 待确认发货' ? '已完成申请前核对' : statusText || '已完成申请前核对'
        pendingAction = 'ship'
      }
    } else if (/工艺是/.test(clean) && status !== 'failed' && status !== 'waiting' && status !== 'ready') {
      status = 'done'
      statusText = conciseLine(clean)
      pendingAction = undefined
    }
  }

  // If the turn is still active and this order only has progress entries (not terminal), keep running.
  if (active && status === 'done' && box.entries.length > 0 && box.entries.every((e) => e.kind === 'progress')) {
    status = 'running'
  }
  return { status, statusText, pendingAction }
}

function buildOrderTurn(id: string, user: ChatLine | undefined, responses: ChatLine[], active: boolean, isLatest: boolean): TurnGroup {
  const prep: PrepEntry[] = []
  const orderMap = new Map<string, OrderBox>()
  const orderList: OrderBox[] = []
  const interactive: ChatLine[] = []
  const summary: ChatLine[] = []
  const listingOrders = new Map<string, string[]>()

  function ensureOrder(orderId: string): OrderBox {
    let box = orderMap.get(orderId)
    if (!box) {
      box = {
        orderId,
        status: active ? 'running' : 'done',
        statusText: active ? '排队中' : '未产生记录',
        previewCount: 0,
        entries: [],
      }
      orderMap.set(orderId, box)
      orderList.push(box)
    }
    return box
  }

  // Preserve the user's requested order sequence first.
  for (const oid of extractUserOrderIds(user)) ensureOrder(oid)

  let entrySeq = 0
  const nextId = (prefix: string) => `${id}-${prefix}-${++entrySeq}`

  for (const row of responses) {
    if (isInteractiveCard(row)) {
      interactive.push(row)
      continue
    }

    if (row.work) {
      const canva = canvaShotOrderId(row)
      if (canva) {
        const box = ensureOrder(canva.orderId)
        box.previewCount += 1
        box.entries.push({ kind: 'card', id: row.id || nextId('canva'), row, label: canva.label })
        continue
      }

      if (isEtsyGalleryCard(row)) {
        const data = record(row.work.data)
        const url = String(data.url || '')
        const lid = /\/listing\/(\d+)/.exec(url)?.[1]
        const owners = lid ? listingOrders.get(lid) : undefined
        if (owners?.length) {
          for (const oid of owners) {
            ensureOrder(oid).entries.push({ kind: 'card', id: `${row.id || nextId('etsy')}-${oid}`, row, label: 'Etsy 商品图册' })
          }
        } else {
          prep.push({ kind: 'card', id: row.id || nextId('prep-card'), row })
        }
        continue
      }

      const oid = workOrderId(row)
      if (oid) {
        ensureOrder(oid).entries.push({ kind: 'card', id: row.id || nextId('work'), row })
        continue
      }

      prep.push({ kind: 'card', id: row.id || nextId('prep-work'), row })
      continue
    }

    if (row.role === 'assistant' && row.text) {
      const residual: string[] = []
      for (const para of splitParagraphs(row.text)) {
        if (isPrepParagraph(para)) {
          prep.push({ kind: 'text', id: nextId('prep'), text: para })
          continue
        }

        const listingMatch = ETSY_LISTING_HEADER.exec(para)
        if (listingMatch) {
          const lid = listingMatch[1]
          const lines = para.split('\n')
          const header = lines[0]
          const linesByOrder = new Map<string, string[]>()
          for (const line of lines.slice(1)) {
            const m = /^- #(\d{5,30})\b/.exec(line.trim())
            if (!m) continue
            const oid = m[1]
            const box = ensureOrder(oid)
            const sku = extractSku(line.trim())
            if (sku && !box.sku) box.sku = sku
            const list = linesByOrder.get(oid) || []
            list.push(line.trim())
            linesByOrder.set(oid, list)
          }
          if (linesByOrder.size) {
            for (const [oid, orderLines] of linesByOrder.entries()) {
              ensureOrder(oid).entries.push({
                kind: 'detail',
                id: nextId('listing'),
                text: `${header}\n${orderLines.join('\n')}`,
                tone: 'normal',
              })
            }
            listingOrders.set(lid, [...linesByOrder.keys()])
          } else {
            prep.push({ kind: 'text', id: nextId('listing-prep'), text: para })
          }
          continue
        }

        const multiWait = MULTI_ORDER_WAIT_PREFIX.exec(para)
        if (multiWait) {
          const ids = [...multiWait[1].matchAll(ALL_HASH_IDS)].map((m) => m[1])
          const rest = multiWait[2].trim()
          if (ids.length >= 2 && /^(?:等待重试|待补齐核对)/.test(rest)) {
            for (const oid of ids) {
              ensureOrder(oid).entries.push({ kind: 'detail', id: nextId('wait'), text: `#${oid} ${rest}`, tone: 'warning' })
            }
            continue
          }
          residual.push(para)
          continue
        }

        const singleMatch = SINGLE_ORDER_PREFIX.exec(para)
        if (singleMatch) {
          const oid = singleMatch[1]
          const clean = stripOrderPrefix(oid, para)
          // Keep standalone confirmation questions (e.g. "#4277950768 是否申请运单号？") visible outside the folded box.
          if (/^是否(?:申请运单号|通过|审核|确认)/.test(clean)) {
            residual.push(para)
            continue
          }
          const box = ensureOrder(oid)
          const sku = extractSku(para)
          if (sku && !box.sku) box.sku = sku
          const worker = extractWorkerLabel(para)
          if (worker) box.workerLabel = worker
          if (isProgressLine(para)) {
            box.entries.push({ kind: 'progress', id: nextId('prog'), text: para })
          } else {
            // Avoid rendering duplicate identical pre-ship check blocks or logistics lines inside the same order box.
            if (box.entries.some((e) => e.kind === 'detail' && e.text === para)) {
              continue
            }
            const tone: 'normal' | 'warning' | 'error' = /待补素材|缺少样式|里没找到 .* 可核实样例|没找到 .* 可核实刻字样例/.test(clean)
              ? 'warning'
              : /^失败[：:]/.test(clean)
                ? 'error'
                : /(?:待确认|等待重试|素材加载待重试|Canva 待验证|人机验证|待补齐核对)/.test(clean)
                  ? 'warning'
                  : 'normal'
            box.entries.push({ kind: 'detail', id: nextId('detail'), text: para, tone })
          }
          continue
        }

        // Purely redundant summary repeating failures already shown inside individual failed order boxes.
        if (/^失败\s+\d+\s+单（[\s\S]+）。?$/.test(para)) {
          const mentioned = [...para.matchAll(ALL_HASH_IDS)].map((m) => m[1])
          if (mentioned.length > 0 && mentioned.every((oid) => orderMap.has(oid))) {
            continue
          }
        }

        residual.push(para)
      }

      if (residual.length) {
        summary.push({ ...row, text: residual.join('\n\n') })
      }
      continue
    }

    summary.push(row)
  }

  // Drop empty placeholder boxes (e.g. user mentioned an ID that never received any entry when finished)
  const visibleOrders = orderList.filter((box) => box.entries.length > 0 || active)
  for (const box of visibleOrders) {
    const inferred = inferStatus(box, active)
    box.status = inferred.status
    box.statusText = inferred.statusText
    box.pendingAction = inferred.pendingAction
  }

  return {
    kind: 'turn',
    id,
    user,
    active,
    isLatest,
    mode: visibleOrders.length > 0 ? 'orders' : 'plain',
    rows: responses,
    prep,
    orders: visibleOrders,
    interactive,
    summary,
    activityItems: [],
    activityLiveText: '',
  }
}

function buildActivityTurn(id: string, user: ChatLine | undefined, responses: ChatLine[], active: boolean, isLatest: boolean): TurnGroup {
  const nonInteractiveTools = responses.filter((r) => r.work && !isInteractiveCard(r))
  // Only collapse into an activity box when a non-order turn has 2+ intermediate tool steps.
  if (nonInteractiveTools.length < 2) {
    return {
      kind: 'turn',
      id,
      user,
      active,
      isLatest,
      mode: 'plain',
      rows: responses,
      prep: [],
      orders: [],
      interactive: [],
      summary: [],
      activityItems: [],
      activityLiveText: '',
    }
  }

  let lastToolIdx = -1
  for (let i = responses.length - 1; i >= 0; i--) {
    if (responses[i].work && !isInteractiveCard(responses[i])) {
      lastToolIdx = i
      break
    }
  }

  const activityItems: PrepEntry[] = []
  const interactive: ChatLine[] = []
  const summary: ChatLine[] = []
  let activityLiveText = ''

  responses.forEach((row, idx) => {
    if (isInteractiveCard(row)) {
      interactive.push(row)
      return
    }
    if (row.work) {
      activityItems.push({ kind: 'card', id: row.id, row })
      activityLiveText = `执行工具：${row.work.name}`
      return
    }
    if (idx < lastToolIdx && row.role === 'assistant' && row.text && !row.attachments?.length && !row.shopReceipt) {
      activityItems.push({ kind: 'text', id: row.id, text: row.text })
      activityLiveText = conciseLine(row.text, 44)
      return
    }
    summary.push(row)
  })

  return {
    kind: 'turn',
    id,
    user,
    active,
    isLatest,
    mode: 'activity',
    rows: responses,
    prep: [],
    orders: [],
    interactive,
    summary,
    activityItems,
    activityLiveText,
  }
}

export function groupChatTurns(messages: ChatLine[], working: boolean): TurnGroup[] {
  const groups: TurnGroup[] = []
  let currentUser: ChatLine | undefined
  let currentResponses: ChatLine[] = []
  let turnSeq = 0

  const flush = (isLast: boolean) => {
    if (!currentUser && !currentResponses.length) return
    const turnId = currentUser?.id || currentResponses[0]?.id || `turn-${++turnSeq}`
    const active = working && isLast
    if (hasOrderWorkflowSignals(currentResponses)) {
      groups.push(buildOrderTurn(turnId, currentUser, currentResponses, active, isLast))
    } else {
      groups.push(buildActivityTurn(turnId, currentUser, currentResponses, active, isLast))
    }
    currentUser = undefined
    currentResponses = []
  }

  for (const row of messages) {
    if (row.role === 'notice' && row.kind === 'compacted') {
      flush(false)
      groups.push({ kind: 'standalone', row })
      continue
    }
    if (row.role === 'user') {
      flush(false)
      currentUser = row
      continue
    }
    currentResponses.push(row)
  }
  flush(true)
  return groups
}
