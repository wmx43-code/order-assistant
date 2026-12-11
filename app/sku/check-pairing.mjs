// 配对检查：按规则 A（E vs D）和规则 B（多颜色不配同色套装）核对已有配对。
// 只有 SKU、组数、颜色都与规则一致才算 ok；不一致判 wrong 并附正确的 expected.picks；拿不准判 uncertain。
import { warehouseSkuCodes } from './product-sheet.mjs';
import { compactKey, positiveInteger } from './text.mjs';
import {
  SEARCH_TYPE,
  analyzeOrderColors,
  learnColorCodes,
  matchSku,
  pieceEvidence,
  platformStem,
  resolveRequestedPieces,
  variantRequirements,
  variantVerdict,
} from './sku-match.mjs';

function normalizePairing(currentPairing) {
  let raw;
  if (Array.isArray(currentPairing)) {
    raw = currentPairing;
  } else if (typeof currentPairing === 'string') {
    // 裸字符串按一个 SKU、1 组算。
    raw = currentPairing.trim() ? [currentPairing] : [];
  } else if (currentPairing && typeof currentPairing === 'object') {
    if (currentPairing.picks != null || currentPairing.rows != null || currentPairing.skus != null) {
      raw = currentPairing.picks ?? currentPairing.rows ?? currentPairing.skus;
    } else if (currentPairing.sku != null || currentPairing.code != null) {
      // 裸对象 { sku, quantity? } 也当作一组配对。
      raw = [currentPairing];
    } else {
      raw = [];
    }
  } else {
    raw = [];
  }

  const items = [];
  for (const entry of Array.isArray(raw) ? raw : []) {
    if (!entry) continue;
    if (typeof entry === 'string') {
      const sku = entry.trim();
      if (sku) items.push({ sku, quantity: 1, invalid: false, name: '', pieces: null });
      continue;
    }
    const sku = String(entry.sku ?? entry.code ?? '').trim();
    if (!sku) continue;
    const rawQuantity = entry.quantity ?? entry.qty ?? entry.count;
    const quantity = rawQuantity == null ? 1 : positiveInteger(rawQuantity);
    items.push({
      sku,
      quantity: quantity ?? 1,
      invalid: rawQuantity != null && !quantity,
      name: String(entry.name ?? '').trim(),
      pieces: positiveInteger(entry.pieces),
    });
  }

  const merged = new Map();
  for (const item of items) {
    const key = compactKey(item.sku);
    const previous = merged.get(key);
    if (!previous) {
      merged.set(key, { ...item });
      continue;
    }
    merged.set(key, {
      ...previous,
      quantity: previous.quantity + item.quantity,
      invalid: previous.invalid || item.invalid,
      name: previous.name || item.name,
      pieces: previous.pieces ?? item.pieces,
    });
  }
  return [...merged.values()];
}

async function lookupSku(search, sku) {
  if (typeof search !== 'function') return null;
  try {
    const result = await search(sku, SEARCH_TYPE.sku);
    const list = Array.isArray(result) ? result : result?.items ?? result?.candidates ?? result?.list ?? [];
    if (!Array.isArray(list)) return null;
    const key = compactKey(sku);
    return list.find(item => compactKey(item?.sku ?? item?.code) === key)
      || (list.length === 1 ? list[0] : null);
  } catch {
    return null;
  }
}

function sheetHasSku(sheet, sku) {
  const key = compactKey(sku);
  if (key.length < 3 || !Array.isArray(sheet?.rows)) return false;
  return sheet.rows.some(row => {
    const codes = row.warehouseCodes ?? warehouseSkuCodes(row.warehouseSku);
    return codes.some(code => {
      const codeKey = compactKey(code);
      if (!codeKey || codeKey.length < 4) return false;
      return codeKey === key || key.includes(codeKey) || codeKey.includes(key);
    });
  });
}

