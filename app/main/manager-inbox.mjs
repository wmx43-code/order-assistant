import { resolveShopRole } from './shop-roles.mjs';
import { listDesignPlans } from './meishu.mjs';

// Receipts record past work. Approvals must always come from the current shop state.
export function managerInboxMethods({store,dispatcher,rolePanel,designs=listDesignPlans}) {
  const key=(session,...parts)=>JSON.stringify([session.id,...parts]);
  const replies=session=>rolePanel(session.id,'approvalCards');
  const plans=session=>designs({shop:session.shop,status:'draft'}).designs.filter(plan=>plan.status==='draft');
  const planKey=(s,plan)=>key(s,plan.id,plan.updatedAt);
  const replyKey=(s,card)=>key(s,card.conversationId,card.messageId);
  function managerInbox(managerId) {
    const manager=store.get(managerId);
    if (manager.role!=='manager') throw Error('请选择管家');
    const rows=[];
    for (const s of store.sessions.values()) {
      if (s.parentId!==managerId || !s.shop || !manager.managedShops.includes(s.shop.envId)) continue;
      try { dispatcher.assertTarget(managerId,s.id); } catch { continue; }
      const base={childId:s.id,shop:s.shop,roleName:resolveShopRole(s.shopRole).name,status:'needs-user'};
      const current=dispatcher.taskState(s);
      const permission=dispatcher.needsPermission(s.id);
      if (permission) {
        rows.push({...base,id:key(s,'permission'),title:'操作授权',statusText:current.statusText,updatedAt:s.createdAt});
      }
      if (s.shopRole==='kefu') {
        if (s.taskParentId) continue;
        for (const card of replies(s)) {
          rows.push({...base,id:replyKey(s,card),kind:'reply',updatedAt:card.at,
            title:card.buyerName || '买家消息',preview:card.translation || card.original,
            statusText:card.status==='pending'?'回复审批':card.status==='unconfirmed'?'核对发送结果':'消息已变化'});
        }
      } else if (s.shopRole==='meishu') {
        for (const plan of plans(s)) {
          rows.push({...base,id:planKey(s,plan),kind:'design',updatedAt:Date.parse(plan.updatedAt) || 0,
            title:plan.title || plan.theme || '新品设计',preview:plan.ownProduct?.salesName,statusText:'方案审批'});
        }
      } else if (!permission && (current.status==='waiting' ||
          (current.status==='failed' && current.orders.some(order=>order.status==='failed')))) {
        const ids=current.orders.map(o=>'#'+o.orderId).join('、');
        rows.push({...base,id:key(s,'order'),title:ids || s.title,statusText:current.statusText,
          updatedAt:s.taskMeta?.updatedAt || s.lastTurn?.updatedAt || s.createdAt});
      }
    }
    return rows.sort((a,b)=>b.updatedAt-a.updatedAt);
  }
  async function managerReview(managerId,childId,id,action,payload={}) {
    dispatcher.assertTarget(managerId,childId);
    const s=store.get(childId);
    if (s.taskParentId) throw Error('请从当前店铺的审批入口处理');
    const stale='事项已处理或内容已变化，请刷新待处理列表';
    if (s.shopRole==='kefu') {
      const card=replies(s).find(c=>replyKey(s,c)===id);
      if (!card) throw Error(stale);
      const target={conversationId:card.conversationId,messageId:card.messageId};
      if (action==='read') {
        const snap=await rolePanel(s.id,'snapshot');
        dispatcher.assertTarget(managerId,childId);
        const latest=snap.cards.find(c=>replyKey(s,c)===id && !c.autoChecking && c.status!=='sent');
        if (!latest) throw Error(stale);
        return {card:latest,adsConnected:snap.adsConnected,rehearsal:snap.rehearsal};
      }
      if (action==='agree') {
        if (payload.agreed!==true || !payload.text?.trim() || card.status!=='pending') throw Error('请确认对应的回复内容');
        if (payload.revision!==(card.draftRevision || 0)) throw Error(stale);
        return rolePanel(s.id,'agree',{...target,text:payload.text,agreed:true});
      }
      if (action==='dismiss' || action==='redraft') {
        await rolePanel(s.id,action,{...target,style:payload.style});
        return {ok:true};
      }
    }
    if (s.shopRole==='meishu') {
      const plan=plans(s).find(p=>planKey(s,p)===id);
      if (!plan) throw Error(stale);
      if (action==='read') return {plan};
      if (action==='approved' || action==='archived') {
        await rolePanel(s.id,'updateDesignStatus',{designId:plan.id,status:action,reviewOnly:true});
        return {ok:true};
      }
    }
    throw Error('不支持的审批操作');
  }
  return {managerInbox,managerReview};
}
