import assert from 'node:assert/strict'
import test from 'node:test'
import { warehouseBox, warehouseRowState } from './src/warehouseRows.ts'

const success = { warehouseMovable: true, warehouseBlocker: '', applyTrackNumStatusLabel: '申请成功' }
const failed = {
  warehouseMovable: false,
  warehouseBlocker: '运单号申请失败：运单号已被占用',
  applyTrackNumStatusLabel: '申请失败',
}

test('可移的行进「申请成功」框，不拦截勾选并带中文状态', () => {
  assert.equal(warehouseBox(success), 'success')
  assert.equal(warehouseRowState(success).disabled, false)
  assert.equal(warehouseRowState(success).note, '运单号申请成功')
})

test('不可移的行进「申请失败」框，原因优先用 warehouseBlocker', () => {
  assert.equal(warehouseBox(failed), 'fail')
  assert.equal(warehouseRowState(failed).disabled, true)
  assert.equal(warehouseRowState(failed).note, '运单号申请失败：运单号已被占用')
})

test('申请中、海外仓、作废等不可移的行都归入「申请失败」框', () => {
  assert.equal(warehouseBox({ warehouseMovable: false, warehouseBlocker: '运单号申请中' }), 'fail')
  assert.equal(warehouseBox({ warehouseMovable: false, warehouseBlocker: '非自营仓库（运单号申请-海外仓库）' }), 'fail')
  assert.equal(warehouseBox({ warehouseMovable: false, warehouseBlocker: '包裹已作废或移除' }), 'fail')
})

test('同单任一包裹可移时整行进「申请成功」框', () => {
  const mixed = { warehouseMovable: true, warehouseBlocker: '', applyTrackNumStatusLabel: '申请成功 / 申请中' }
  assert.equal(warehouseBox(mixed), 'success')
  assert.equal(warehouseRowState(mixed).note, '运单号申请成功 / 申请中')
})

test('旧缓存没有申请字段时按原行为进成功框且不拦截，提交时后端再复核', () => {
  assert.equal(warehouseBox({}), 'success')
  assert.deepEqual(warehouseRowState({}), { disabled: false, note: undefined })
})
