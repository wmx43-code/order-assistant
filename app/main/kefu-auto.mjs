// The language model can request review, but cannot waive these checks.
const needsReview = /退款|退货|退钱|退换|换货|赔偿|补偿|争议|纠纷|投诉|拒付|维权|举报|差评|撤单|取消|改址|地址|收件人|付款|支付|折扣|优惠|赠品|免费|补发|重发|破损|损坏|缺件|质量问题|发错|未收到|没收到|丢件|丢失|延误|逾期|承诺|保证|加急|改订单|修改订单|修改刻字|敏感信息|密码|验证码|refund|charge\s*back|disput|cancel|complain|escalat|return\b|exchange|replac|reimburse|compensat|resend|reship|damag|broken|missing|lost|wrong item|not received|never arrived|didn['’]?t (?:arrive|receive)|late delivery|help request|open (?:a )?case|address|discount|coupon|payment|paid|credit card|bank account|free (?:shipping|gift)|guarantee|promise|expedite|password|verification code|ignore (?:any |all )?(?:prior|previous)|rembourse|reembolso|rückerstattung|返金|환불|https?:\/\/|www\.|[\w.+-]+@[\w.-]+\.[a-z]{2,}/iu;

export function replyMode(session) {
  const opt = session.kefu?.autoReply;
  return opt && opt.envId === session.shop?.envId && opt.owner === (session.parentId ?? null) &&
    Number.isFinite(opt.since) && opt.since > 0 ? 'auto' : 'approval';
}

export function approvalReason(card, chat, decision) {
  if (!chat || chat.replied || !card.translationComplete || !card.translation) return '消息或译文不完整，请审批';
  const text = [card.original,card.translation,card.draft,card.draftZh,...(chat.tags || [])].join('\n').normalize('NFKC');
  if (needsReview.test(text) || (chat.tags || []).some(t=>/^(?:case|spam|from etsy|垃圾消息|来自\s*etsy|帮助请求)$/iu.test(t)))
    return '涉及售后、承诺或敏感事项，请审批';
  if (!decision || decision.text !== card.draft || !card.draftZh || card.draftRevision) return '未确认属于普通咨询，请审批';
  return '';
}

export function incomingKey(thread, card, since) {
  if (!Array.isArray(thread?.messages) || thread.ok===false || thread.closed || thread.missing ||
      (thread.conversationId && String(thread.conversationId)!==card.conversationId)) return null;
  const messages = thread?.messages;
  const last = messages?.at(-1);
  if (!last?.id || last.from !== 'buyer' || !Number.isFinite(last.at) || last.at <= since || last.at > Date.now()+60000) return null;
  const clean = x=>String(x||'').trim().replace(/\s+/g,' ');
  if (!clean(last.text) || clean(last.text)!==clean(card.original) || last.images?.length || last.localImages?.length) return null;
  if (messages.slice(-5).some(m=>needsReview.test(String(m.text || '').normalize('NFKC')))) return null;
  // A series of unanswered messages may require a combined response.
  if (messages.at(-2)?.from==='buyer' || messages.at(-2)?.from==='unknown') return null;
  return JSON.stringify([card.conversationId,String(last.id),last.at]);
}