export async function checkPairing(line = {}, currentPairing = null, options = {}) {
  const expected = await matchSku(line, options);
  const items = normalizePairing(currentPairing);
  const requestInfo = resolveRequestedPieces(line);
  const requested = requestInfo.requested;
  if (!items.length) {
    return {
      verdict: 'none',
      expected,
      reason: '尚未配对，需要按规则新配对',
      currentPieces: 0,
      requestedPieces: requested,
    };
  }

  if (requestInfo.conflict) {
    return {
      verdict: 'uncertain',
      expected,
      reason: `件数证据冲突：${requestInfo.conflict}`,
      currentPieces: null,
      requestedPieces: requested,
    };
  }

  const baseRequirements = variantRequirements(line?.attributes);
  const colorAnalysis = analyzeOrderColors(line, requested);
  const hasColorReq = baseRequirements.some(req => req.type === 'color');
  const requirements = !hasColorReq && !colorAnalysis.multiColor && colorAnalysis.colors.length === 1
    ? [...baseRequirements, { type: 'color', values: [{ raw: colorAnalysis.colors[0], canonical: colorAnalysis.colors[0] }], multi: false }]
    : baseRequirements;

  // 当前 SKU 可能只有颜色代码（-W），优先用 matchSku 学到的同系列含义，再用候选里的单件名称补。
  const colorLexicon = learnColorCodes(expected.candidates || []);
  for (const [key, color] of Object.entries(expected.colorCodes || {})) {
    if (!colorLexicon.has(key)) colorLexicon.set(key, color);
  }

  // 规则 B：多颜色订单的已配对检查。
  if (colorAnalysis.multiColor) {
    if (expected.status === 'certain' && expected.picks.length > 1) {
      const samePicks = !items.some(i => i.invalid)
        && items.length === expected.picks.length
        && expected.picks.every(pick => {
          const matched = items.find(i => compactKey(i.sku) === compactKey(pick.sku));
          return matched && matched.quantity === pick.quantity;
        });
      if (samePicks) {
        return {
          verdict: 'ok',
          expected,
          reason: `已按多颜色规则配对各颜色单件 SKU（${requested} 件）`,
          currentPieces: requested,
          requestedPieces: requested,
        };
      }
      const planText = expected.picks.map(p => `${p.sku} × ${p.quantity}`).join('、');
      return {
        verdict: 'wrong',
        expected,
        reason: `订单要求多种颜色，不能配同色套装或与各颜色数量不符，应配：${planText}`,
        currentPieces: null,
        requestedPieces: requested,
      };
    }
    if (items.length === 1) {
      const item = items[0];
      let text = [item.sku, item.name].filter(Boolean).join(' ');
      if (!item.name) {
        const hit = await lookupSku(options.search, item.sku);
        if (hit?.name || hit?.productName) text = `${text} ${String(hit.name ?? hit.productName).trim()}`;
      }
      const singleColorCheck = variantVerdict(
        [{ type: 'color', values: [{ raw: 'multicolor', canonical: 'multicolor' }], multi: false }],
        text,
        { sku: item.sku, colorLexicon },
      );
      if (singleColorCheck.ok === false) {
        const colorList = colorAnalysis.colors.length ? `（${colorAnalysis.colors.join('/')}）` : '';
        return {
          verdict: 'wrong',
          expected,
          reason: `订单要求多种颜色${colorList}，不能配单色商品或同色套装 ${item.sku}`,
          currentPieces: null,
          requestedPieces: requested,
        };
      }
    }
    return {
      verdict: 'uncertain',
      expected,
      reason: colorAnalysis.reason || '订单要求多种颜色，无法确认当前配对是否正确',
      currentPieces: null,
      requestedPieces: requested,
    };
  }

  const stemKey = compactKey(platformStem(line?.platformSku));
  const expectedSkus = new Set([
    ...(expected.candidates || []).map(candidate => compactKey(candidate.sku)),
    ...(expected.picks || []).map(pick => compactKey(pick.sku)),
  ].filter(Boolean));

  if (items.length > 1) {
    return {
      verdict: 'wrong',
      expected,
      reason: `一个商品行只能配一个库存商品，当前配了 ${items.length} 个（${items.map(item => item.sku).join('、')}）`,
      currentPieces: null,
      requestedPieces: requested,
    };
  }

  if (requestInfo.mode === 'mismatch') {
    return {
      verdict: 'uncertain',
      expected,
      reason: requestInfo.mismatchReason || `Etsy 购买数量为 ${requestInfo.quantity}，店小秘当前数量为 ${requestInfo.dxmQuantity}，无法确认当前配对是否正确`,
      currentPieces: null,
      requestedPieces: requested,
    };
  }

  const item = items[0];
  const wrong = [];
  const uncertain = [];

  if (item.invalid) {
    uncertain.push(`${item.sku} 的配对数量不是正整数`);
  }

  let text = [item.sku, item.name].filter(Boolean).join(' ');
  let pieces = item.pieces;
  if (!item.name || !pieces) {
    const hit = await lookupSku(options.search, item.sku);
    if (hit) {
      const name = String(hit.name ?? hit.productName ?? '').trim();
      if (name) text = `${text} ${name}`;
      const explicit = positiveInteger(hit.pieces) ?? positiveInteger(hit.pcs);
      pieces = pieces ?? explicit;
    }
  }

  const evidence = pieceEvidence(text);
  const piecesAmbiguous = !pieces && evidence.ambiguous;
  if (!pieces) pieces = evidence.pieces;

  const targetPieces = requestInfo.targetPieces;
  const targetQuantity = requestInfo.targetQuantity;
  let totalPieces = null;
  if (!Number.isInteger(pieces) || pieces < 1) {
    uncertain.push(`${item.sku} 无法确定一组件数`);
  } else if (piecesAmbiguous) {
    uncertain.push(`${item.sku} 的名称里有多个件数（${(evidence.counts || []).join('/')}），无法确定一组件数`);
  } else if (!item.invalid) {
    totalPieces = pieces * item.quantity;
    if (pieces !== targetPieces || item.quantity !== targetQuantity) {
      if (
        requestInfo.mode === 'single'
        && requestInfo.quantity === 1
        && requestInfo.dxmQuantity === 1
        && requestInfo.source === 'quantity'
        && pieces > 1
        && item.quantity === 1
      ) {
        // 单件数量为 1 且订单本身没有写明一组几件：当前 SKU 可能是 N 件装（如餐巾 20 张），先挂起让用户确认。
        uncertain.push(`${item.sku} 一组件数是 ${pieces}，订单行数量是 ${item.quantity}，但订单没有写明一组几件，无法确认是否吻合`);
      } else if (pieces === targetPieces && item.quantity !== targetQuantity) {
        wrong.push(`配对组数和件数不对：当前 ${item.quantity} 组（共 ${totalPieces} 件），规则要求 ${targetQuantity} 组（共 ${requested} 件）`);
      } else if (totalPieces !== requested) {
        wrong.push(`配对的件数不对：当前 ${totalPieces} 件（${pieces} 件/组 × ${item.quantity} 组），订单需要 ${requested} 件（规则要求 ${targetPieces} 件/组 × ${targetQuantity} 组）`);
      } else {
        wrong.push(`配对规格或组数与规则不符：当前 ${pieces} 件/组 × ${item.quantity} 组，规则要求 ${targetPieces} 件/组 × ${targetQuantity} 组`);
      }
    }
  }

  const variant = variantVerdict(requirements, text, { sku: item.sku, colorLexicon });
  if (variant.ok === false) wrong.push(`${item.sku}：${variant.reason}`);
  else if (variant.ok === 'unknown') uncertain.push(`${item.sku}：${variant.reason}`);

  const key = compactKey(text);
  const stemMatch = Boolean(stemKey && key.includes(stemKey));
  const inExpected = expectedSkus.has(compactKey(item.sku));
  const inSheet = sheetHasSku(options.sheet, item.sku);
  if (!stemMatch && !inExpected && !inSheet) {
    // 没有产品表时这一行本来要靠查表确认，不能当成“表里没有”，按 uncertain 挂起。
    uncertain.push(options.sheet?.missing === true
      ? `${item.sku}：未导入产品表，无法确认和订单商品是同一个（不在匹配候选里，也不符合平台 SKU 主干）`
      : `${item.sku}：无法确认和订单商品是同一个（不在匹配候选里，也不符合平台 SKU 主干）`);
  }

  const detail = {
    currentPieces: totalPieces,
    requestedPieces: requested,
  };

  if (wrong.length) {
    return { verdict: 'wrong', expected, reason: wrong.join('；'), ...detail };
  }
  if (uncertain.length) {
    return { verdict: 'uncertain', expected, reason: uncertain.join('；'), ...detail };
  }
  return {
    verdict: 'ok',
    expected,
    reason: `已配对且符合规则（${pieces} 件/组 × ${item.quantity} 组 = ${totalPieces} 件）`,
    ...detail,
  };
}
