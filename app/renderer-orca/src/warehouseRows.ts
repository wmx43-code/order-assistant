import type { OrderRow } from './api'

export type WarehouseRowState = { disabled: boolean; note?: string }

// 列表行在 order-states 里已带上申请状态和可移判定；这里转成勾选框禁用与副标题原因。
// 旧缓存没有这些字段时不拦截勾选，提交时后端仍会逐单实时复核。
export function warehouseRowState(row: OrderRow): WarehouseRowState {
  const note =
    row.warehouseBlocker ||
    (row.applyTrackNumStatusLabel ? `运单号${row.applyTrackNumStatusLabel}` : '')
  return { disabled: row.warehouseMovable === false, note: note || undefined }
}

// 仓库组拆成「申请成功」「申请失败」两个框：能移入待打单的进成功框，
// 申请中、申请失败、海外仓、作废等不可移的行进失败框，原因由 warehouseBlocker 写在行上。
// 与勾选框禁用共用同一判定，保证成功框里的行都能勾选移入。
export function warehouseBox(row: OrderRow): 'success' | 'fail' {
  return warehouseRowState(row).disabled ? 'fail' : 'success'
}
