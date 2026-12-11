// The saved 'auto' selection is resolved against the local CLI inventory on first use.
export const defaultModelId = 'auto';
export function isSupportedModelId(id) {
  return typeof id==='string' && id.length>0 && id.length<=300 && !/[\x00-\x1f\x7f]/.test(id);
}
export function sessionModelId(value) {return isSupportedModelId(value)?value:defaultModelId;}
