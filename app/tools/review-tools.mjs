import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { createReviewApi, reviewDeclaration } from '../../lib/dxm-review.mjs';
import { checkPairing, loadProductSheet } from '../sku/index.mjs';
import { serial } from './orders-tools.mjs';

export const reviewTool = {
  name: 'dxm_review_pending',
  description: '处理指定店铺的待审核包裹。检查配对、保存单件报关金额及重量，提交待审核确认卡。拿不准的 SKU 由用户在卡片上选择。预演用 dryRun:true。',
  inputSchema: { type: 'object', additionalProperties: false, properties: {
    shop: { type: 'string', description: '店小秘完整店铺名或 ID；店铺子会话可省略' },
    orderId: {type:'string',description:'指定 Etsy 订单号时必填，仅处理该订单的待审核包裹'},
    packageIds: { type: 'array', items: {type:'string'}, minItems:1, uniqueItems:true },
    dryRun: {type:'boolean'},
  } },
};

function currentPicks(row) {
  return row.currentSku ? [{sku:row.currentSku, quantity:row.currentQuantity}] : [];
}
function validatePick(picks) {
  if (!Array.isArray(picks) || picks.length !== 1 || typeof picks[0]?.sku !== 'string' || !picks[0].sku.trim() || !Number.isSafeInteger(picks[0].quantity) || picks[0].quantity < 1) {
    throw Error('每个待选商品行请选择一个已有库存 SKU，并填写正整数组数');
  }
  return [{sku:picks[0].sku.trim(), quantity:picks[0].quantity}];
}
function requireIds(ids) {
  if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string' || !id.trim()) || new Set(ids).size !== ids.length) throw Error('请选择明确且不重复的包裹');
}
function orderContents(detail) {
  return [detail.packageId, detail.shopId, detail.country, detail.packageNumber, detail.orderId,
    detail.rows.map(r => [r.rowId,r.platformSku,r.quantity,r.dxmQuantity ?? r.customsQuantity ?? r.quantity,r.attributes,r.title,r.declFields])];
}
function verifyPairs(detail, lines) {
  for (const row of detail.rows) {
    const line = lines.find(l => l.lineId === row.rowId);
    if (!row.currentSku?.trim()) throw Error(`商品行 ${row.rowId} 未配对库存 SKU`);
    if (!line || !isDeepStrictEqual(currentPicks(row), line.picks)) throw Error(`商品行 ${row.rowId} 配对回读与计划不符`);
  }
}
function verifySaved(detail, pkg) {
  verifyPairs(detail, pkg.lines);
  for (const row of detail.rows) {
    const line = pkg.lines.find(l => l.lineId === row.rowId);
    if ((row.customsQuantity ?? row.quantity) !== line.customsQuantity || Number(row.unitPrice) !== line.unitValueUsd || Number(row.unitWeight) !== line.unitWeightG) throw Error(`商品行 ${row.rowId} 单件报关金额或重量回读不符`);
  }
}
function requireSame(previous, current) {
  if (!isDeepStrictEqual(previous, current)) throw Error('包裹内容已变化，请重新处理');
}
function rehearsalOn() {
  return process.env.ORDER_ACTION_REHEARSAL === '1';
}
// 演练不发写请求。把计划中的配对和报关套到详情副本上，让确认卡能走到「已就绪」。
function simulateSavedDetail(detail, pkg) {
  const saved = structuredClone(detail);
  for (const row of saved.rows) {
    const line = pkg.lines.find(item => item.lineId === row.rowId);
    if (!line?.picks?.length) throw Error(`商品行 ${row.rowId} 没有可模拟的配对`);
    const [pick] = line.picks;
    row.currentSku = pick.sku;
    row.currentQuantity = pick.quantity;
    row.customsQuantity = line.customsQuantity;
    row.unitPrice = line.unitValueUsd;
    row.unitWeight = line.unitWeightG;
  }
  return saved;
}

