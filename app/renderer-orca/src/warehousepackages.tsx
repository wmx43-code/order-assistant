export type WarehouseMoveArgs = {
  sessionId: string
  envId: string
  orderIds: string[]
  dryRun?: boolean
}
export type WarehouseMoveRow = {
  orderId: string
  packageId?: string
  packageNumber?: string
  reason?: string
  error?: string
  after?: string
  confirmed?: boolean
}
export type WarehouseMoveResult = {
  kind: 'warehouse-move'
  envId: string
  dryRun: boolean
  requestedOrders: number
  moved: WarehouseMoveRow[]
  planned: WarehouseMoveRow[]
  skipped: WarehouseMoveRow[]
  failed: WarehouseMoveRow[]
  readBack: WarehouseMoveRow[]
  movedOrders: number
  confirmed: boolean
  intercepted?: boolean
  message: string
}
export type WarehouseMoveApi = {
  move(args: WarehouseMoveArgs): Promise<WarehouseMoveResult>
}

function packageLabel(row: WarehouseMoveRow) {
  return row.packageNumber || row.packageId || ''
}

export function WarehouseMoveFeedback({ result, error, running }: {
  result?: WarehouseMoveResult; error: string; running: boolean
}) {
  if (!result && !error && !running) return null
  const details = result
    ? [
        ...result.planned.map((row) => ({
          key: `planned-${row.orderId}-${row.packageId}`,
          text: `#${row.orderId}${packageLabel(row) ? ` · ${packageLabel(row)}` : ''} ${result.intercepted ? '演练：已拦截，未提交' : '计划移入待打单（未提交）'}`,
        })),
        ...result.moved.map((row) => ({
          key: `moved-${row.orderId}-${row.packageId}`,
          text: `#${row.orderId}${packageLabel(row) ? ` · ${packageLabel(row)}` : ''} 已移入待打单`,
        })),
        ...result.skipped.map((row) => ({
          key: `skipped-${row.orderId}-${row.packageId}`,
          text: `#${row.orderId}${packageLabel(row) ? ` · ${packageLabel(row)}` : ''} 跳过：${row.reason || '不符合条件'}`,
        })),
        ...result.failed.map((row) => ({
          key: `failed-${row.orderId}-${row.packageId || 'order'}`,
          text: `#${row.orderId}${packageLabel(row) ? ` · ${packageLabel(row)}` : ''} 失败：${row.error || '未知错误'}`,
        })),
        ...result.readBack
          .filter((row) => !row.confirmed)
          .map((row) => ({
            key: `readback-${row.orderId}-${row.packageId}`,
            text: `#${row.orderId} · ${packageLabel(row)} 回读未确认：${row.after || row.error || '状态未更新'}`,
          })),
      ]
    : []
  return (
    <div className="review-panel-actions">
      {running && <small role="status">正在移入待打单…</small>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {result && (
        <section className="order-approval" aria-live="polite">
          <strong>移入待打单结果</strong>
          <p>{result.message}</p>
          {!!details.length && (
            <details>
              <summary>逐单结果（{details.length}）</summary>
              <ul>
                {details.map((row) => (
                  <li key={row.key}>{row.text}</li>
                ))}
              </ul>
            </details>
          )}
        </section>
      )}
    </div>
  )
}
