# 按国家设置物流方式

待处理订单在申请运单号之前，按收件国家自动选择店小秘物流方式，并回读确认。没配上的国家不会继续申请。

## 设置

`userData/logistics-settings.json`，没保存过不创建文件。形状：

```json
{
  "defaultMethod": "燕文（新系统）-燕文专线追踪-普货",
  "defaultAuthId": "",
  "rules": [{ "country": "US", "method": "云途全球专线", "authId": "501" }]
}
```

- `defaultMethod`：没单独写国家规则时使用。初始值是「燕文（新系统）-燕文专线追踪-普货」。
- `country`：两位国家代码，保存时转成大写。界面同时显示中文名。同一国家只能有一条。
- `method`：与店小秘物流方式的 `providerName` 或 `displayName` 完全一致，前后空格会被去掉。
- `authId`：可选。从店小秘读到渠道后和名称一起保存。申请时优先用它；列表里已经没有这个渠道，再按名称匹配。
- 设置页可以填一个待处理订单号，只读拉取可选物流并按名称搜索。店小秘读不到时仍可手动填写。
- 最多 80 条。多出来的字段不保存。
- 文件损坏、国家或名称不合法时，启动回退为空规则并在控制台警告。通过界面保存时非法值会拒绝，不覆盖原文件。
- 恢复默认会删除文件。

界面在「设置 → 物流方式」。主进程通道：`agent:logisticsSettingsGet`、`agent:logisticsSettingsSet`、`agent:logisticsSettingsReset`。

## 申请运单号前

保存 JPG、完成申请前订单核对后，系统为待处理（`approved`）包裹准备物流。

1. 用 `dxmPackageAddr.country`（或地址里的 `countryCode`）识别收件国家。
2. `POST /api/package/getApAuthList.json` 查询该包裹可选物流，按配置的渠道标识或名称匹配唯一渠道。
3. `POST /api/package/detail.json` 核对详情对应当前待处理包裹。渠道标识和物流名称都对应目标渠道时直接使用回读结果。
4. 当前物流需要变更时，调用 `POST /api/order/batchUpdateProvider.json`，字段为 `packageIds`、`authId`、`orderState=approved`、`saveType=0`、`isAll=0`。`saveType=0` 仅保存物流方式。
5. 重新读取包裹详情。只有渠道标识和名称都一致时，才显示店小秘回读的实际名称并询问是否申请运单号。保存失败或回读不一致时，显示订单号和原因，停止该单，批量中的其他订单继续核对。

用户确认后再核对一次。订单核对结果或物流有变化时重新请求确认。核对结果与用户确认时一致后，调用 `moveProcessed` 提交运单号申请。

包裹标识和物流方式标识优先用 `idStr`。数字超出安全整数范围时停止，避免写错包裹。

## 演练

`ORDER_ACTION_REHEARSAL=1` 时会读物流列表和当前物流，但不会调用 `batchUpdateProvider`，也不会调用 `moveProcessed`。物流只按计划标成「演练：未写入」。申请前的最终确认仍然出现。用户确认后返回 `summary.intercepted = true`，文案是「演练：已拦截，未提交」。批量申请看到演练标记会把订单留在待确认，不算已申请。

`ORDER_ACTION_INTERCEPT_SHIPMENT=1` 同样不写物流方式。即便演练标记失效，写入物流的请求仍会直接拒绝。
