---
name: shipper-preflight
role: shipper
description: 只读核对本店订单的 Etsy 原始数据和实时店小秘字段，列出一致、差异和未核对项。
tools: pre_ship_check
---

# 发货前核对

1. 使用用户明确要求核对的本店订单，用 `pre_ship_check` 读取结果。用户明确要恢复等待中的发货准备时，加载物流 skill 继续当前订单。
2. 读取本地 Etsy 快照和实时店小秘包裹，按原发货核对规则对比数据。等价格式合并计算，无法读取的字段列为未核对。解释定制字段时，引用 `shipper-artwork` 的「刻字语义与出图前自审」和本店配置。保留两端原始字段的核对结果。用户要纠正读法时，回到 `shipper-artwork` 处理。
3. 报告一致、不一致和未核对项，说明需补读的数据。申请运单号或改变物流继续走各自 skill 的确认点。
