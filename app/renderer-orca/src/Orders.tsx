import { Fragment, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ArrowLeft, ChevronRight, Copy, RefreshCw, Search, Store } from 'lucide-react'
import { IconButton } from './Shell'
import type { ReactNode } from 'react'
import { approval } from './Cards'
import { errorText, label } from './api'
import type { OrderAction, OrderDetail, OrderList, OrderPackage, OrderRow } from './api'
import type { Workbench } from './useWorkbench'
import { WarehouseMoveFeedback } from './warehousepackages'
import type { WarehouseMoveApi, WarehouseMoveResult } from './warehousepackages'
import { warehouseBox, warehouseRowState } from './warehouseRows'
import { rowErrorText } from './orderRowText'

const core = ['待审核', '待处理', '仓库']
function status(row: OrderRow) {
  if (row.lookupError) return '查询失败'
  if (row.found === false) return '未找到'
  return (
    row.dxmStatus?.label ||
    [row.dxmStatus?.main, row.dxmStatus?.sub].filter(Boolean).join('-') ||
    row.dxmStateCn ||
    row.dxmState ||
    '未知状态'
  )
}
function groupName(name: string, shopSource: boolean) {
  if (name.startsWith('运单号申请-') || (!shopSource && name === '运单号申请')) return '仓库'
  return name.split('-')[0].trim()
}
function orderGroups(list: OrderList) {
  const buckets = new Map<string, OrderRow[]>(core.map((name) => [name, []]))
  const reported = new Map<string, number>()
  for (const count of list.sidebarCounts || []) {
    const name = groupName(count.label, true)
    if (typeof count.reportedCount === 'number')
      reported.set(name, (reported.get(name) || 0) + count.reportedCount)
  }
  for (const count of list.groupCounts || []) {
    if (typeof count.reportedCount === 'number')
      reported.set(groupName(count.label, false), count.reportedCount)
  }
  for (const row of list.orders || []) {
    const state = status(row)
    const names =
      row.found === false || row.lookupError
        ? ['未找到 / 查询失败']
        : [
            ...(row.groups || []),
            ...state
              .split(/\s*\/\s*/)
              .filter((s) => s !== '未知状态')
              .map((s) => groupName(s, list.source === 'dxm-shop')),
          ]
    for (const name of new Set(names.length ? names : ['其他'])) {
      const bucket = buckets.get(name) || []
      bucket.push(row)
      buckets.set(name, bucket)
    }
  }
  for (const [name, n] of reported) if (n && !buckets.has(name)) buckets.set(name, [])
  return Array.from(buckets, ([name, orders]) => ({ name, orders, reported: reported.get(name) }))
    .filter((g) => g.name !== '已交运')
}
function detailAction(detail: OrderDetail): OrderAction | undefined {
  const live = (detail.packages || []).filter(
    (p) => String(p.isRemoved) !== '1' && String(p.isVoided) !== '1',
  )
  const states = live.length
    ? live.map((p) => p.orderState || p.dxmStatus?.main)
    : [detail.dxmStatus?.main || detail.dxmStatus?.label]
  if (states.every((s) => s === 'paid' || s === '待审核')) return 'audit'
  if (states.every((s) => s === 'approved' || s === '待处理')) return 'ship'
}
const fieldNames: Record<string, string> = {
  orderId: '订单号',
  shop: '所属店铺',
  envId: '环境 ID',
  fetchedAt: '读取时间',
  dxmStatus: '店小秘状态',
  orderState: '订单状态',
  packages: '包裹',
  productList: '商品明细',
  dxmPackageAddr: '收货地址',
  buyerName: '买家姓名',
  buyerAccount: '买家账号',
  buyerCountry: '买家国家',
  orderAmount: '订单金额',
  orderUnit: '币种',
  shipAmount: '运费',
  packageNumber: '包裹号',
  trackingNumber: '运单号',
  agentProviderName: '物流渠道',
  storageName: '仓库',
  warehouseName: '目标仓库',
  id: 'ID',
  label: '状态',
  main: '主状态',
  sub: '子状态',
  name: '名称',
  productName: '商品名称',
  sku: 'SKU',
  quantity: '数量',
  contactPerson: '收件人',
  companyName: '公司',
  email: '邮箱',
  phoneNumber: '电话',
  mobile: '手机',
  detailAddress: '地址行 1',
  address2: '地址行 2',
  city: '城市',
  province: '省 / 州',
  zip: '邮编',
  countryEn: '国家',
  errorMsg: '异常',
  warningMessage: '预警',
  buyerMessage: '买家留言',
  comment: '备注',
}
function Fields({ value }: { value: unknown }) {
  if (value === null || value === undefined || value === '') return <span>—</span>
  if (typeof value !== 'object') return <span>{String(value)}</span>
  if (Array.isArray(value))
    return (
      <div>
        {value.map((item, i) => (
          <div key={i} className="order-record">
            <Fields value={item} />
          </div>
        ))}
      </div>
    )
  return (
    <dl className="order-fields">
      {Object.entries(value).map(([key, v]) => (
        <div key={key}>
          <dt title={key}>{fieldNames[key] || key}</dt>
          <dd>
            <Fields value={v} />
          </dd>
        </div>
      ))}
    </dl>
  )
}
const packageSections = [
  [
    '异常与提醒',
    [
      'errorMsg',
      'warningMessage',
      'warehouseBackReason',
      'cancelComment',
      'isAddressException',
      'buyerRequestedCancel',
    ],
  ],
  [
    '基本信息与金额',
    [
      'packageNumber',
      'orderState',
      'buyerName',
      'buyerAccount',
      'buyerCountry',
      'orderAmount',
      'orderAmountStr',
      'orderUnit',
      'shipAmount',
      'refundAmount',
      'orderPayTime',
      'orderCreateTime',
    ],
  ],
  [
    '物流与仓库',
    [
      'trackingNumber',
      'agentProviderName',
      'buyerSelectProvider',
      'storageName',
      'warehouseName',
      'platformWarehouseName',
      'goodsShelfName',
      'weight',
    ],
  ],
  ['收货地址', ['dxmPackageAddr']],
  ['商品与定制', ['productList']],
  ['备注', ['buyerMessage', 'comment', 'commentList']],
] as const
function PackageDetails({
  pkg,
  index,
  report,
}: {
  pkg: OrderPackage
  index: number
  report: (e: unknown) => void
}) {
  const used = new Set<string>(packageSections.flatMap(([, keys]) => [...keys]))
  const address =
    pkg.dxmPackageAddr && typeof pkg.dxmPackageAddr === 'object'
      ? (pkg.dxmPackageAddr as Record<string, unknown>)
      : null
  const copy = (value: string) => void navigator.clipboard.writeText(value).catch(report)
  const copyAddress = () => {
    if (address)
      copy(
        [
          'contactPerson',
          'companyName',
          'detailAddress',
          'address2',
          'apartmentNumber',
          'city',
          'province',
          'zip',
          'countryEn',
          'email',
          'phoneNumber',
          'mobile',
        ]
          .map((k) => address[k])
          .filter(Boolean)
          .join('\n'),
      )
  }
  return (
    <section className="order-package">
      <h3>
        包裹 {index + 1} · {String(pkg.packageNumber || pkg.id || '')}
      </h3>
      {packageSections.map(([title, keys]) => {
        const fields = Object.fromEntries(
          keys
            .filter(
              (k) => pkg[k] !== undefined && pkg[k] !== null && pkg[k] !== '' && pkg[k] !== false,
            )
            .map((k) => [k, pkg[k]]),
        )
        if (!Object.keys(fields).length) return null
        return (
          <details
            key={title}
            className="order-group"
            open={title === '异常与提醒' || title === '基本信息与金额'}
          >
            <summary>{title}</summary>
            <Fields value={fields} />
            {title === '收货地址' && address && <button onClick={copyAddress}>复制收货地址</button>}
            {title === '物流与仓库' && !!pkg.trackingNumber && (
              <button onClick={() => copy(String(pkg.trackingNumber))}>复制运单号</button>
            )}
            {title === '基本信息与金额' && !!pkg.packageNumber && (
              <button onClick={() => copy(String(pkg.packageNumber))}>复制包裹号</button>
            )}
          </details>
        )
      })}
      <details className="order-group">
        <summary>其他包裹字段</summary>
        <Fields value={Object.fromEntries(Object.entries(pkg).filter(([key]) => !used.has(key)))} />
      </details>
    </section>
  )
}
function Group({
  name,
  rows,
  reported,
  filter,
  chosen,
  toggle,
  show,
  children,
  selectionDisabled,
  rowState,
  selectable: selectableProp,
}: {
  name: string
  rows: OrderRow[]
  reported?: number
  filter: string
  chosen: Set<string>
  toggle: (ids: string[], on: boolean) => void
  show?: (id: string) => void
  children?: ReactNode
  selectionDisabled?: boolean
  rowState?: (row: OrderRow) => { disabled?: boolean; note?: string }
  selectable?: boolean
}) {
  const [limit, setLimit] = useState(50)
  const selectable = selectableProp ?? core.slice(0, 2).includes(name)
  const visible = rows.filter((r) => String(r.orderId).includes(filter))
  const selectableVisible = visible.filter((r) => !rowState?.(r)?.disabled)
  if (filter && !visible.length) return null
  return (
    <details className="order-group" open={!!filter || selectable || rows.length <= 50}>
      <summary>
        {name}
        <span>
          {visible.length}
          {reported !== undefined && reported !== rows.length && ` · 店小秘报 ${reported}`}
        </span>
      </summary>
      {children}
      {!!visible.length && selectable && (
        <label className="order-select">
          <input
            type="checkbox"
            disabled={selectionDisabled || !selectableVisible.length}
            aria-label={`全选${name}`}
            checked={
              selectableVisible.length > 0 &&
              selectableVisible.every((r) => chosen.has(r.orderId))
            }
            ref={(el) => {
              if (el)
                el.indeterminate =
                  selectableVisible.some((r) => chosen.has(r.orderId)) &&
                  !selectableVisible.every((r) => chosen.has(r.orderId))
            }}
            onChange={(e) =>
              toggle(
                selectableVisible.map((r) => r.orderId),
                e.target.checked,
              )
            }
          />{' '}
          全选本组
        </label>
      )}
      {visible.slice(0, limit).map((row) => {
        const info = rowState?.(row)
        const error = row.lookupError || row.errorMsg
        return (
          <div className="order-row" key={row.orderId}>
            {selectable && (
              <input
                type="checkbox"
                disabled={selectionDisabled || info?.disabled}
                aria-label={`选择订单 ${row.orderId}`}
                checked={chosen.has(row.orderId)}
                onChange={(e) => toggle([row.orderId], e.target.checked)}
              />
            )}
            <button disabled={!show} onClick={() => show?.(row.orderId)}>
              <strong>#{row.orderId}</strong>
              <small>
                {[
                  status(row),
                  info?.note,
                  row.buyer,
                  row.etsyTotal,
                  row.packageNumber,
                  row.logistics,
                  rowErrorText(error, info?.note),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
              <ChevronRight aria-hidden="true" />
            </button>
          </div>
        )
      })}
      {visible.length > limit && (
        <button className="secondary" onClick={() => setLimit(limit + 50)}>
          再显示 50 单
        </button>
      )}
      {!visible.length && <p className="empty-small">暂无订单</p>}
    </details>
  )
}
export function Orders({ w }: { w: Workbench }) {
  const [order, setOrder] = useState(''),
    [query, search] = useState(''),
    [chosen, choose] = useState(new Set<string>()),
    [reviewChosen, chooseReview] = useState(new Set<string>()),
    [warehouseChosen, chooseWarehouse] = useState(new Set<string>()),
    [warehouseRunning, setWarehouseRunning] = useState(false),
    [warehouseResult, setWarehouseResult] = useState<WarehouseMoveResult>(),
    [warehouseError, setWarehouseError] = useState(''),
    [prepare, setPrepare] = useState<OrderAction | 'batch'>()
  const waiting = Boolean(approval(w.messages, w.active))
  const envId = w.shop!.envId,
    sessionId = w.selected,
    scroll = useRef<HTMLDivElement>(null),
    listScroll = useRef(0)
  const cache = w.orderCache.forShop(envId)
  const listRead = useSyncExternalStore(cache.subscribe, () => cache.lists.get('list'))
  const detailRead = useSyncExternalStore(cache.subscribe, () => cache.details.get(order))
  const list = listRead?.value, detail = detailRead?.value
  const current = order ? detailRead : listRead
  const loading = !current || current.loading, error = current?.error
  const fetchedAt = (order ? detail?.fetchedAt : list?.fetchedAt) || current?.readAt
  const read = useCallback((force = false) => {
    if (order) return cache.read(cache.details, order,
      () => w.api.getOrderDetail!({ sessionId, envId, orderId: order }), force)
    return cache.read(cache.lists, 'list', () => w.api.getOrderStates!({ sessionId, envId }), force)
  }, [cache, order, sessionId, envId, w.api])
  useEffect(() => {
    if (!current) void read()
  }, [current, read])
  useEffect(() => { setPrepare(undefined) }, [order, current?.loading])
  useEffect(() => {
    if (!list) return
    const groups = orderGroups(list)
    const review = new Set(groups.find(g => g.name === '待审核')?.orders.map(r => r.orderId))
    const batch = new Set(groups.find(g => g.name === '待处理')?.orders.map(r => r.orderId))
    const warehouse = new Set(
      groups
        .find(g => g.name === '仓库')
        ?.orders.filter(r => !warehouseRowState(r).disabled)
        .map(r => r.orderId),
    )
    if (!w.api.review) for (const id of review) batch.add(id)
    chooseReview(old => new Set([...old].filter(id => review.has(id))))
    choose(old => new Set([...old].filter(id => batch.has(id))))
    chooseWarehouse(old => new Set([...old].filter(id => warehouse.has(id))))
  }, [list, w.api.review])
  useEffect(() => {
    if (!loading && scroll.current) scroll.current.scrollTop = order ? 0 : listScroll.current
  }, [loading, order])
  useEffect(() => {
    const back = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && order && !document.querySelector('dialog[open]')) setOrder('')
    }
    window.addEventListener('keydown', back)
    return () => window.removeEventListener('keydown', back)
  }, [order])
  function toggle(ids: string[], on: boolean, kind: 'review' | 'warehouse' | 'batch' = 'batch') {
    if (kind === 'batch') setPrepare(undefined)
    const setSelection = kind === 'review' ? chooseReview : kind === 'warehouse' ? chooseWarehouse : choose
    setSelection((old) => {
      const next = new Set(old)
      for (const id of ids)
        if (on) next.add(id)
        else next.delete(id)
      return next
    })
  }
  const groups = list ? orderGroups(list) : [],
    action = detail && detailAction(detail)
  const warehouseApi = (w.api as typeof w.api & { warehouse?: WarehouseMoveApi }).warehouse
  async function moveWarehouse(orderIds: string[]) {
    if (!warehouseApi?.move || warehouseRunning || !orderIds.length) return
    setWarehouseRunning(true)
    setWarehouseError('')
    setWarehouseResult(undefined)
    try {
      const result = await warehouseApi.move({ sessionId, envId, orderIds })
      if (!result || result.kind !== 'warehouse-move') throw Error('仓库操作返回了无效结果')
      setWarehouseResult(result)
      const movedIds = new Set(result.moved.map((row) => row.orderId))
      if (movedIds.size) chooseWarehouse(old => new Set([...old].filter(id => !movedIds.has(id))))
    } catch (error) {
      setWarehouseError(errorText(error))
    } finally {
      setWarehouseRunning(false)
    }
  }
  const warnings = new Set(list?.warnings?.filter(text =>
    !/店小秘当前状态列表 \d+ 条，面板含历史及合并包裹共 \d+ 单$/.test(text)
  ))
  for (const r of [...(list?.rangeCounts || []), ...(list?.sidebarCounts || [])])
    if (
      typeof r.reportedCount === 'number' &&
      typeof r.packageCount === 'number' &&
      r.reportedCount !== r.packageCount
    )
      warnings.add(`${r.label}：店小秘报 ${r.reportedCount} 条，实际读取 ${r.packageCount} 个包裹`)
  const startBatch = () => {
    const audit = w.api.review ? [] :
      groups
        .find((g) => g.name === '待审核')
        ?.orders.map((r) => r.orderId)
        .filter((id) => chosen.has(id)) || []
    const ship =
      groups
        .find((g) => g.name === '待处理')
        ?.orders.map((r) => r.orderId)
        .filter((id) => chosen.has(id) && !audit.includes(id)) || []
    void w
      .startOrders(
        [
          { action: 'audit', ids: audit },
          { action: 'ship', ids: ship },
        ],
        true,
      )
      .then(() => choose(new Set()))
      .catch(w.report)
  }
  return (
    <div className="panel-scroll orders" ref={scroll}>
      <h2 className="panel-heading">
        {order ? (
          <IconButton label="返回订单列表" onClick={() => setOrder('')}>
            <ArrowLeft />
          </IconButton>
        ) : (
          <Store />
        )}
        {order ? '订单详情' : '店铺订单'}
        <IconButton label="刷新订单" disabled={loading} onClick={() => void read(true)}>
          <RefreshCw />
        </IconButton>
      </h2>
      <small>
        {label(w.shop!)}
        {list && ` · ${list.total ?? list.orders.length} 单`}
        {typeof fetchedAt === 'string' && ` · 读取时间 ${new Date(fetchedAt).toLocaleString()}`}
        {(list?.snapshotFetchedAt || w.shop?.fetchedAt) &&
          ` · Etsy 快照 ${list?.snapshotFetchedAt || w.shop?.fetchedAt}`}
      </small>
      {error && (
        <div className="error" role="alert">
          {error}
          <button onClick={() => void read(true)}>重试</button>
          {/Edge|Chrome|专用浏览器|登录|标签页|店小秘/i.test(error) && w.api.browser && (
            <small>请在左栏「环境状态」查看专用浏览器。</small>
          )}
        </div>
      )}
      {loading && <p role="status">正在读取{order ? '详情' : '订单'}…</p>}
      {!order && <WarehouseMoveFeedback result={warehouseResult} error={warehouseError} running={warehouseRunning} />}
      {!order && list && (
        <>
          <label className="search">
            <Search />
            <input
              type="search"
              placeholder="搜索订单号"
              value={query}
              onChange={(e) => search(e.target.value.trim())}
            />
          </label>
          {Array.from(warnings).map((text) => (
            <p key={text} className="order-warning">
              {text}
            </p>
          ))}
          {groups.map((g) => {
            const review = g.name === '待审核' && !!w.api.review
            const pending = g.name === '待处理'
            const pendingIds = pending
              ? g.orders.filter((r) => chosen.has(r.orderId)).map((r) => r.orderId)
              : []
            const disabled = w.working || !w.historyReady || loading || !!error || waiting || w.processingReview
            const show = w.api.getOrderDetail && ((id: string) => {
              listScroll.current = scroll.current?.scrollTop || 0
              setOrder(id)
            })
            if (g.name === '仓库') {
              const successRows = g.orders.filter((r) => warehouseBox(r) === 'success')
              const failedRows = g.orders.filter((r) => warehouseBox(r) === 'fail')
              const successIds = successRows
                .filter((r) => warehouseChosen.has(r.orderId))
                .map((r) => r.orderId)
              return (
                <Fragment key={g.name}>
                  <Group name="申请成功" rows={successRows} filter={query} selectable
                    chosen={warehouseChosen} toggle={(ids, on) => toggle(ids, on, 'warehouse')}
                    rowState={warehouseRowState} show={show}>
                    <div className="review-panel-actions">
                      <button className="primary"
                        disabled={disabled || warehouseRunning || !successIds.length || !warehouseApi?.move}
                        onClick={() => void moveWarehouse(successIds)}>
                        移入待打单（{successIds.length}）
                      </button>
                    </div>
                  </Group>
                  <Group name="申请失败" rows={failedRows} filter={query} selectable={false}
                    chosen={warehouseChosen} toggle={(ids, on) => toggle(ids, on, 'warehouse')}
                    rowState={warehouseRowState} show={show} />
                </Fragment>
              )
            }
            return (
              <Group key={g.name} name={g.name} reported={g.reported} rows={g.orders} filter={query}
                selectable={core.includes(g.name)}
                chosen={review ? reviewChosen : chosen}
                toggle={(ids, on) => toggle(ids, on, review ? 'review' : 'batch')}
                selectionDisabled={review && w.processingReview}
                show={show}
              >
                {review && <div className="review-panel-actions">
                  <button className="primary" disabled={disabled || !w.api.getOrderDetail || !reviewChosen.size}
                    onClick={async () => { if (await w.runReview([...reviewChosen])) chooseReview(new Set()) }}>
                    处理所选（{reviewChosen.size}）
                  </button>
                  <button className="secondary" disabled={disabled}
                    onClick={async () => { if (await w.runReview()) chooseReview(new Set()) }}>
                    处理整店待审核
                  </button>
                  {w.processingReview && <small role="status">正在处理待审核包裹…</small>}
                </div>}
                {pending && <div className="review-panel-actions">
                  {prepare === 'batch' ? (
                    <section className="order-approval">
                      <strong>确认批量处理 · {label(w.shop!)}</strong>
                      <p>
                        {groups
                          .filter((g) => g.name === '待处理' || (!w.api.review && g.name === '待审核'))
                          .map((g) => ({
                            group: g.name,
                            ids: g.orders.filter((r) => chosen.has(r.orderId)).map((r) => r.orderId),
                          }))
                          .filter((g) => g.ids.length)
                          .map(
                            (g) =>
                              `${g.group === '待审核' ? '准备审核' : '准备出图'}：${g.ids.join('、')}`,
                          )
                          .join('\n')}
                      </p>
                      <button
                        className="primary"
                        disabled={w.working || !w.historyReady || loading || !!error || waiting}
                        onClick={() => {
                          setPrepare(undefined)
                          startBatch()
                        }}
                      >
                        确认启动批量流程
                      </button>
                      <button onClick={() => setPrepare(undefined)}>返回选择</button>
                    </section>
                  ) : (
                    <button
                      className="primary"
                      disabled={disabled || !w.api.runOrderActions || !pendingIds.length}
                      onClick={() => setPrepare('batch')}
                    >
                      处理所选（{pendingIds.length}）
                    </button>
                  )}
                </div>}
              </Group>
            )
          })}
          {query && !groups.some((g) => g.orders.some((r) => String(r.orderId).includes(query))) && (
            <p>没有匹配的订单</p>
          )}
        </>
      )}
      {order && detail && (
        <>
          <div className="order-title">
            <strong>#{order}</strong>
            <IconButton
              label="复制订单号"
              onClick={() => void navigator.clipboard.writeText(order).catch(w.report)}
            >
              <Copy />
            </IconButton>
          </div>
          {prepare && prepare === action && (
            <section className="order-approval">
              <strong>
                {label(w.shop!)} · #{order}
              </strong>
              <p>
                {prepare === 'audit'
                  ? '核对订单并补填可修复的缺失字段，随后确认审核。'
                  : '读取订单并准备商品图，随后逐步确认样例、保存和申请。'}
              </p>
              <button
                className="primary"
                disabled={w.working || loading}
                onClick={() => {
                  setPrepare(undefined)
                  void w.startOrders([{ action: prepare, ids: [order] }], false).catch(w.report)
                }}
              >
                确认启动流程
              </button>
              <button onClick={() => setPrepare(undefined)}>取消</button>
            </section>
          )}
          {!prepare && action && w.api.runOrderAction && (
            <button
              className="primary"
              disabled={w.working || !w.historyReady || loading || !!error || waiting}
              onClick={() => setPrepare(action)}
            >
              {action === 'audit' ? '审核' : '出图与申请运单号'}
            </button>
          )}
          <Fields
            value={Object.fromEntries(Object.entries(detail).filter(([key]) => key !== 'packages'))}
          />
          {(detail.packages || []).map((p, i) => (
            <PackageDetails key={i} pkg={p} index={i} report={w.report} />
          ))}
          <details>
            <summary>完整原始数据</summary>
            <pre>{JSON.stringify(detail, null, 2)}</pre>
            <button
              onClick={() =>
                void navigator.clipboard.writeText(JSON.stringify(detail, null, 2)).catch(w.report)
              }
            >
              复制全部字段
            </button>
          </details>
        </>
      )}
    </div>
  )
}
