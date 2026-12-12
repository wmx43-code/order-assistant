import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkActionOrders } from './manager-scope.mjs';
import { transferArtworkDetail, takeArtworkDetail } from '../tools/artwork-detail.mjs';

const shop={name:'Studio',envId:'env_demo'};
const order={orderId:'123456',envId:shop.envId};
const detail={...order,shop:{etsyName:shop.name},packages:[{orderId:order.orderId}]};
const signal=new AbortController().signal;
const deps={identify:()=>({envId:shop.envId,shopName:shop.name}),readStates:assert.fail,artwork:true};

test('单单准备通过实时详情核实归属，子任务仅复用一次且不写入会话',async()=>{
  const parent={...order},child={...order};
  await checkActionOrders(shop,[parent],signal,{...deps,readDetail:()=>detail});
  transferArtworkDetail(parent,child);
  await checkActionOrders(shop,[child],signal,{...deps,readDetail:assert.fail});
  assert.deepEqual(child,order);
  assert.equal(takeArtworkDetail(parent),undefined);
  assert.equal(takeArtworkDetail(child),detail);
  assert.equal(takeArtworkDetail(child),undefined);
});

test('拒绝详情中混入其他订单、店铺或环境的包裹',async()=>{
  for (const patch of [{envId:'other'},{shop:{etsyName:'other'}},{orderId:'987654'},{packages:[]},
    {packages:[...detail.packages,{orderId:'987654'}]}]) {
    await assert.rejects(checkActionOrders(shop,[{...order}],signal,{...deps,readDetail:()=>({...detail,...patch})}),/绑定店铺|核实的订单/);
  }
});
