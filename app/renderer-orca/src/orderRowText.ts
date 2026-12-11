// 订单行副标题：仓库行的不可移原因（warehouseBlocker）已包含失败详情时，
// 行尾不再重复拼同一段 errorMsg；其它组没有 note，行为保持不变。
// 多包裹时 errorMsg 是「 / 」拼接的，按段去重，只去掉已经展示过的部分。
export function rowErrorText(error: unknown, note?: string): string {
  if (error === undefined || error === null || error === '') return ''
  const text = String(error)
  if (!note) return text
  return text
    .split(' / ')
    .filter((part) => part && !note.includes(part))
    .join(' / ')
}
