// 思考程度（reasoning effort）的通用映射与校验。
// 各 CLI 用不同字段和档位命名，这里统一成界面使用的 {id,label}，并只允许模型目录声明的值。
const labels = { off: '关闭', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高', ultra: '极限' };

export function effortLabel(id, fallback) {
  const key = String(id ?? '').trim().toLowerCase();
  if (labels[key]) return labels[key];
  const name = typeof fallback === 'string' ? fallback.trim() : '';
  return name || String(id ?? '').trim();
}

export function effortOptions(rows, idOf = row => row?.id ?? row?.value, labelOf = row => row?.label ?? row?.name) {
  const seen = new Set();
  return (Array.isArray(rows) ? rows : []).flatMap(row => {
    const id = String(idOf(row) ?? '').trim();
    if (!id || seen.has(id)) return [];
    seen.add(id);
    return [{ id, label: effortLabel(id, labelOf(row)) }];
  });
}

// 会话保存的值只有仍在该模型声明的档位内才继续使用。
export function effortFor(model, saved) {
  const efforts = Array.isArray(model?.efforts) ? model.efforts : [];
  return efforts.find(option => option.id === saved)?.id;
}

export function chooseEffort(model, value) {
  const efforts = Array.isArray(model?.efforts) ? model.efforts : [];
  if (!efforts.length) throw Error('当前模型不支持调整思考程度');
  const option = efforts.find(row => row.id === value);
  if (!option) throw Error('该思考程度不适用于当前模型');
  return option.id;
}
