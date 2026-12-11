# 店铺 Canva 素材清单

SHOP01（`env_demo_01`）默认使用 DemoKitchen 的 [《DemoTemplate1.0》](https://www.canva.com/design/DADemoSource1/demo-edit-token/edit)。单单和批量出图都先读取 Etsy 图册，再在店铺设置指定的设计里核对样例、字体表和图案表。优先复用已核对的商品图册和选项。图片顺序变化或同一图册重新上架可以复用。新增、删除或替换图片需要重新核对。店铺设置中的 Canva 项目为空时，可在 Canva 项目列表中选择素材设计。

素材库在专用 Edge 的后台标签中读取和复制。制作使用以订单号命名的 20 × 20 cm Canva 设计，已有同名设计会复用。同一订单的所有商品共用一份设计，每件商品依次放入实物效果图和刻字稿两页。写入前会核对订单号和设计 ID。

## 清单位置

- Electron 使用 `<userData>/shop-cache/canva-project-<Etsy 店名小写>.json`。
- 本机 DemoKitchen 清单位于 `%APPDATA%\订单助手\shop-cache\canva-project-demokitchen.json`。
- 独立 Node 环境可设置 `ORDER_ASSISTANT_SHOPS_DIR` 指向同一个 `shop-cache` 目录。

## 核对商品与素材

1. 从专用 Edge 读取 Etsy 图册。SKU、件数、整组图片相同的 listing 归为一项。`galleryAssetSet(listing)` 使用 `listingOptions` 返回的 `assets` 生成图片集合签名。
2. 在设置指定的 Canva 设计里找到可编辑的实物刻字样例、字体表、图案表。用 `shopCanvaPageFeatures` 分别记录标志文字与图层名称、编号文字和字体族的签名，并记录必要的图片资源标识。`signature` 保留供旧版读取。样例页有多条单件样例时，用 `sample` 记录已核实的一组图层和原生图片资源 ID。
3. 对照每个 Etsy 字体和图案编号，在清单填写实际对应的 Canva 编号。字体字样被其他图层遮挡时，可在 `fontSelections` 中按 Canva 编号登记已核实的字体名与字体族。复制时还会检查该字体与当前原生文字图层是否对应。清单中的 `listingIds` 用于核对和维护。
4. 出图先尝试在该设计中复用已核对图册的样例和编号映射。店铺清单可帮助定位已登记的各页，页面移位时按记录的特征在同一设计内重新定位。
5. 图册或选项未登记，或者原有映射无法核实时，流程展示该设计的 Canva 缩略图和页码。选定实物、字体和图案的页码后打开原图，再将 Etsy 图册与两张 Canva 表逐项比对，确认实际的 Canva 编号。仍缺素材时提示要补充的内容。

## 当前核对结果

2026-12-10 逐页读取《DemoTemplate1.0》的 109 页及 Etsy 公开在售的 25 个图册。清单已登记 4 组图册，覆盖 5 个 listing，并已为这 4 组重采集稳定特征。冰淇淋勺字体表第 12 页的 `Font Option` 标题覆盖 Font 1 的字样。已核实该编号的原生字样是 Aniyah，复制时按该字体族与字样选取图层。

| SKU | 已登记 listing | 样例 / 字体 / 图案页 | 待补编号 |
| --- | --- | --- | --- |
| TKCOOK-CS 冰淇淋勺 | `4558458033`、`4571863048` | 7 / 12 / 15 | Font 8，Design 4、8、9、10 |
| TKCOOK-W 打蛋器 | `4560489572` | 11 / 35 / 57 | 12 个字体和 20 个图案编号均已对应 |
| TKCOOK-PC 披萨刀 | `4567206369`、`4569432914` | 9 / 35 / 81 | Design 2 |

其余图册的缺项如下。SKU 以本机订单 SKU 或店铺提供的 SKU 为准。

- 夏款冰淇淋勺 `4564180937` 的字体和图案候选页为 12、15。圣诞款 `4594365930` 的候选页为 12、16。两款仍需核实 SKU，圣诞图案表还需核对 15 号。
- 打蛋器乔迁款 `4562893295`、圣诞款 `4594370664` 分别与第 35/57 页、第 35/17 页的表格相符，仍需核实 SKU。婚礼款 `4560478915` 仍需核实 SKU 及婚礼图案表。
- 冰淇淋勺婚礼款 `4559266366` 和披萨刀婚礼款 `4567878411` 可辨认第 35 页字体表，仍需核实 SKU 及婚礼图案表。Logo 款 `4572534813`、`4572560432` 没有可按编号套用的图案表，需确认客户 Logo 的来源。
- 开瓶器 `4571171503`、`4571183484` 已识别第 35 页字体表。还需确认 SKU、单件刻字样例和配套图案表。
- 奶酪刀 `4559899564` 与标题写披萨刀的 `4576370334` 整组图册相同。已识别第 35 页字体表，第 48 页是图案表候选。还需确认 SKU、单件刻字样例和图案 2、5。奶酪刀婚礼款 `4561615372` 还需确认 SKU、单件样例和婚礼图案表。
- BBQ `4616287889`、`4616299320`、`4615489836`、`4615459793` 的套装样例、大图册设计编号与本设计中的已核实素材未配齐。
- 烘焙套装 `4596615770`、`4596614120` 包含不同件数或子 SKU，当前设计中的对应实物样例及完整编号尚未核实。

## 版本 2 清单格式

```json
{
  "version": 2,
  "shopName": "DemoKitchen",
  "source": {
    "name": "DemoTemplate1.0",
    "id": "DADemoSource1",
    "url": "https://www.canva.com/design/DADemoSource1/demo-edit-token/edit"
  },
  "products": [
    {
      "sku": "TKCOOK-CS",
      "pieces": 1,
      "listingIds": ["4558458033", "4571863048"],
      "galleryAssetSet": "实际 Etsy 图册签名",
      "pages": {
        "example": { "number": 7, "signature": "实际页面签名", "assets": ["图片资源标识"] },
        "font": {
          "number": 12,
          "signature": "兼容旧版的页面摘要",
          "features": { "text": "标志文字摘要", "numbers": "编号文字摘要", "fonts": "字体族摘要" }
        },
        "design": { "number": 15, "signature": "实际页面签名", "assets": ["图片资源标识"] }
      },
      "sample": { "indices": [0, 1, 2], "photoAsset": "MAHMVb0YQAo", "iconAsset": "MAG1el_r4V0" },
      "fontSelections": { "1": { "name": "Aniyah", "family": "YAEl5JTmEjA_0" } },
      "options": { "font": { "1": 1 }, "design": { "1": 1 } }
    }
  ]
}
```
