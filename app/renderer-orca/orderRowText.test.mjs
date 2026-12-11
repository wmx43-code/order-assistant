import assert from 'node:assert/strict'
import test from 'node:test'
import { rowErrorText } from './src/orderRowText.ts'

const error = '燕文(新系统)返回报错：PLM：国家邮编组验证未通过'

test('仓库失败行：报错已写入不可移原因时，行尾不再重复', () => {
  assert.equal(rowErrorText(error, `运单号申请失败：${error}`), '')
})

test('多包裹报错按段去重，只去掉已经展示过的段落', () => {
  assert.equal(rowErrorText('错误A / 错误B', '运单号申请失败：错误A'), '错误B')
})

test('其它组没有仓库备注时保持原样', () => {
  assert.equal(rowErrorText(error), error)
  assert.equal(rowErrorText(error, ''), error)
})

test('仓库备注与报错无关时不吞掉报错', () => {
  assert.equal(rowErrorText(error, '运单号申请中'), error)
  assert.equal(rowErrorText(error, '非自营仓库（运单号申请-海外仓库）'), error)
})

test('没有报错时返回空字符串', () => {
  assert.equal(rowErrorText(undefined, '运单号申请失败'), '')
  assert.equal(rowErrorText(null), '')
  assert.equal(rowErrorText(''), '')
})