function eligibleChoices(expected, orderQuantity, dxmQuantity) {
  if (expected.status === 'notfound') return [];
  const variants = expected.candidates.filter(candidate => candidate.variantOk !== false);
  const groupQty = Number.isSafeInteger(dxmQuantity) && dxmQuantity > 0 ? dxmQuantity : orderQuantity;
  // 件数未知、存在冲突、多颜色或 E/D 组合不适用自动规则时，保留无变体冲突的候选供人工选择。
  if (expected.conflict || expected.multiColor || expected.pairingMode === 'mismatch' || !(expected.requestedPieces > 0)) {
    const fallbackQty = expected.pairingMode ? groupQty : 1;
    return variants.map(candidate => ({...candidate, quantity:fallbackQty}));
  }
  if (expected.requestedSource === 'quantity') {
    if (!expected.pairingMode) return variants.map(candidate => ({...candidate, quantity:1}));
    if (expected.pairingMode === 'single' && groupQty === 1) return variants.map(candidate => ({...candidate, quantity:1}));
    if (expected.targetPieces != null && expected.targetQuantity != null) {
      const matched = variants.filter(candidate => !candidate.piecesAmbiguous && candidate.pieces === expected.targetPieces &&
        (candidate.stock == null || candidate.stock >= expected.targetQuantity));
      if (matched.length) return matched.map(candidate => ({...candidate, quantity:expected.targetQuantity}));
    }
    return variants.map(candidate => ({...candidate, quantity:groupQty}));
  }
  const targetPieces = expected.targetPieces ?? expected.packPieces ?? expected.requestedPieces;
  const targetQuantity = expected.targetQuantity ?? groupQty;
  return variants.flatMap(candidate => {
    if (candidate.piecesAmbiguous || candidate.pieces !== targetPieces ||
        (candidate.stock != null && candidate.stock < targetQuantity)) return [];
    return [{...candidate, quantity:targetQuantity}];
  });
}
function selectedPick(picks, line) {
  const [pick] = validatePick(picks);
  const candidate = line.candidates.find(c => c.sku === pick.sku && c.quantity === pick.quantity);
  if (!candidate) throw Error('请选择卡片中的库存商品和组数');
  if (candidate.stock != null && candidate.stock < pick.quantity) throw Error(`库存 SKU ${pick.sku} 可用数量不足`);
  return [pick];
}

