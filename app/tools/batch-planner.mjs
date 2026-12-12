// 发货员批量调度规划：先判断哪些订单属于同一店铺的同一 Etsy 商品链接（listingId）
// 或同一店铺且商品/图册图片相同，再按同店铺链接与同图分队，单批最多并发 5 单；
// 同队订单交给同一个子助理 CLI 顺序复用图册与模板，不同队伍并行分配给可用 CLI 池。

export const MAX_PARALLEL_ORDERS = 5;

function cleanListingId(value) {
  const s = String(value ?? '').trim();
  return /^\d{5,30}$/.test(s) ? s : '';
}

export function normalizeListingImageKey(value) {
  const raw = String(value ?? '').trim();
  if (!raw || raw.startsWith('data:')) return '';
  let url;
  try { url = new URL(raw); }
  catch { return ''; }
  if (!/^https?:$/i.test(url.protocol)) return '';
  const host = url.hostname.toLowerCase();
  if (host === 'i.etsystatic.com' || host.endsWith('.etsystatic.com')) {
    const shopSeg = url.pathname.match(/^\/(\d+)\//)?.[1] || '';
    const byDir = url.pathname.match(/\/il\/[0-9a-f]+\/(\d+)\//i)?.[1];
    const byFile = url.pathname.match(/\/il_[^/.]+\.(\d+)_[^/.]+\./i)?.[1];
    const imageId = byDir || byFile;
    if (imageId) return `etsy:${shopSeg}:${imageId}`;
  }
  const pathname = url.pathname.replace(/\/+$/, '');
  return pathname ? `url:${host}${pathname.toLowerCase()}` : '';
}

export function extractOrderShopKey(order) {
  const raw = String(order?.listingShopKey || order?.shopName || order?.displayShopName || order?.envId || '').trim().toLowerCase();
  return raw || 'default';
}

export function extractOrderShopLabel(order) {
  return String(order?.listingShopLabel || order?.displayShopName || order?.shopName || '').trim();
}

export function extractOrderListingIds(order) {
  const found = [];
  const add = id => {
    const clean = cleanListingId(id);
    if (clean && !found.includes(clean)) found.push(clean);
  };
  for (const id of order?.listingIds || []) add(id);
  for (const item of order?.items || []) add(item?.listingId);
  return found;
}

export function extractOrderGallerySets(order) {
  const found = [];
  const add = value => {
    const clean = String(value ?? '').trim();
    if (clean && !found.includes(clean)) found.push(clean);
  };
  for (const hash of order?.listingGallerySets || []) add(hash);
  for (const item of order?.items || []) {
    add(item?.galleryAssets);
  }
  return found;
}

export function extractOrderImageKeys(order) {
  const found = [];
  const add = value => {
    const clean = String(value ?? '').trim();
    if (!clean) return;
    const normalized = /^(?:etsy|url):/.test(clean) ? clean : normalizeListingImageKey(clean);
    if (normalized && !found.includes(normalized)) found.push(normalized);
  };
  for (const key of order?.listingImageKeys || []) add(key);
  for (const item of order?.items || []) {
    add(item?.image);
    add(item?.productImg);
  }
  return found;
}

export function orderListingGroupInfo(order) {
  const shopKey = extractOrderShopKey(order);
  const shopLabel = extractOrderShopLabel(order);
  const listingIds = extractOrderListingIds(order);
  const gallerySets = extractOrderGallerySets(order);
  const imageKeys = extractOrderImageKeys(order);
  if (listingIds.length === 1) {
    return {
      key: `shop:${shopKey}|listing:${listingIds[0]}`,
      shopKey,
      shopLabel,
      listingIds,
      gallerySets,
      imageKeys,
      label: `Listing ${listingIds[0]}`,
    };
  }
  if (listingIds.length > 1) {
    const sorted = [...listingIds].sort();
    return {
      key: `shop:${shopKey}|listings:${sorted.join('+')}`,
      shopKey,
      shopLabel,
      listingIds: sorted,
      gallerySets,
      imageKeys,
      label: `Listing ${sorted[0]} 等 ${sorted.length} 款`,
    };
  }
  return {
    key: `order:${order?.orderId || 'unknown'}`,
    shopKey,
    shopLabel,
    listingIds: [],
    gallerySets,
    imageKeys,
    label: '独立商品',
  };
}

// 从已检测到的本机 CLI 中构建并行工作池：首选当前会话选中的 CLI/模型，其余已登录可用 CLI 轮转参与并行。
// 若设置了 allowedClis（非空数组），仅允许列表内的 CLI 参与并行调度。
export function buildCliWorkerPool(clis, sessionModelId = '', { requireImage = false, allowedClis = null } = {}) {
  const rawList = Array.isArray(clis) ? clis : [];
  const allowSet = Array.isArray(allowedClis) && allowedClis.length
    ? new Set(allowedClis.map(id => String(id || '').trim()).filter(Boolean))
    : null;
  const filtered = allowSet ? rawList.filter(c => c && allowSet.has(c.id)) : rawList;
  const list = filtered.some(c => c?.available) ? filtered : rawList;
  const pool = [];
  const seenCli = new Set();

  function pickModelForCli(cli, preferredModelId) {
    const models = Array.isArray(cli?.models) ? cli.models : [];
    const usable = models.filter(m => !requireImage || m?.promptCapabilities?.image !== false);
    if (!usable.length) return null;
    if (preferredModelId) {
      const exact = usable.find(m => m.id === preferredModelId);
      if (exact) return exact;
    }
    return usable.find(m => m.recommended) || usable[0];
  }

  // 1. 优先放入当前会话绑定的 CLI
  const sep = String(sessionModelId || '').indexOf(':');
  if (sep > 0) {
    const preferredCliId = sessionModelId.slice(0, sep);
    const preferredModel = sessionModelId.slice(sep + 1);
    const cli = list.find(c => c?.id === preferredCliId && c?.available);
    const model = cli && pickModelForCli(cli, preferredModel);
    if (cli && model) {
      seenCli.add(cli.id);
      pool.push({
        cli,
        cliId: cli.id,
        cliName: cli.name || cli.id,
        model: model.id,
        modelLabel: model.label || model.id,
        imageCapable: model.promptCapabilities?.image !== false,
      });
    }
  }

  // 2. 加入其余已就绪的不同 CLI（类似 Orca 多 CLI 并行）
  for (const cli of list) {
    if (!cli?.available || seenCli.has(cli.id)) continue;
    const model = pickModelForCli(cli, '');
    if (!model) continue;
    seenCli.add(cli.id);
    pool.push({
      cli,
      cliId: cli.id,
      cliName: cli.name || cli.id,
      model: model.id,
      modelLabel: model.label || model.id,
      imageCapable: model.promptCapabilities?.image !== false,
    });
  }

  return pool;
}

/**
 * 将待处理订单按「同店铺同 Etsy Listing」及「同店铺同图（图册或商品主图一致）」分队，
 * 并切分为每批最多 maxOrders（默认 5）单的并发波次。
 * - 同店铺同 listing 或同图的订单分配给同一个子助理队伍（超过 maxOrders 时按 maxOrders 拆片）
 * - 不同店铺的订单绝不混队
 * - 同一波次内的不同子助理队伍轮转分配到 cliPool 中的不同 CLI 并行执行
 */
export function planListingWaves(orders, { maxOrders = MAX_PARALLEL_ORDERS, cliPool = [] } = {}) {
  const cap = Number.isInteger(maxOrders) && maxOrders > 0 ? maxOrders : MAX_PARALLEL_ORDERS;
  const list = Array.isArray(orders) ? orders : [];
  if (!list.length) return { totalOrders: 0, maxOrders: cap, waves: [] };

  // 1. 先按「同店铺 + 同 listingId / 同图册集合 / 同商品图」通过并查集归队（保持首次出现顺序）
  const infos = list.map(order => orderListingGroupInfo(order));
  const parent = list.map((_, i) => i);
  const find = i => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const unite = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    // 保持较早出现的索引作根，保证分队顺序稳定
    if (ra < rb) parent[rb] = ra;
    else parent[ra] = rb;
  };

  const listingOwner = new Map();
  const imageOwner = new Map();
  const mergedByImageRoots = new Set();

  for (let i = 0; i < infos.length; i++) {
    const info = infos[i];
    for (const id of info.listingIds) {
      const token = `shop:${info.shopKey}|listing:${id}`;
      if (listingOwner.has(token)) unite(listingOwner.get(token), i);
      else listingOwner.set(token, i);
    }
  }
  for (let i = 0; i < infos.length; i++) {
    const info = infos[i];
    const imageTokens = [
      ...info.gallerySets.map(hash => `shop:${info.shopKey}|gallery:${hash}`),
      ...info.imageKeys.map(key => `shop:${info.shopKey}|image:${key}`),
    ];
    for (const token of imageTokens) {
      if (imageOwner.has(token)) {
        const other = imageOwner.get(token);
        if (find(other) !== find(i)) {
          unite(other, i);
          mergedByImageRoots.add(find(i));
        }
      } else {
        imageOwner.set(token, i);
      }
    }
  }
  // 统一把 mergedByImageRoots 规范到最终根节点
  const finalImageMerged = new Set([...mergedByImageRoots].map(find));

  const groupMap = new Map();
  const rawGroups = [];
  for (let i = 0; i < list.length; i++) {
    const root = find(i);
    let bucket = groupMap.get(root);
    if (!bucket) {
      bucket = { root, orders: [], infos: [] };
      groupMap.set(root, bucket);
      rawGroups.push(bucket);
    }
    bucket.orders.push(list[i]);
    bucket.infos.push(infos[i]);
  }

  const normalizedGroups = rawGroups.map(bucket => {
    const shopKey = bucket.infos[0]?.shopKey || 'default';
    const shopLabel = bucket.infos.map(info => info.shopLabel).find(Boolean) || '';
    const listingIds = [];
    for (const info of bucket.infos) {
      for (const id of info.listingIds) {
        if (!listingIds.includes(id)) listingIds.push(id);
      }
    }
    const mergedByImages = finalImageMerged.has(bucket.root);
    const sameSingleListing = listingIds.length === 1;
    const matchReason = bucket.orders.length > 1
      ? (mergedByImages ? 'same-shop-images' : 'same-listing')
      : 'single';
    let label;
    if (sameSingleListing) {
      label = `Listing ${listingIds[0]}`;
    } else if (mergedByImages && listingIds.length > 1) {
      const preview = listingIds.slice(0, 2).join(' / ');
      label = `同图链接（${preview}${listingIds.length > 2 ? ` 等 ${listingIds.length} 款` : ''}）`;
    } else if (mergedByImages) {
      label = '同图商品';
    } else if (listingIds.length > 1) {
      label = `Listing ${listingIds[0]} 等 ${listingIds.length} 款`;
    } else {
      label = '独立商品';
    }
    const key = sameSingleListing
      ? `shop:${shopKey}|listing:${listingIds[0]}`
      : listingIds.length
        ? `shop:${shopKey}|team:${[...listingIds].sort().join('+')}`
        : `shop:${shopKey}|team:order:${bucket.orders[0]?.orderId || bucket.root}`;
    return {
      key,
      shopKey,
      shopLabel,
      listingIds,
      matchReason,
      sharedByImages: mergedByImages,
      label,
      orders: bucket.orders,
    };
  });

  // 2. 单个同款组若超过 cap（如同一链接/同图 7 单），拆分为 <= cap 的分片
  const units = [];
  for (const group of normalizedGroups) {
    if (group.orders.length <= cap) {
      units.push(group);
    } else {
      for (let i = 0; i < group.orders.length; i += cap) {
        units.push({
          ...group,
          orders: group.orders.slice(i, i + cap),
        });
      }
    }
  }

  // 3. 贪心装入波次（每波总订单数 <= cap，尽量保持同队整组同波并行）
  const waves = [];
  const remaining = [...units];
  let globalWorkerIndex = 0;

  while (remaining.length) {
    const waveGroups = [];
    let waveCount = 0;
    for (let i = 0; i < remaining.length; ) {
      const unit = remaining[i];
      if (waveCount + unit.orders.length <= cap) {
        waveGroups.push(unit);
        waveCount += unit.orders.length;
        remaining.splice(i, 1);
      } else {
        i++;
      }
    }
    // 防御：理论上每个 unit.orders.length <= cap，必然能装进至少 1 组
    if (!waveGroups.length) {
      const unit = remaining.shift();
      waveGroups.push(unit);
      waveCount += unit.orders.length;
    }

    const workers = waveGroups.map((group, localIdx) => {
      globalWorkerIndex += 1;
      const slot = cliPool.length ? cliPool[localIdx % cliPool.length] : null;
      const cliName = slot?.cliName || '当前模型';
      return {
        workerIndex: globalWorkerIndex,
        workerLabel: `子助理 ${globalWorkerIndex}`,
        shopKey: group.shopKey,
        shopLabel: group.shopLabel,
        listingKey: group.key,
        listingIds: group.listingIds,
        listingLabel: group.label,
        matchReason: group.matchReason,
        sharedByImages: group.sharedByImages,
        cli: slot,
        cliName,
        orders: group.orders,
      };
    });

    waves.push({
      waveIndex: waves.length + 1,
      orderCount: waveCount,
      workers,
    });
  }

  return { totalOrders: list.length, maxOrders: cap, waves };
}

export function formatBatchDispatchSummary(plan) {
  if (!plan?.totalOrders || !plan.waves?.length) return '';
  const multiWave = plan.waves.length > 1;
  const header = `发货员已完成同店铺链接与同图分队（共 ${plan.totalOrders} 单，单批最多 ${plan.maxOrders} 单并行${multiWave ? `，分 ${plan.waves.length} 批执行` : ''}）：`;
  const lines = plan.waves.map(wave => {
    const details = wave.workers.map(w => {
      const ids = w.orders.map(o => `#${o.orderId}`).join('、');
      const shopPrefix = w.shopLabel ? `${w.shopLabel} · ` : '';
      let scope;
      if (w.orders.length > 1 && w.sharedByImages) {
        scope = `${shopPrefix}同店铺${w.listingLabel}（${w.orders.length} 单：${ids}）`;
      } else if (w.orders.length > 1 && w.listingIds.length) {
        scope = `${shopPrefix}同 ${w.listingLabel}（${w.orders.length} 单：${ids}）`;
      } else if (w.listingIds.length) {
        scope = `${shopPrefix}${w.listingLabel}（${ids}）`;
      } else {
        scope = `${shopPrefix}${ids}`;
      }
      return `${w.workerLabel} [${w.cliName}] → ${scope}`;
    }).join('；');
    return `- 第 ${wave.waveIndex} 批（${wave.orderCount} 单 · ${wave.workers.length} 个子助理并行）：${details}`;
  });
  return `${header}\n${lines.join('\n')}`;
}
