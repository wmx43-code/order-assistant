import { pageKey } from './page-url.mjs';

const readOnlyError = 'Canva 素材库和源设计只允许读取和复制，无法核实当前标签为目标订单设计，已拒绝修改';

function assertWriteTarget({ key, name, naming }, getPageKey, message) {
  if (getPageKey(location.href) !== key) throw Error(message);
  const input = document.querySelector('input[aria-label="设计名称"],input[aria-label="Design name"]');
  const title = input?.value ?? document.title.replace(/\s*[-–]\s*20\s*×\s*20\s*(?:厘米|cm).*$/iu, '');
  if (title === name) return;
  // A newly created order canvas is identified by its design key; its default name varies.
  if (naming && input) return;
  throw Error(message);
}

// JavaScript writes check the live editor in the same evaluation as the mutation.
export function canvaWriteExpression(target, action) {
  if (!target?.key?.startsWith('canva:edit:') || !target.name || target.key === target.sourceKey) {
    throw Error(readOnlyError);
  }
  return `(...args)=>{
    (${assertWriteTarget})(${JSON.stringify(target)},${pageKey},${JSON.stringify(readOnlyError)});
    return (${action})(...args);
  }`;
}