export function createReviewWorkflow({makeApi=createReviewApi, check=checkPairing, queue=serial, loadSheet=loadProductSheet, emit=()=>{}} = {}) {
  const cards = new Map();
  const publish = state => {
    const card = structuredClone(state.card);
    emit(state.sessionId, {type:'review-card', card});
    return card;
  };
  async function prepare(state, pkg, api, sheet, recordOrderWrite, choices) {
    const stage = label => {
      pkg.stage = label;
      emit(state.sessionId, {type:'review-progress',cardId:state.card.cardId,packageId:pkg.packageId,stage:label});
    };
    try {
      stage('读取详情');
      const detail = await api.getReviewDetail(pkg.packageId);
      if (detail.shopId !== state.card.shopId) throw Error('包裹不属于所选店铺');
      if (state.orderId && String(detail.orderId)!==state.orderId) throw Error('包裹不属于指定订单');
      if (choices) requireSame(state.snapshots.get(pkg.packageId), detail);
      state.snapshots.set(pkg.packageId, detail);
      const contents = orderContents(detail);
      pkg.country = detail.country;
      pkg.lines = [];
      pkg.requests = [];
      pkg.warnings = [];
      const missing = detail.rows.filter(row => !Number.isSafeInteger(row.quantity) || row.quantity < 1);
      if (missing.length) {
        pkg.status = 'pending';
        pkg.warnings.push(`无法核实 ${missing.map(r=>r.platformSku || r.rowId).join('、')} 的原始购买数量，请核对平台订单行及本地快照后重新处理。`);
        return;
      }
      const items = new Map();
      for (const row of detail.rows) {
        stage(`检查配对 ${row.rowId}`);
        const images = new Map();
        const inventory = new Map();
        const search = async (keyword,type) => {
          const key = JSON.stringify([keyword,type]);
          if (!inventory.has(key)) {
            const matches = await api.searchInventory(keyword,type,{row,exact:false});
            for (const item of matches) if (item.image) images.set(item.sku,item.image);
            inventory.set(key,matches);
          }
          return inventory.get(key);
        };
        const current = currentPicks(row);
        const dxmQuantity = row.dxmQuantity ?? row.customsQuantity ?? row.quantity;
        const checkInput = {...row, dxmQuantity, attributes:row.attributes.map(a=>({name:a.label,value:a.value}))};
        const checkRow = picks => check(checkInput,picks,{search,sheet});
        const {verdict,expected,reason} = await checkRow(current);
        const inventoryMatches = expected.candidates.map(candidate => images.has(candidate.sku)
          ? {...candidate,image:images.get(candidate.sku)} : candidate);
        const line = {lineId:row.rowId, platformSku:row.platformSku, title:row.title, image:row.image, attributes:row.attributes,
          quantity:row.quantity, dxmQuantity, customsQuantity:row.customsQuantity ?? dxmQuantity,
          nameCh:row.declFields.nameCh, nameEn:row.declFields.nameEn, current, verdict,
          candidates:eligibleChoices({...expected,candidates:inventoryMatches},row.quantity,dxmQuantity), inventoryMatches,
          action:'choose', picks:[], reason:verdict==='none' ? expected.reason : reason};
        pkg.lines.push(line);
        if (/^kraft bag$/i.test((line.nameEn || '').trim()) && !/\bkraft(?:\s+paper)?\s+bags?\b|牛皮纸袋/i.test(row.title)) {
          pkg.warnings.push(`商品行 ${row.rowId} 的英文报关名为 ${line.nameEn}，请在审核前核实是否与商品相符。`);
        }
        if (choices && Object.hasOwn(choices,row.rowId)) line.picks = selectedPick(choices[row.rowId],line);
        else if (verdict === 'ok') line.picks = current;
        else if (expected.status === 'certain' && expected.picks.length > 1) {
          // 规则 B：多颜色读出各颜色单件数量，但店小秘单行不能配多个 SKU，必须挂起由用户人工处理。
          const breakdownText = expected.picks.map(p=>`${p.sku} × ${p.quantity}`).join('、');
          line.reason = `订单要求多种颜色（建议单件：${breakdownText}），店小秘单行不能配多个 SKU，已挂起请人工处理`;
          pkg.warnings.push(`商品行 ${row.rowId}：${line.reason}`);
          continue;
        } else if (verdict !== 'uncertain' && expected.status === 'certain' && expected.picks.length === 1) {
          line.picks = validatePick(expected.picks);
        }
        if (line.picks.length && isDeepStrictEqual(line.picks,current)) { line.action='keep'; continue; }
        if (!line.picks.length) continue;
        const [pick] = line.picks;
        if (pick.sku === row.currentSku) {
          // 「编辑/追加」只保留给一种情况：已配对的 SKU 是对的，但库存组数 ≠ D；禁止为了凑套装改 D 本身。
          if (pick.quantity !== dxmQuantity) {
            line.picks = [];
            line.action = 'choose';
            line.reason = `目标组数（${pick.quantity}）与店小秘订单行数量（${dxmQuantity}）不同，不能通过编辑/追加修改店小秘数量，请人工核实`;
            pkg.warnings.push(`商品行 ${row.rowId}：${line.reason}`);
            continue;
          }
          items.set(row.rowId,{id:row.currentProductId,sku:row.currentSku});
          line.action = 'repair';
          line.reason = `保留 ${pick.sku}，库存组数从 ${row.currentQuantity} 组修正为店小秘数量 ${pick.quantity} 组。`;
          continue;
        }
        const pairOrderCount = Number(row.pairFields?.orderCount ?? dxmQuantity);
        if (pick.quantity !== pairOrderCount) {
          line.picks = [];
          line.action = 'choose';
          line.reason = `目标组数（${pick.quantity}）与店小秘配对数量（${pairOrderCount}）不一致，禁止改动店小秘数量，请人工核实`;
          pkg.warnings.push(`商品行 ${row.rowId}：${line.reason}`);
          continue;
        }
        const hits = (await api.searchInventory(pick.sku,'商品SKU',{row,exact:true})).filter(item=>item.sku===pick.sku);
        if (hits.length !== 1) throw Error(`库存 SKU ${pick.sku} 的精确查询命中 ${hits.length} 项`);
        items.set(row.rowId,hits[0]);
        line.action = current.length ? 'repair' : 'pair';
      }
      stage('计算报关');
      let declaration;
      try {
        declaration = reviewDeclaration(detail.country,pkg.lines);
      } catch (error) {
        pkg.status = 'pending';
        pkg.warnings.push(`报关信息需人工核实：${error.message}`);
        return;
      }
      const linesById = new Map(pkg.lines.map(line=>[line.lineId,line]));
      let amountNote;
      const displayAmounts = rule => {
        for (const row of rule.rows) {
          const line = linesById.get(row.lineId);
          Object.assign(line,{unitValueUsd:row.unitValueUsd,unitWeightG:row.unitWeightG});
        }
        pkg.unitValueUsd = rule.unitValueUsd;
        pkg.unitWeightG = rule.unitWeightG;
        if (amountNote) pkg.warnings = pkg.warnings.filter(note=>note!==amountNote);
        if (rule.unitValueUsd == null || rule.unitWeightG == null) {
          amountNote = '各行单件申报：' + rule.rows.map(r=>`${r.sku || r.lineId} ${r.unitValueUsd.toFixed(2)} USD / ${r.unitWeightG} g`).join('，');
          pkg.warnings.push(amountNote);
        }
      };
      displayAmounts(declaration);
      if (pkg.lines.some(l => l.action === 'choose')) { pkg.status='pending'; return; }
      const customs = new Map(declaration.rows.map(r => [r.lineId,r]));
      if (declaration.unallocated.length || declaration.warnings.length || declaration.rows.length !== pkg.lines.length || pkg.lines.some(line => {
        const row = customs.get(line.lineId);
        return row?.sku !== line.picks[0].sku || row.quantity !== line.quantity;
      })) {
        pkg.status = 'pending';
        pkg.warnings.push('申报件数或库存 SKU 无法与订单行逐一对应，请人工核实');
        return;
      }
      const {dryRun} = state.card;
      const amounts = rows => rows.map(row => {
        const {unitValueUsd,unitWeightG} = linesById.get(row.rowId);
        return {...row,unitPrice:unitValueUsd,unitWeight:unitWeightG};
      });
      const targets = new Set();
      for (const row of detail.rows) {
        const target = JSON.stringify(['orderId','sku','subSku','displaySku'].map(k=>row.declFields[k]));
        if (targets.has(target)) throw Error('多条报关行的保存标识相同，无法分别核对');
        targets.add(target);
      }
      const rowsById = new Map(detail.rows.map(row=>[row.rowId,row]));
      const changed = pkg.lines.filter(l=>items.has(l.lineId));
      const replacements = changed.filter(l=>l.current[0]?.sku !== l.picks[0].sku);
      const pair = (line,dryRun) => {
        const row = rowsById.get(line.lineId);
        return api[line.action === 'pair' ? 'pairSku' : 'repairSku'](row,items.get(row.rowId),{quantity:Number(row.pairFields?.orderCount ?? line.dxmQuantity),dryRun});
      };
      // 「编辑/追加」只用于已配对 SKU 正确但库存组数 ≠ D 的行；新配或换配由配对接口自动设为 D，不走编辑/追加。
      const quantityFixes = changed
        .filter(l=>l.current[0]?.sku === l.picks[0].sku && l.picks[0].quantity === l.dxmQuantity && l.current[0].quantity !== l.dxmQuantity)
        .map(line => ({rowId:line.lineId,productId:items.get(line.lineId).id,...line.picks[0]}));
      for (const line of replacements) pkg.requests.push(await pair(line,true));
      let shippingRequest;
      if (quantityFixes.length) {
        shippingRequest = await api.saveShippingQuantities(detail,quantityFixes,{dryRun:true});
        pkg.requests.push(shippingRequest);
      }
      pkg.requests.push(...await api.saveDeclaration(pkg.packageId,amounts(detail.rows),{dryRun:true}));
      if (dryRun && !rehearsalOn()) { pkg.status='planned'; return; }
      if (rehearsalOn()) {
        const saved = simulateSavedDetail(detail, pkg);
        verifyPairs(saved, pkg.lines);
        verifySaved(saved, pkg);
        state.snapshots.set(pkg.packageId, saved);
        state.receipts.set(pkg.packageId, {rehearsal:true, packageId:pkg.packageId});
        state.card.rehearsal = true;
        state.card.dryRun = false;
        pkg.rehearsal = true;
        pkg.status = 'ready';
        pkg.warnings.push('演练：未写入');
        return;
      }
      stage('写入前核对');
      requireSame(detail,await api.getReviewDetail(pkg.packageId));
      const markWrite = () => recordOrderWrite?.(state.envId, pkg.orderId ?? state.orderId);
      for (const line of replacements) {
        stage(`配对 ${line.lineId}`);
        markWrite();
        await pair(line,false);
      }
      let paired = detail;
      if (replacements.length) {
        stage('配对核对');
        paired = await api.getReviewDetail(pkg.packageId);
        requireSame(contents,orderContents(paired));
        for (const line of replacements) {
          const row = paired.rows.find(r=>r.rowId === line.lineId);
          if (!row || row.currentSku !== line.picks[0].sku || row.currentQuantity !== line.picks[0].quantity) throw Error(`商品行 ${line.lineId} 配对回读与计划不符`);
        }
      }
      if (quantityFixes.length) {
        stage('调整发货组数');
        markWrite();
        await api.saveShippingQuantities(paired,quantityFixes,{dryRun:false,expectedRequest:shippingRequest});
        stage('发货组数核对');
        paired = await api.getReviewDetail(pkg.packageId);
        requireSame(contents,orderContents(paired));
      }
      verifyPairs(paired,pkg.lines);
      // 改组数后以官方报关表头实际使用的行数量复算。部分包裹另有独立发货清单。
      const countChanged = paired.rows.filter(row => (row.customsQuantity ?? row.quantity) !== linesById.get(row.rowId).customsQuantity);
      if (countChanged.length) {
        for (const row of countChanged) {
          if (!items.has(row.rowId)) throw Error(`商品行 ${row.rowId} 的报关数量已变化，请重新处理`);
          linesById.get(row.rowId).customsQuantity = row.customsQuantity ?? row.quantity;
        }
        displayAmounts(reviewDeclaration(paired.country,pkg.lines));
        pkg.requests.splice(-paired.rows.length,paired.rows.length,...await api.saveDeclaration(pkg.packageId,amounts(paired.rows),{dryRun:true}));
      }
      markWrite();
      const receipt = await api.saveDeclaration(pkg.packageId,amounts(paired.rows),{dryRun:false,onRow:id=>stage(`报关保存 ${id}`)});
      stage('保存核对');
      const saved = await api.getReviewDetail(pkg.packageId);
      requireSame(contents,orderContents(saved));
      verifySaved(saved,pkg);
      state.snapshots.set(pkg.packageId,saved);
      state.receipts.set(pkg.packageId,receipt);
      pkg.status='ready';
    } catch (error) {
      pkg.status='failed'; pkg.error=`${pkg.stage}：${error.message}`;
    }
  }
  function getState(cardId) {
    const state = cards.get(cardId);
    if (!state) throw Error('确认卡已失效，请重新处理');
    return state;
  }
  return {
    cancelSession(sessionId) {
      if (!sessionId) throw Error('请指定审核会话');
      return queue(async () => {
        for (const [id,state] of cards) {
          if (state.sessionId===sessionId && state.card.packages.some(p=>['ready','pending'].includes(p.status))) cards.delete(id);
        }
      });
    },
    reviewShop({shop, envId, orderId, packageIds, dryRun=false, sessionId=null, signal, boundMerchant, recordOrderWrite}={}) {
      if (orderId!==undefined && (typeof orderId!=='string' || !/^\d{5,30}$/.test(orderId))) throw Error('请指定有效的 Etsy 订单号');
      if (typeof dryRun !== 'boolean' || !String(shop || '').trim()) throw Error('请指定店铺和有效的 dryRun');
      if (packageIds !== undefined) requireIds(packageIds);
      return queue(async () => {
        signal?.throwIfAborted();
        const api = makeApi({signal});
        const list = await api.listPendingReview({shop,boundMerchant});
        const matching = orderId ? list.packages.filter(pkg=>String(pkg.orderId)===orderId) : list.packages;
        const listed = new Map(matching.map(pkg => [pkg.packageId, pkg]));
        const ids = packageIds ?? [...listed.keys()];
        const state = {sessionId, envId, orderId, snapshots:new Map(), receipts:new Map(), card:{kind:'review-card',cardId:randomUUID(),shopId:list.shopId,shop:list.shop,dryRun,packages:[]}};
        const sheet = ids.some(id => listed.has(id)) ? await loadSheet() : null;
        for (const packageId of ids) {
          signal?.throwIfAborted();
          const item = listed.get(packageId);
          const pkg = {packageId,...item,lines:[],warnings:[],requests:[]};
          state.card.packages.push(pkg);
          if (!item) {
            pkg.status = 'failed';
            pkg.stage = '核对待审核列表';
            pkg.error = '所选包裹不在本店待审核列表';
            continue;
          }
          await prepare(state,pkg,api,sheet,recordOrderWrite);
        }
        signal?.throwIfAborted();
        cards.set(state.card.cardId,state);
        return publish(state);
      });
    },
    choose(packageId,choices,cardId,recordOrderWrite) {
      return queue(async () => {
        let state;
        if (cardId) state=getState(cardId);
        else {
          const matches = [...cards.values()].filter(s=>s.card.packages.some(p=>p.packageId===packageId && p.status==='pending'));
          if (matches.length!==1) throw Error('请选择当前待选卡片');
          [state]=matches;
        }
        const pkg=state.card.packages.find(p=>p.packageId===packageId);
        if (pkg?.status!=='pending') throw Error('此包裹当前无需选择 SKU');
        const pending=pkg.lines.filter(l=>l.action==='choose');
        if (!choices || typeof choices!=='object' || Array.isArray(choices) || Object.keys(choices).length!==pending.length || pending.some(l=>!Object.hasOwn(choices,l.lineId))) throw Error('请为每个待选商品行选择 SKU');
        for (const line of pending) selectedPick(choices[line.lineId],line);
        await prepare(state,pkg,makeApi(),await loadSheet(),recordOrderWrite,choices);
        return publish(state);
      });
    },
    // This method is reachable only from the trusted renderer's confirmation IPC.
    confirm(cardId,packageIds,recordOrderWrite) {
      requireIds(packageIds);
      return queue(async () => {
        const state=getState(cardId), {card}=state;
        const selected=packageIds.map(id=>card.packages.find(p=>p.packageId===id));
        if (card.rehearsal || rehearsalOn()) {
          if (selected.some(p=>p?.status!=='ready')) throw Error('只能提交当前确认卡中已模拟核对并勾选的包裹');
          for (const pkg of selected) {
            pkg.status = 'intercepted';
            pkg.intercepted = true;
            pkg.warnings = pkg.warnings.filter(text => text !== '演练：未写入');
            pkg.warnings.push('演练：已拦截，未提交');
          }
          card.intercepted = true;
          return publish(state);
        }
        if (card.dryRun || selected.some(p=>p?.status!=='ready')) throw Error('只能审核当前卡片中已保存核对并勾选的包裹');
        const api=makeApi();
        for (const pkg of selected) {
          try {
            pkg.stage='审核前核对';
            const fresh=await api.getReviewDetail(pkg.packageId);
            verifySaved(fresh,pkg);
            requireSame(state.snapshots.get(pkg.packageId),fresh);
            pkg.stage='提交审核';
            recordOrderWrite?.(state.envId, pkg.orderId ?? state.orderId);
            await api.audit(pkg.packageId,{dryRun:false,receipt:state.receipts.get(pkg.packageId),snapshot:fresh});
            pkg.status='audited';
          } catch (error) {
            pkg.status='failed'; pkg.error=`${pkg.stage}：${error.message}`;
          }
        }
        return publish(state);
      });
    },
  };
}
