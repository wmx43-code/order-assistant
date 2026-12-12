// Closing a local flow preserves the actual state of each order, its files
// and its proofs. In particular, "saved" must not prompt again after a stop.
export function isOrderStop(message) {
  return message?.role==='user' && message.source!=='automation' && !message.attachments?.length &&
    /^(?:取消|停止|算了)[。！! ]*$/u.test(message.text?.trim()||'');
}

export function stopOrderFlow(flow,at=Date.now()) {
  flow.stage='done';
  flow.stoppedAt=at;
  delete flow.askedIn;
}

export function restoreOrderStop(session) {
  const {orderAction:flow,history,taskMeta}=session;
  if(session.shopRole!=='shipper'||flow?.kind!=='batch'||flow.stage!=='done'||flow.stoppedAt||
     !flow.askedIn||!Array.isArray(history))return;
  // Older clients persisted the exact acknowledgement but left the saved
  // orders waiting. Require the local command and acknowledgement for this batch.
  const reply=history.at(-2), ack=history.at(-1);
  if(!isOrderStop(reply)||ack?.role!=='assistant'||ack.text?.trim()!=='已停止本批次操作。')return;
  const asked=history.findLastIndex(row=>row.role==='user' && row.id===flow.askedIn);
  if(asked<0||asked>=history.length-2)return;
  stopOrderFlow(flow,ack.ts || reply.ts || Date.now());
  if(session.taskParentId && taskMeta)Object.assign(taskMeta,{status:'done',statusText:'已停止',updatedAt:flow.stoppedAt});
}
