// 工具调用卡片、权限确认卡片、命令/文件/截图/浏览器卡片与订单状态/对比表渲染器（零 innerHTML）
(function () {
  'use strict';

  const NS = (window.OrderAssistant = window.OrderAssistant || {});

  const TOOL_LABELS = {
    // 订单与店铺工具
    ads_list_envs: '查看 AdsPower 环境',
    etsy_list_orders: '读取 Etsy 订单列表',
    etsy_get_order: '读取 Etsy 订单详情',
    dxm_status: '检查店小秘状态',
    dxm_search_order: '在店小秘搜索订单',
    dxm_order_states: '查店小秘订单状态',
    compare_order: '核对 Etsy 与店小秘订单',
    order_action_step: '执行订单流程',
    etsy_listing_verification: 'Etsy 商品页需要处理',
    load_skill: '加载业务流程',
    start_order_skill: '启动订单出图',
    pre_ship_check: '发货前核对',
    refresh_order_logistics: '准备并回读物流',
    warehouse_move: '移入待打单',
    meishu_regenerate_mockup_slots: '按意见重绘效果图',
    // 本机命令与文件工具
    run_powershell: '执行 PowerShell 命令',
    read_file: '读取文件',
    write_file: '写入文件',
    edit_file: '编辑文件',
    list_dir: '列出目录',
    glob: '搜索文件',
    grep: '搜索文件内容',
    generate_attachment_image: '生成图片',
    // 浏览器工具
    browser_tabs: '查看浏览器标签页',
    browser_snapshot: '获取网页快照',
    browser_screenshot: '网页截图',
    browser_navigate: '打开网页',
    browser_click: '点击网页元素',
    browser_type: '网页输入文字',
    browser_select: '选择网页下拉项',
    browser_press_key: '网页按键',
    browser_scroll: '滚动网页',
    browser_switch_tab: '切换浏览器标签页'
  };

  // 店小秘左侧栏订单状态顺序
  const DXM_STATUS_ORDER = [
    '待审核',
    '待处理',
    '运单号申请-自营仓库',
    '运单号申请-海外仓库',
    '待打单-有货',
    '待打单-缺货',
    '待打单-有异常',
    '已交运-发货失败',
    '已交运-发货成功',
    '已退款',
    '已搁置'
  ];

  const COMPACT_TOOLS = new Set([
    'read_file',
    'list_dir',
    'glob',
    'grep',
    'browser_tabs',
    'browser_snapshot'
  ]);

  const PERM_CATEGORY_META = {
    shell: { label: '命令执行', icon: '⌘' },
    file: { label: '文件修改', icon: '✎' },
    browser: { label: '网页操作', icon: '🌐' }
  };

  const PERM_BY_LABELS = {
    user: '手动确认',
    rule: '权限规则',
    mode: '工作区编辑模式',
    timeout: '确认超时',
    stop: '已停止'
  };

  function formatPermissionBy(by, chosenAction, status) {
    const key = String(by || '').trim().toLowerCase();
    if (!key) return '';
    if (key === 'user' && chosenAction === 'allow-always' && status === 'allowed') {
      return '手动确认 · 已加入总是允许';
    }
    return PERM_BY_LABELS[key] || key;
  }

  function joinDisplayPath(base, rel) {
    const child = String(rel || '').trim();
    if (!child) return String(base || '').trim();
    if (/^(?:[a-z]:[\\/]|[\\/])/i.test(child)) return child;
    const parent = String(base || '').trim().replace(/[\\/]+$/, '');
    if (!parent || parent === '.') return child;
    const sep = parent.includes('\\') && !parent.includes('/') ? '\\' : '/';
    return parent + sep + child.replace(/^[\\/]+/, '');
  }

  function renderPathNode(rawPath, options, extraClass, displayText) {
    const text = displayText || rawPath || '（未知路径）';
    const canOpen = Boolean(rawPath && options && typeof options.onOpenPath === 'function'
      && (typeof options.canOpenPath !== 'function' || options.canOpenPath(rawPath)));
    if (!canOpen) {
      return el('code', { class: extraClass || 'compact-path', title: rawPath || undefined }, text);
    }
    return el(
      'button',
      {
        type: 'button',
        class: (extraClass || 'compact-path') + ' file-path-link',
        title: `点击打开：${rawPath}`,
        'data-open-path': rawPath,
        onclick: () => options.onOpenPath(rawPath)
      },
      text
    );
  }

  function renderRevealMiniBtn(rawPath, options) {
    if (!rawPath || !options || typeof options.onRevealPath !== 'function') return null;
    if (typeof options.canOpenPath === 'function' && !options.canOpenPath(rawPath)) return null;
    return el(
      'button',
      {
        type: 'button',
        class: 'file-reveal-btn',
        title: `在文件夹中显示：${rawPath}`,
        onclick: () => options.onRevealPath(rawPath)
      },
      '定位'
    );
  }

  function el(tag, props, ...kids) {
    const node = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v == null || v === false) continue;
        if (k === 'class') node.className = v;
        else if (k === 'disabled' || k === 'hidden' || k === 'checked' || k === 'open') node[k] = Boolean(v);
        else if (k === 'value') node.value = String(v);
        else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
        else node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const kid of kids.flat()) {
      if (kid != null && kid !== false) {
        node.appendChild(kid.nodeType ? kid : document.createTextNode(String(kid)));
      }
    }
    return node;
  }

  function safeJson(val) {
    if (val === undefined) return '（无）';
    try {
      return JSON.stringify(val, null, 2);
    } catch {
      return String(val);
    }
  }

  function truncateBrief(text, maxLen) {
    const clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    if (clean.length <= maxLen) return clean;
    return clean.slice(0, maxLen) + '…';
  }

  function extractDomain(rawUrl) {
    const s = String(rawUrl || '').trim();
    if (!s) return '';
    try {
      const u = new URL(s);
      return u.host || s;
    } catch {
      return s;
    }
  }

  function formatBrowserName(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    const low = s.toLowerCase();
    if (low === 'dxm' || low === 'edge' || low === 'dxm-edge') return '店小秘 Edge';
    if (low === 'ads' || low === 'adspower' || low === 'firefox' || low === 'ads-firefox') return 'AdsPower Firefox';
    return s;
  }

  function formatBytes(n) {
    const num = Number(n);
    if (!Number.isFinite(num) || num < 0) return '';
    if (num < 1024) return `${num} B`;
    if (num < 1024 * 1024) return `${(num / 1024).toFixed(1)} KB`;
    return `${(num / (1024 * 1024)).toFixed(1)} MB`;
  }

  // 严格校验 data:image/*;base64,... 地址，拒绝 SVG 或非图片脚本协议
  function normalizeDataImageUrl(data) {
    if (!data) return '';
    let raw = '';
    let mime = 'image/png';
    if (typeof data === 'string') {
      raw = data.trim();
    } else if (typeof data === 'object') {
      raw = String(data.dataUrl || data.image || data.screenshot || data.base64 || '').trim();
      if (data.mimeType && /^image\/(png|jpeg|jpg|webp|gif)$/i.test(String(data.mimeType).trim())) {
        mime = String(data.mimeType).trim().toLowerCase();
      }
    }
    if (!raw) return '';
    if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(raw)) {
      return raw;
    }
    // 纯 base64 字符串回退
    if (/^[A-Za-z0-9+/=\s]{24,}$/.test(raw) && !raw.includes(':')) {
      return `data:${mime};base64,${raw.replace(/\s+/g, '')}`;
    }
    return '';
  }

  function countDiffStats(diffText) {
    const lines = String(diffText || '').replace(/\r\n?/g, '\n').split('\n');
    let added = 0;
    let removed = 0;
    for (const line of lines) {
      if (line.startsWith('+++') || line.startsWith('---')) continue;
      if (line.startsWith('+')) added += 1;
      else if (line.startsWith('-')) removed += 1;
    }
    return { added, removed, lineCount: lines.length };
  }

  function buildSyntheticDiff(detailOrData, args) {
    const src = detailOrData && typeof detailOrData === 'object' ? detailOrData : {};
    const a = args && typeof args === 'object' ? args : {};
    if (typeof src.diff === 'string' && src.diff.trim()) {
      return src.diff;
    }
    const oldText = src.oldText ?? src.old_text ?? src.oldString ?? a.oldText ?? a.old_text ?? a.oldString;
    const newText = src.newText ?? src.new_text ?? src.newString ?? a.newText ?? a.new_text ?? a.newString;
    if (typeof oldText === 'string' || typeof newText === 'string') {
      const out = [];
      if (typeof oldText === 'string' && oldText.length) {
        for (const l of oldText.replace(/\r\n?/g, '\n').split('\n')) out.push('-' + l);
      }
      if (typeof newText === 'string' && newText.length) {
        for (const l of newText.replace(/\r\n?/g, '\n').split('\n')) out.push('+' + l);
      }
      if (out.length) return out.join('\n');
    }
    const content = src.content ?? src.preview ?? a.content;
    if (typeof content === 'string' && content.length) {
      return content.replace(/\r\n?/g, '\n').split('\n').map(l => '+' + l).join('\n');
    }
    return '';
  }

  function renderDiffView(diffText, stateHolder, maxCollapsedLines) {
    const limit = maxCollapsedLines || 36;
    const raw = String(diffText || '').replace(/\r\n?/g, '\n');
    const allLines = raw.split('\n');
    if (allLines.length && allLines[allLines.length - 1] === '') {
      allLines.pop();
    }
    if (!allLines.length) {
      return el('div', { class: 'diff-empty' }, '（无内容差异）');
    }

    const wrap = el('div', { class: 'diff-view-wrap' });
    const pre = el('div', { class: 'diff-view', role: 'region', 'aria-label': '文件差异对比' });
    const isLong = allLines.length > limit;
    let expanded = Boolean(stateHolder && stateHolder.diffExpanded);

    function renderLines() {
      const shown = isLong && !expanded ? allLines.slice(0, limit) : allLines;
      const frag = document.createDocumentFragment();
      for (const line of shown) {
        let cls = 'diff-line ctx';
        if (line.startsWith('@@')) cls = 'diff-line hunk';
        else if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ')) cls = 'diff-line meta';
        else if (line.startsWith('+')) cls = 'diff-line add';
        else if (line.startsWith('-')) cls = 'diff-line del';
        frag.appendChild(el('div', { class: cls }, line || ' '));
      }
      pre.replaceChildren(frag);
      if (toggleBtn) {
        toggleBtn.textContent = expanded
          ? '收起差异'
          : `展开全部差异（共 ${allLines.length} 行）`;
      }
    }

    let toggleBtn = null;
    if (isLong) {
      toggleBtn = el('button', {
        type: 'button',
        class: 'diff-expand-btn',
        onclick: () => {
          expanded = !expanded;
          if (stateHolder && typeof stateHolder === 'object') {
            stateHolder.diffExpanded = expanded;
          }
          renderLines();
        }
      });
    }

    renderLines();
    wrap.appendChild(pre);
    if (toggleBtn) wrap.appendChild(toggleBtn);
    return wrap;
  }

  function summarizeArgs(name, args) {
    if (!args || typeof args !== 'object') return '';
    if (name === 'run_powershell' && args.command) {
      return truncateBrief(args.command, 68);
    }
    if ((name === 'read_file' || name === 'write_file' || name === 'edit_file' || name === 'list_dir') && (args.path || args.filePath)) {
      return truncateBrief(args.path || args.filePath, 68);
    }
    if (name === 'glob' && args.pattern) {
      return truncateBrief(args.pattern, 60);
    }
    if (name === 'grep' && args.pattern) {
      return `"${truncateBrief(args.pattern, 38)}"` + (args.path ? ` · ${truncateBrief(args.path, 26)}` : '');
    }
    if (name.startsWith('browser_')) {
      const bits = [];
      if (args.browser) bits.push(formatBrowserName(args.browser));
      if (args.url) bits.push(extractDomain(args.url));
      if (args.element || args.selector || args.ref) bits.push(truncateBrief(args.element || args.selector || args.ref, 32));
      if (args.key) bits.push(`按键 ${args.key}`);
      if (bits.length) return bits.join(' · ');
    }
    const parts = [];
    if (args.orderId) parts.push('#' + args.orderId);
    if (args.envId) parts.push('环境 ' + args.envId);
    if (args.query) parts.push('关键词: ' + args.query);
    if (args.limit != null) parts.push('数量: ' + args.limit);
    if (parts.length) return parts.join(' · ');
    const entries = Object.entries(args).filter(([, v]) => v !== undefined && v !== null && v !== '');
    if (!entries.length) return '';
    return entries.slice(0, 2).map(([k, v]) => `${k}=${truncateBrief(typeof v === 'object' ? JSON.stringify(v) : v, 32)}`).join(' · ');
  }

  function renderCellVal(val, isMissingField) {
    const s = val == null ? '' : String(val);
    if (isMissingField && !s.trim()) {
      return el('span', { class: 'empty-val' }, '（页面无此字段）');
    }
    if (!s.trim()) {
      return el('span', { class: 'empty-val' }, '（空）');
    }
    return s;
  }

  // ---------- compare_order 核对表（一致 / 缺失 / 不一致 / 无法核对） ----------
  function getCompareRowState(r) {
    if (!r || typeof r !== 'object') return 'unchecked';
    if (r.state === 'missing' || r.missing === true) return 'missing';
    if (r.match === true) return 'match';
    if (r.match === false) {
      const dxmText = r.dxm == null ? '' : String(r.dxm).trim();
      if (!dxmText) return 'missing';
      return 'mismatch';
    }
    return 'unchecked';
  }

  function getCompareMetrics(data) {
    if (!data || typeof data !== 'object') return null;
    const orderId = data.orderId || data.order_id || '';
    const found = Boolean(data.found ?? data.dxm?.found);
    const dxmInfo = data.dxmInfo || data.dxm?.packages?.[0] || {};
    const cmp = data.compare || {};
    const rows = Array.isArray(cmp.rows) ? cmp.rows : [];
    const okCount = rows.filter(r => getCompareRowState(r) === 'match').length;
    const rowMissingCount = rows.filter(r => getCompareRowState(r) === 'missing').length;
    const rowMisCount = rows.filter(r => getCompareRowState(r) === 'mismatch').length;
    const rowNaCount = rows.filter(r => getCompareRowState(r) === 'unchecked').length;

    let missingCount;
    let misCount;
    if (rows.length > 0) {
      missingCount = typeof cmp.missingCount === 'number' ? cmp.missingCount : rowMissingCount;
      misCount = typeof cmp.missingCount === 'number' && typeof cmp.mismatchCount === 'number'
        ? cmp.mismatchCount
        : rowMisCount;
    } else {
      missingCount = typeof cmp.missingCount === 'number' ? cmp.missingCount : 0;
      misCount = typeof cmp.mismatchCount === 'number' ? cmp.mismatchCount : 0;
    }
    const naCount = rows.length > 0
      ? rowNaCount
      : (typeof cmp.uncheckedCount === 'number' ? cmp.uncheckedCount : 0);
    const allMatch = typeof cmp.allMatch === 'boolean'
      ? cmp.allMatch
      : (misCount === 0 && missingCount === 0);
    return { orderId, found, dxmInfo, cmp, rows, okCount, missingCount, misCount, naCount, allMatch };
  }

  function renderCompareCard(data) {
    const metrics = getCompareMetrics(data);
    if (!metrics) {
      return el('div', { class: 'tool-error-box' }, '对比结果为空');
    }

    const { orderId, found, dxmInfo, rows, okCount, missingCount, misCount, naCount, allMatch } = metrics;

    if (!found) {
      return el(
        'div',
        { class: 'cmp-card', 'data-compare-order': orderId },
        el('div', { class: 'cmp-head bad' }, `❌ 店小秘未找到订单 ${orderId ? '#' + orderId : ''}`),
        dxmInfo.errorMsg ? el('div', { class: 'cmp-warn' }, '店小秘提示：' + dxmInfo.errorMsg) : null,
        el('div', { class: 'cmp-foot' }, '核对完成；如需修改订单，请发起指令并在确认后执行。')
      );
    }

    let headCls = 'ok';
    let headText = '';
    if (misCount > 0 && missingCount > 0) {
      headCls = 'bad';
      headText = `❌ 订单 #${orderId} 存在 ${misCount} 项不一致、${missingCount} 项缺失` + (naCount ? `（另有 ${naCount} 项无法核对）` : '');
    } else if (misCount > 0) {
      headCls = 'bad';
      headText = `❌ 订单 #${orderId} 存在 ${misCount} 项不一致` + (naCount ? `（另有 ${naCount} 项无法核对）` : '');
    } else if (missingCount > 0) {
      headCls = 'warn';
      headText = `⚠️ 订单 #${orderId} 存在 ${missingCount} 项缺失` + (naCount ? `（另有 ${naCount} 项无法核对）` : '');
    } else if (!allMatch) {
      headCls = 'bad';
      headText = `❌ 订单 #${orderId} 存在核对异常`;
    } else if (naCount > 0) {
      headCls = 'warn';
      headText = `⚠️ 订单 #${orderId} 可核对字段全部一致（${okCount} 项），另有 ${naCount} 项无法核对`;
    } else {
      headCls = 'ok';
      headText = `✅ 订单 #${orderId} 全部 ${okCount} 项字段完全一致`;
    }

    const head = el('div', { class: 'cmp-head ' + headCls }, headText);

    const stats = el(
      'div',
      { class: 'cmp-stats' },
      el('span', { class: 'stat-chip ok' }, `✅ 一致 ${okCount}`),
      el('span', { class: 'stat-chip miss' }, `⚠️ 缺失 ${missingCount}`),
      el('span', { class: 'stat-chip mis' }, `❌ 不一致 ${misCount}`),
      el('span', { class: 'stat-chip na' }, `— 无法核对 ${naCount}`)
    );

    const metaBits = [];
    const dxmStatusLabel = dxmInfo.dxmStatus?.label || dxmInfo.orderStateCn || dxmInfo.orderState;
    if (dxmStatusLabel) {
      metaBits.push(el('span', {}, '状态：', el('strong', {}, dxmStatusLabel)));
    }
    if (dxmInfo.packageNumber) {
      metaBits.push(el('span', {}, '包裹号：', el('strong', {}, dxmInfo.packageNumber)));
    }
    if (dxmInfo.agentProviderName) {
      metaBits.push(el('span', {}, '物流：', el('strong', {}, dxmInfo.agentProviderName)));
    }
    if (dxmInfo.trackingNumber) {
      metaBits.push(el('span', {}, '运单号：', el('strong', {}, dxmInfo.trackingNumber)));
    }
    const metaBar = metaBits.length ? el('div', { class: 'cmp-dxm-meta' }, metaBits) : null;

    const warnBox = dxmInfo.errorMsg
      ? el('div', { class: 'cmp-warn' }, '店小秘异常提示：' + dxmInfo.errorMsg)
      : null;

    const tableWrap = el(
      'div',
      { class: 'cmp-wrap' },
      el(
        'table',
        { class: 'cmp' },
        el(
          'thead',
          {},
          el(
            'tr',
            {},
            el('th', { class: 'c-field' }, '字段'),
            el('th', { class: 'c-etsy' }, 'Etsy（ADS 页面）'),
            el('th', { class: 'c-dxm' }, '店小秘'),
            el('th', { class: 'c-state' }, '对比结果'),
            el('th', { class: 'c-note' }, '说明')
          )
        ),
        el(
          'tbody',
          {},
          rows.map(r => {
            const stateKey = getCompareRowState(r);
            const cls = stateKey === 'match'
              ? 'ok'
              : stateKey === 'missing'
                ? 'miss'
                : stateKey === 'mismatch'
                  ? 'mis'
                  : 'na';
            const stateText = stateKey === 'match'
              ? '✅ 一致'
              : stateKey === 'missing'
                ? '⚠️ 缺失'
                : stateKey === 'mismatch'
                  ? '❌ 不一致'
                  : '— 无法核对';
            const noteText = r.note ? String(r.note).trim() : '';
            return el(
              'tr',
              { class: cls, 'data-state': stateKey },
              el('td', {}, r.field || ''),
              el('td', {}, renderCellVal(r.etsy, false)),
              el('td', {}, renderCellVal(r.dxm, false)),
              el('td', {}, el('span', { class: 'st ' + cls }, stateText)),
              el('td', {}, noteText ? el('span', { class: 'cmp-note' }, noteText) : el('span', { class: 'empty-val' }, '—'))
            );
          })
        )
      )
    );

    const foot = el(
      'div',
      { class: 'cmp-foot' },
      '核对说明：以 ADS 合并列表中的 Etsy 订单卡字段为准，等价格式算一致；✅ 一致 · ⚠️ 缺失（店小秘缺值） · ❌ 不一致（内容不同） · — 无法核对。'
    );

    return el('div', { class: 'cmp-card', 'data-compare-order': orderId }, head, stats, metaBar, warnBox, tableWrap, foot);
  }

  // ---------- etsy_list_orders 紧凑订单列表卡片 ----------
  function renderEtsyOrderListCard(data, options) {
    const orders = Array.isArray(data)
      ? data
      : Array.isArray(data?.orders)
        ? data.orders
        : [];

    if (!orders.length) {
      return el('div', { class: 'cmp-foot' }, '当前 ADS 订单页未读取到订单。');
    }

    const onFillPrompt = options && typeof options.onFillPrompt === 'function' ? options.onFillPrompt : null;

    const head = el(
      'div',
      { class: 'order-list-head' },
      el('span', {}, `Etsy 订单摘要（共 ${orders.length} 笔）`),
      data && !Array.isArray(data) && data.envId
        ? el('span', { class: 'order-tag' }, '环境 ' + data.envId)
        : null
    );

    const rows = orders.map(o => {
      const oid = o.orderId || o.id || '-';
      const buyer = o.buyer || o.buyerName || o.customer || o.shipTo || o.address?.name || '-';
      const total = o.totalText || o.total || o.amount || o.price || '-';
      const tag = o.status || o.group || '';
      const ordered = o.orderedText || o.orderedShort || o.orderedAt || '';

      const itemLines = [];
      if (Array.isArray(o.items) && o.items.length) {
        for (const it of o.items) {
          if (typeof it === 'string') {
            itemLines.push(el('div', { class: 'order-item-line' }, it));
          } else {
            const title = it.title || it.name || it.summary || '';
            const qty = it.qty || it.quantity;
            const sku = it.sku || it.SKU || '';
            const line = el('div', { class: 'order-item-line' },
              title || '（无商品标题）',
              qty ? ` ×${qty}` : '',
              sku ? el('span', { class: 'order-sku' }, `SKU: ${sku}`) : null
            );
            itemLines.push(line);
          }
        }
      } else {
        const text = o.itemSummary || o.title || o.product || '';
        const sku = o.sku || (Array.isArray(o.skus) ? o.skus.join(', ') : '');
        itemLines.push(el('div', { class: 'order-item-line' },
          text || (sku ? '' : '—'),
          sku ? el('span', { class: 'order-sku' }, `SKU: ${sku}`) : null
        ));
      }

      const askBtn = onFillPrompt && oid && oid !== '-'
        ? el(
            'button',
            {
              type: 'button',
              class: 'order-ask-btn',
              title: '填入对话输入框，手动发送以核对此单',
              onclick: () => onFillPrompt(`把订单 #${oid} 去店小秘核对一下`)
            },
            '核对此单'
          )
        : null;

      return el(
        'tr',
        {},
        el(
          'td',
          {},
          el('div', { class: 'order-id-cell' }, '#' + oid),
          tag ? el('span', { class: 'order-tag' }, tag) : null,
          ordered ? el('div', { class: 'cmp-foot' }, ordered) : null
        ),
        el('td', {}, buyer),
        el('td', { class: 'order-amount' }, total),
        el('td', {}, el('div', { class: 'order-items-cell' }, itemLines)),
        onFillPrompt ? el('td', {}, askBtn) : null
      );
    });

    const tableWrap = el(
      'div',
      { class: 'order-list-table-wrap' },
      el(
        'table',
        { class: 'order-list-table' },
        el(
          'thead',
          {},
          el(
            'tr',
            {},
            el('th', {}, '订单号'),
            el('th', {}, '买家'),
            el('th', {}, '金额'),
            el('th', {}, '商品 / SKU'),
            onFillPrompt ? el('th', {}, '快捷提问') : null
          )
        ),
        el('tbody', {}, rows)
      )
    );

    return el('div', { class: 'order-list-card' }, head, tableWrap);
  }

  // ---------- dxm_order_states 紧凑状态小表（按后端分组与细分状态计数筛选） ----------
  const DXM_UNFINISHED_GROUPS = ['待审核', '待处理'];
  const DXM_BASE_GROUPS = ['待审核', '待处理', '仓库'];

  function isDxmStatesData(name, data) {
    return name === 'dxm_order_states' || (data && typeof data === 'object' && data.kind === 'dxm-order-states');
  }

  function getDxmStatusLabel(o) {
    if (!o || typeof o !== 'object') return '';
    if (o.lookupError) return '查询失败';
    if (!o.found) return '未找到';
    if (o.dxmStatus && typeof o.dxmStatus === 'object') {
      if (o.dxmStatus.label) return String(o.dxmStatus.label).trim();
      if (o.dxmStatus.main) {
        return o.dxmStatus.sub
          ? `${o.dxmStatus.main}-${o.dxmStatus.sub}`
          : String(o.dxmStatus.main);
      }
    }
    return String(o.dxmStateCn || o.dxmState || '未知状态').trim();
  }

  function getDxmOrderGroups(o) {
    if (!o || typeof o !== 'object') return [];
    if (Array.isArray(o.groups)) {
      return o.groups.map(g => String(g || '').trim()).filter(Boolean);
    }
    const main = o.dxmStatus && o.dxmStatus.main ? String(o.dxmStatus.main).trim() : '';
    if (main === '待审核' || main === '待处理') return [main];
    if (main === '运单号申请') return ['仓库'];
    const label = getDxmStatusLabel(o);
    if (label === '待审核' || label === '待处理') return [label];
    if (label.startsWith('运单号申请')) return ['仓库'];
    return [];
  }

  function isDxmUnfinishedRow(o) {
    if (!o || typeof o !== 'object') return false;
    if (typeof o.unprocessed === 'boolean') return o.unprocessed;
    return getDxmOrderGroups(o).some(g => DXM_UNFINISHED_GROUPS.includes(g));
  }

  function buildDxmGroupCounts(data, orders) {
    if (Array.isArray(data.groupCounts) && data.groupCounts.length) {
      return data.groupCounts
        .filter(item => item && item.label)
        .map(item => ({ label: String(item.label).trim(), count: Number(item.count || 0) }));
    }
    return DXM_BASE_GROUPS.map(label => ({
      label,
      count: orders.filter(o => getDxmOrderGroups(o).includes(label)).length
    }));
  }

  function isDxmAlertLabel(label) {
    const s = String(label || '');
    return s === '待打单-有异常'
      || s === '已交运-发货失败'
      || s === '查询失败'
      || s.includes('异常')
      || s.includes('发货失败');
  }

  function getDxmStatusParts(o) {
    const raw = getDxmStatusLabel(o);
    if (!raw) return [];
    return raw.split(/\s*\/\s*/).map(s => s.trim()).filter(Boolean);
  }

  function getDxmStatusTone(label, o) {
    const s = String(label || '');
    if (isDxmAlertLabel(s)) return 'alert';
    if (s === '已交运-发货成功' || s === '已交运' || s === '已发货') return 'shipped';
    if (s === '未找到' || s === '已退款' || s === '已搁置') return 'muted';
    if (s === '待审核' || s === '待处理' || (o && isDxmUnfinishedRow(o))) return 'warn';
    if (s === '风控中' || s === '待打单-缺货') return 'warn';
    if (s.startsWith('运单号申请') || s === '仓库' || s === '待打单-有货') return 'info';
    return 'muted';
  }

  function buildDxmStatusCounts(data, orders) {
    const counts = [];
    const seen = new Set();

    if (Array.isArray(data.statusCounts) && data.statusCounts.length) {
      for (const item of data.statusCounts) {
        if (!item || !item.label) continue;
        const label = String(item.label).trim();
        const count = Number(item.count || 0);
        if (!label || count <= 0) continue;
        seen.add(label);
        counts.push({ label, count });
      }
    } else {
      const map = new Map();
      for (const o of orders) {
        const label = getDxmStatusLabel(o);
        if (!label) continue;
        map.set(label, (map.get(label) || 0) + 1);
      }
      for (const label of DXM_STATUS_ORDER) {
        if (map.has(label)) {
          counts.push({ label, count: map.get(label) });
          seen.add(label);
        }
      }
      for (const [label, count] of map.entries()) {
        if (!seen.has(label) && label !== '未找到' && label !== '查询失败') {
          counts.push({ label, count });
          seen.add(label);
        }
      }
    }

    // 补充未找到与查询失败徽章（若不在 statusCounts 中）
    const nf = orders.filter(o => o && !o.found && !o.lookupError).length;
    if (nf > 0 && !seen.has('未找到')) {
      counts.push({ label: '未找到', count: nf });
      seen.add('未找到');
    }
    const err = orders.filter(o => o && Boolean(o.lookupError)).length;
    if (err > 0 && !seen.has('查询失败')) {
      counts.push({ label: '查询失败', count: err });
      seen.add('查询失败');
    }

    return counts;
  }

  function renderDxmOrderStatesCard(data, toolPart) {
    if (!data || typeof data !== 'object') {
      return el('div', { class: 'tool-error-box' }, '订单状态结果为空');
    }

    const orders = Array.isArray(data.orders) ? data.orders : [];
    const total = typeof data.total === 'number' ? data.total : orders.length;
    const checked = typeof data.checked === 'number' ? data.checked : orders.length;
    // 默认仅展示未完成订单（待审核、待处理）；仓库组及其余已处理状态不计入未完成
    const defaultOrders = orders.filter(isDxmUnfinishedRow);
    const unprocessedCount = typeof data.unprocessedCount === 'number'
      ? data.unprocessedCount
      : defaultOrders.length;
    const notFoundCount = typeof data.notFoundCount === 'number'
      ? data.notFoundCount
      : orders.filter(o => o && !o.found && !o.lookupError).length;
    const errorCount = typeof data.errorCount === 'number'
      ? data.errorCount
      : orders.filter(o => o && Boolean(o.lookupError)).length;
    const definition = typeof data.definition === 'string' ? data.definition.trim() : '';

    const groupCounts = buildDxmGroupCounts(data, orders);
    const warehouseCount = groupCounts.find(g => g.label === '仓库')?.count || 0;
    const hasHiddenRows = defaultOrders.length < orders.length;
    const statusCounts = buildDxmStatusCounts(data, orders);

    const defaultShowAll = Boolean(toolPart && toolPart.args && toolPart.args.onlyUnprocessed === false);
    let showAll = (toolPart && typeof toolPart.showAllStates === 'boolean')
      ? toolPart.showAllStates
      : defaultShowAll;
    let activeStatusFilter = (toolPart && typeof toolPart.selectedStatusLabel === 'string')
      ? toolPart.selectedStatusLabel
      : '';

    // 若之前选中的筛选状态已不存在于当前数据则重置
    if (activeStatusFilter && !statusCounts.some(sc => sc.label === activeStatusFilter)) {
      activeStatusFilter = '';
    }

    const card = el('div', {
      class: 'dxm-states-card',
      'data-total': String(total),
      'data-unprocessed': String(unprocessedCount),
      'data-default-count': String(defaultOrders.length)
    });

    const summaryChips = [];
    for (const grp of groupCounts) {
      const chipCls = DXM_UNFINISHED_GROUPS.includes(grp.label)
        ? (grp.count > 0 ? 'warn' : 'na')
        : (grp.count > 0 ? 'done' : 'na');
      summaryChips.push(
        el('span', { class: `dxm-mini-chip ${chipCls}`, 'data-group-chip': grp.label }, `${grp.label} ${grp.count}`)
      );
    }
    if (notFoundCount > 0) {
      summaryChips.push(el('span', { class: 'dxm-mini-chip na' }, `未找到 ${notFoundCount}`));
    }
    if (errorCount > 0) {
      summaryChips.push(el('span', { class: 'dxm-mini-chip bad' }, `查询失败 ${errorCount}`));
    }
    if (checked !== total) {
      summaryChips.push(el('span', { class: 'dxm-mini-chip na' }, `已查 ${checked}/${total}`));
    }

    const titleEl = el(
      'div',
      { class: 'dxm-states-title-group' },
      el(
        'span',
        { class: 'dxm-states-title' + (unprocessedCount > 0 ? ' has-unprocessed' : '') },
        `未完成 ${unprocessedCount} / 共 ${total} 单`
      ),
      summaryChips.length ? el('div', { class: 'dxm-states-chips' }, summaryChips) : null
    );

    const tbody = el('tbody');
    const filterButtons = new Map();
    let toggleBtn = null;

    function buildRowEl(o) {
      const oid = o.orderId || o.id || '-';
      const label = getDxmStatusLabel(o);
      const tone = getDxmStatusTone(label, o);
      const groups = getDxmOrderGroups(o);
      const isUnfinished = isDxmUnfinishedRow(o);
      const fullErr = String(o.lookupError || o.errorMsg || '').trim();
      const hoverInfo = [
        o.buyer ? `买家：${o.buyer}` : '',
        o.packageNumber ? `包裹：${o.packageNumber}` : '',
        o.logistics ? `物流：${o.logistics}` : ''
      ].filter(Boolean).join(' · ');

      let rowCls = 'dxm-row-normal';
      let rowKind = 'other';
      if (o.lookupError) {
        rowCls = 'dxm-row-error';
        rowKind = 'error';
      } else if (!o.found) {
        rowCls = 'dxm-row-notfound';
        rowKind = 'notfound';
      } else if (isUnfinished) {
        rowCls = 'dxm-row-unprocessed';
        rowKind = 'unprocessed';
      } else if (tone === 'alert') {
        rowCls = 'dxm-row-error';
        rowKind = 'alert';
      } else if (groups.includes('仓库')) {
        rowCls = 'dxm-row-done';
        rowKind = 'warehouse';
      } else if (tone === 'shipped') {
        rowCls = 'dxm-row-done';
        rowKind = 'shipped';
      }

      const stateNode = el('span', {
        class: `dxm-st-badge tone-${tone}`,
        title: label
      }, label);

      const amountText = o.etsyTotal != null && String(o.etsyTotal).trim()
        ? String(o.etsyTotal).trim()
        : '';

      return el(
        'tr',
        {
          class: rowCls,
          'data-row-kind': rowKind,
          'data-status-label': label,
          'data-order-id': oid
        },
        el('td', { title: hoverInfo || undefined }, el('span', { class: 'order-id-cell' }, '#' + oid)),
        el('td', { class: 'order-amount' }, amountText || el('span', { class: 'empty-val' }, '—')),
        el('td', {}, stateNode),
        el(
          'td',
          { class: 'dxm-err-cell' },
          fullErr
            ? el('span', { class: 'dxm-err-brief', title: fullErr }, truncateBrief(fullErr, 20))
            : el('span', { class: 'empty-val' }, '—')
        )
      );
    }

    function syncTableBody() {
      let visible;
      if (activeStatusFilter) {
        visible = orders.filter(o => getDxmStatusLabel(o) === activeStatusFilter || getDxmStatusParts(o).includes(activeStatusFilter));
      } else {
        visible = showAll || !hasHiddenRows ? orders : defaultOrders;
      }

      card.setAttribute('data-showing-all', String(!activeStatusFilter && (showAll || !hasHiddenRows)));
      card.setAttribute('data-active-status', activeStatusFilter);

      for (const [label, btn] of filterButtons.entries()) {
        const isActive = label === activeStatusFilter;
        btn.classList.toggle('is-active', isActive);
        btn.setAttribute('aria-pressed', String(isActive));
      }

      if (!visible.length) {
        const emptyMsg = activeStatusFilter
          ? `当前没有状态为「${activeStatusFilter}」的订单。`
          : hasHiddenRows
            ? (warehouseCount > 0
              ? `当前没有未完成订单（待审核 0、待处理 0；共 ${total} 单，其中仓库 ${warehouseCount} 单已视为完成），可点击「显示全部 ${total} 单」或上方状态徽章查看明细。`
              : `当前没有未完成订单（待审核 0、待处理 0；共 ${total} 单），可点击「显示全部 ${total} 单」或上方状态徽章查看明细。`)
            : '当前未查询到订单记录。';
        tbody.replaceChildren(
          el(
            'tr',
            { class: 'dxm-row-empty' },
            el('td', { colspan: '4' }, emptyMsg)
          )
        );
      } else {
        tbody.replaceChildren(...visible.map(buildRowEl));
      }

      if (toggleBtn) {
        if (activeStatusFilter) {
          toggleBtn.textContent = `显示全部 ${total} 单`;
          toggleBtn.setAttribute('aria-pressed', 'false');
        } else {
          toggleBtn.textContent = showAll
            ? `仅看未完成（${defaultOrders.length} 单）`
            : `显示全部 ${total} 单`;
          toggleBtn.setAttribute('aria-pressed', String(showAll));
        }
      }
    }

    if (hasHiddenRows || statusCounts.length > 1) {
      toggleBtn = el(
        'button',
        {
          type: 'button',
          class: 'dxm-states-toggle',
          'data-action': 'toggle-all-states',
          'aria-pressed': String(showAll),
          onclick: () => {
            if (activeStatusFilter) {
              activeStatusFilter = '';
              showAll = true;
            } else {
              showAll = !showAll;
            }
            if (toolPart && typeof toolPart === 'object') {
              toolPart.showAllStates = showAll;
              toolPart.selectedStatusLabel = activeStatusFilter;
            }
            syncTableBody();
          }
        },
        showAll ? `仅看未完成（${defaultOrders.length} 单）` : `显示全部 ${total} 单`
      );
    }

    const headRow = el('div', { class: 'dxm-states-head-row' }, titleEl, toggleBtn);
    const defEl = definition ? el('div', { class: 'dxm-states-def' }, definition) : null;

    let filterBar = null;
    if (statusCounts.length) {
      filterBar = el('div', { class: 'dxm-status-filters', role: 'group', 'aria-label': '按店小秘状态筛选' });
      for (const sc of statusCounts) {
        const tone = getDxmStatusTone(sc.label);
        const btn = el(
          'button',
          {
            type: 'button',
            class: `dxm-status-pill tone-${tone}` + (activeStatusFilter === sc.label ? ' is-active' : ''),
            'data-status-filter': sc.label,
            'aria-pressed': String(activeStatusFilter === sc.label),
            title: `点击只看「${sc.label}」的订单，再次点击取消筛选`,
            onclick: () => {
              activeStatusFilter = activeStatusFilter === sc.label ? '' : sc.label;
              if (toolPart && typeof toolPart === 'object') {
                toolPart.selectedStatusLabel = activeStatusFilter;
              }
              syncTableBody();
            }
          },
          el('span', { class: 'dxm-pill-label' }, sc.label),
          el('span', { class: 'dxm-pill-count' }, String(sc.count))
        );
        filterButtons.set(sc.label, btn);
        filterBar.appendChild(btn);
      }
    }

    syncTableBody();

    const tableWrap = el(
      'div',
      { class: 'dxm-states-table-wrap' },
      el(
        'table',
        { class: 'dxm-states-table' },
        el(
          'thead',
          {},
          el(
            'tr',
            {},
            el('th', { class: 'c-oid' }, '订单号'),
            el('th', { class: 'c-amt' }, '金额'),
            el('th', { class: 'c-dxm-st' }, '店小秘状态'),
            el('th', { class: 'c-err' }, '报错')
          )
        ),
        tbody
      )
    );

    card.appendChild(headRow);
    if (filterBar) card.appendChild(filterBar);
    if (defEl) card.appendChild(defEl);
    card.appendChild(tableWrap);
    return card;
  }

  // ---------- 权限确认卡片 (permission-request / permission-decided) ----------
  function resolvePermissionShop(permPart, detail, options) {
    const resolver = options && typeof options.resolveShop === 'function' ? options.resolveShop : null;
    const rawDetailShop = detail.displayName || detail.shopName || detail['店铺'] || detail.shop || '';
    const candidate = permPart.shop || (rawDetailShop ? {
      displayName: typeof detail.displayName === 'string' ? detail.displayName : '',
      shopName: typeof detail.shopName === 'string' ? detail.shopName : (typeof detail['店铺'] === 'string' ? detail['店铺'] : ''),
      envId: typeof detail.envId === 'string' ? detail.envId : ''
    } : null) || (options && options.shop ? options.shop : null);

    let resolved = null;
    if (resolver && candidate) {
      resolved = resolver(candidate);
    } else if (candidate && typeof candidate === 'object') {
      const shopName = String(candidate.shopName || candidate.etsyName || candidate.name || '').trim();
      const displayName = String(candidate.displayName || shopName || '').trim();
      if (displayName || shopName) resolved = { displayName: displayName || shopName, shopName: shopName || displayName };
    } else if (typeof rawDetailShop === 'string' && rawDetailShop.trim()) {
      resolved = resolver ? resolver(rawDetailShop.trim()) : { displayName: rawDetailShop.trim(), shopName: rawDetailShop.trim() };
    }

    if (!resolved) return null;
    const primary = String(resolved.displayName || resolved.shopName || '').trim();
    if (!primary) return null;
    const rawEtsy = String(resolved.shopName || '').trim();
    const etsy = rawEtsy && rawEtsy.toLowerCase() !== primary.toLowerCase() ? rawEtsy : '';
    return { primary, etsy };
  }

  function formatPermissionSummaryWithShop(summary, shopMeta) {
    const text = String(summary || '');
    if (!text || !shopMeta || !shopMeta.etsy || !shopMeta.primary) return text;
    if (text.includes(shopMeta.primary)) return text;
    const escaped = shopMeta.etsy.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let out = text.replace(new RegExp(`^${escaped}(\\s*[·:：])`, 'i'), `${shopMeta.primary}$1`);
    out = out.replace(new RegExp(`「${escaped}」`, 'gi'), `「${shopMeta.primary}」`);
    return out;
  }

  function renderPermissionCard(permPart, options) {
    const category = permPart.category || 'shell';
    const catMeta = PERM_CATEGORY_META[category] || { label: '操作确认', icon: '!' };
    const status = permPart.status || 'pending'; // pending | allowed | denied | timeout | aborted
    const isPending = status === 'pending';
    const isAuto = Boolean(permPart.autoDecided) && !isPending;
    const detail = permPart.detail && typeof permPart.detail === 'object' ? permPart.detail : {};
    const suggestedRule = typeof detail.suggestedRule === 'string' ? detail.suggestedRule.trim() : '';
    const toolName = permPart.tool || '';
    const toolAlias = TOOL_LABELS[toolName] || toolName;
    const onDecide = options && typeof options.onDecide === 'function' ? options.onDecide : null;
    const byLabel = formatPermissionBy(permPart.by, permPart.chosenAction, status);
    const shopMeta = resolvePermissionShop(permPart, detail, options);
    const summaryText = formatPermissionSummaryWithShop(permPart.summary, shopMeta);

    const shopPill = shopMeta
      ? el(
          'span',
          {
            class: 'perm-shop-pill',
            title: shopMeta.etsy ? `店铺：${shopMeta.primary} · Etsy：${shopMeta.etsy}` : `店铺：${shopMeta.primary}`
          },
          el('span', { class: 'perm-shop-primary' }, shopMeta.primary),
          shopMeta.etsy ? el('span', { class: 'perm-shop-etsy' }, shopMeta.etsy) : null
        )
      : null;

    let statusPillText = '等待你的确认';
    let statusPillCls = 'pending';
    if (status === 'allowed') {
      statusPillText = permPart.chosenAction === 'allow-always' ? '✓ 已总是允许' : '✓ 已允许';
      statusPillCls = 'allowed';
    } else if (status === 'timeout') {
      statusPillText = '⏱ 超时自动拒绝';
      statusPillCls = 'timeout';
    } else if (status === 'aborted') {
      statusPillText = '■ 已停止并拒绝';
      statusPillCls = 'denied';
    } else if (status === 'denied') {
      statusPillText = '✕ 已拒绝';
      statusPillCls = 'denied';
    }

    const card = el('div', {
      class: `perm-card cat-${category} ${isPending ? 'is-pending' : 'is-decided'}${isAuto ? ' is-auto' : ''} status-${status}`,
      'data-request-id': permPart.requestId || '',
      'data-perm-category': category,
      'data-perm-status': status,
      'data-perm-by': permPart.by || ''
    });

    if (isAuto) {
      const reasonClean = permPart.reason && permPart.reason !== byLabel ? permPart.reason : '';
      const infoParts = [
        el('span', { class: `perm-status-pill ${statusPillCls}` }, statusPillText),
        shopPill,
        toolAlias ? el('span', { class: 'perm-tool-name' }, toolAlias) : null,
        byLabel ? el('span', { class: 'perm-by-badge' }, byLabel) : null,
        reasonClean ? el('span', { class: 'perm-auto-reason' }, reasonClean) : null
      ];
      card.appendChild(el('div', { class: 'perm-auto-row' }, infoParts));
      return card;
    }

    const head = el(
      'div',
      { class: 'perm-card-head' },
      el(
        'div',
        { class: 'perm-card-title-row' },
        el('span', { class: 'perm-cat-badge' }, `${catMeta.icon} ${catMeta.label}`),
        shopPill,
        toolAlias ? el('span', { class: 'perm-tool-name' }, toolAlias) : null,
        toolName && toolName !== toolAlias ? el('span', { class: 'tool-tech-name' }, toolName) : null
      ),
      el(
        'div',
        { class: 'perm-head-right' },
        !isPending && byLabel ? el('span', { class: 'perm-by-badge' }, byLabel) : null,
        el('span', { class: `perm-status-pill ${statusPillCls}` }, statusPillText)
      )
    );

    const summaryEl = summaryText
      ? el('div', { class: 'perm-summary' }, summaryText)
      : null;

    const detailBox = el('div', { class: 'perm-detail' });

    if (shopMeta) {
      detailBox.appendChild(
        el('div', { class: 'perm-kv-row' },
          el('span', { class: 'perm-k' }, '所属店铺'),
          el('span', { class: 'perm-v perm-shop-val' },
            el('span', { class: 'perm-shop-primary' }, shopMeta.primary),
            shopMeta.etsy ? el('span', { class: 'perm-shop-etsy' }, shopMeta.etsy) : null
          )
        )
      );
    }

    if (category === 'shell') {
      const cmd = detail.command || '';
      const cwd = detail.cwd || '';
      if (cwd) {
        detailBox.appendChild(
          el('div', { class: 'perm-kv-row' },
            el('span', { class: 'perm-k' }, '工作目录'),
            el('code', { class: 'perm-v mono' }, cwd)
          )
        );
      }
      if (cmd) {
        detailBox.appendChild(
          el('pre', { class: 'perm-shell-cmd' }, '$ ' + cmd)
        );
      }
    } else if (category === 'file') {
      const filePath = detail.path || detail.filePath || '';
      if (filePath) {
        detailBox.appendChild(
          el('div', { class: 'perm-kv-row' },
            el('span', { class: 'perm-k' }, '文件路径'),
            renderPathNode(filePath, options, 'perm-v mono')
          )
        );
      }
      const diffText = buildSyntheticDiff(detail);
      if (diffText) {
        const stats = countDiffStats(diffText);
        detailBox.appendChild(
          el('div', { class: 'perm-diff-bar' },
            el('span', {}, '变更预览'),
            el('span', { class: 'diff-stat-add' }, `+${stats.added}`),
            el('span', { class: 'diff-stat-del' }, `-${stats.removed}`)
          )
        );
        detailBox.appendChild(renderDiffView(diffText, permPart, 24));
      }
    } else if (category === 'browser') {
      const browserLabel = formatBrowserName(detail.browser);
      const pageTitle = detail.title || '';
      const pageUrl = detail.url || '';
      const domain = extractDomain(pageUrl);
      const elementText = detail.element || detail.selector || '';
      const inputValue = detail.value !== undefined && detail.value !== null && String(detail.value) !== ''
        ? String(detail.value)
        : (detail.text !== undefined && String(detail.text) !== '' ? String(detail.text) : '');

      if (browserLabel) {
        detailBox.appendChild(
          el('div', { class: 'perm-kv-row' },
            el('span', { class: 'perm-k' }, '浏览器'),
            el('span', { class: 'perm-v strong' }, browserLabel)
          )
        );
      }
      if (pageTitle || pageUrl) {
        const pageVal = el('div', { class: 'perm-v perm-page-val' },
          pageTitle ? el('span', { class: 'perm-page-title' }, pageTitle) : null,
          domain ? el('span', { class: 'perm-domain-chip', title: pageUrl }, domain) : null
        );
        detailBox.appendChild(
          el('div', { class: 'perm-kv-row' },
            el('span', { class: 'perm-k' }, '网页'),
            pageVal
          )
        );
        if (pageUrl && pageUrl !== domain) {
          detailBox.appendChild(
            el('div', { class: 'perm-url-full mono', title: pageUrl }, pageUrl)
          );
        }
      }
      if (elementText) {
        detailBox.appendChild(
          el('div', { class: 'perm-kv-row' },
            el('span', { class: 'perm-k' }, '目标元素'),
            el('span', { class: 'perm-v perm-element-chip' }, elementText)
          )
        );
      }
      if (inputValue) {
        detailBox.appendChild(
          el('div', { class: 'perm-kv-row' },
            el('span', { class: 'perm-k' }, '输入内容'),
            el('code', { class: 'perm-v mono' }, inputValue)
          )
        );
      }
      const skipBrowserKeys = new Set(['suggestedRule', 'browser', 'title', 'url', 'element', 'selector', 'value', 'text', '店铺', 'shop', 'shopName', 'displayName']);
      for (const [k, v] of Object.entries(detail)) {
        if (skipBrowserKeys.has(k) || v === undefined || v === null || v === '') continue;
        detailBox.appendChild(
          el('div', { class: 'perm-kv-row' },
            el('span', { class: 'perm-k' }, k),
            el('code', { class: 'perm-v mono' }, typeof v === 'object' ? safeJson(v) : String(v))
          )
        );
      }
    } else {
      const skipGenericKeys = new Set(['suggestedRule', '店铺', 'shop', 'shopName', 'displayName']);
      const entries = Object.entries(detail).filter(([k, v]) => !skipGenericKeys.has(k) && v !== undefined && v !== null && v !== '');
      for (const [k, v] of entries) {
        detailBox.appendChild(
          el('div', { class: 'perm-kv-row' },
            el('span', { class: 'perm-k' }, k),
            el('code', { class: 'perm-v mono' }, typeof v === 'object' ? safeJson(v) : String(v))
          )
        );
      }
    }

    card.appendChild(head);
    if (summaryEl) card.appendChild(summaryEl);
    if (detailBox.childNodes.length) card.appendChild(detailBox);

    if (isPending) {
      const submitting = Boolean(permPart.submitting);
      const allowBtn = el('button', {
        type: 'button',
        class: 'perm-btn perm-btn-allow',
        'data-action': 'allow',
        disabled: submitting,
        onclick: () => {
          if (onDecide) onDecide(permPart.requestId, 'allow');
        }
      }, submitting && permPart.submitting === 'allow' ? '提交中…' : '允许一次');

      const allowAlwaysBtn = suggestedRule
        ? el('button', {
            type: 'button',
            class: 'perm-btn perm-btn-always',
            'data-action': 'allow-always',
            'data-suggested-rule': suggestedRule,
            title: `将 ${suggestedRule} 添加到允许规则，以后匹配该规则自动允许`,
            disabled: submitting,
            onclick: () => {
              if (onDecide) onDecide(permPart.requestId, 'allow-always');
            }
          },
          el('span', { class: 'perm-btn-main' }, submitting && permPart.submitting === 'allow-always' ? '保存中…' : '总是允许'),
          el('span', { class: 'perm-btn-rule mono' }, suggestedRule)
        )
        : null;

      const denyBtn = el('button', {
        type: 'button',
        class: 'perm-btn perm-btn-deny',
        'data-action': 'deny',
        disabled: submitting,
        onclick: () => {
          if (onDecide) onDecide(permPart.requestId, 'deny');
        }
      }, submitting && permPart.submitting === 'deny' ? '提交中…' : '拒绝');

      card.appendChild(
        el('div', { class: 'perm-actions' },
          allowBtn,
          allowAlwaysBtn,
          denyBtn,
          el('span', { class: 'perm-actions-hint' }, suggestedRule
            ? '「总是允许」会将该规则写入权限设置；拒绝不会中断对话'
            : '此操作需单次确认，拒绝不会中断对话')
        )
      );
    } else {
      const details = [];
      if (byLabel) details.push(byLabel);
      if (permPart.reason && permPart.reason !== byLabel && !byLabel.includes(permPart.reason)) {
        details.push(permPart.reason);
      }
      const suffix = details.length ? `（${details.join(' · ')}）` : '';
      const savedRuleTag = status === 'allowed' && permPart.chosenAction === 'allow-always' && suggestedRule
        ? el('code', { class: 'perm-saved-rule mono' }, suggestedRule)
        : null;
      card.appendChild(
        el('div', { class: 'perm-result-bar' },
          el('span', {}, `${statusPillText}${suffix}`),
          savedRuleTag
        )
      );
    }

    return card;
  }

  // ---------- run_powershell 终端卡片（支持流式 tool-progress + 长输出折叠） ----------
  function renderPowershellCard(toolPart) {
    const data = toolPart.data && typeof toolPart.data === 'object' ? toolPart.data : {};
    const args = toolPart.args && typeof toolPart.args === 'object' ? toolPart.args : {};
    const cmd = data.command || args.command || '';
    const cwd = data.cwd || args.cwd || '';
    const exitCode = typeof data.exitCode === 'number'
      ? data.exitCode
      : (typeof data.code === 'number' ? data.code : null);
    const durationMs = typeof data.durationMs === 'number' ? data.durationMs : null;

    const stdoutText = typeof data.stdout === 'string'
      ? data.stdout
      : (typeof data.output === 'string' ? data.output : '');
    const stderrText = typeof data.stderr === 'string' ? data.stderr : '';
    const liveText = typeof toolPart.liveOutput === 'string' ? toolPart.liveOutput : '';
    const mainOutput = toolPart.status === 'running'
      ? liveText
      : (stdoutText || liveText);

    const card = el('div', { class: 'term-card' });

    const metaItems = [];
    if (cwd) {
      metaItems.push(el('span', { class: 'term-cwd', title: cwd }, cwd));
    }
    if (exitCode !== null) {
      metaItems.push(el('span', {
        class: 'term-exit-pill ' + (exitCode === 0 ? 'ok' : 'bad')
      }, `exit ${exitCode}`));
    } else if (toolPart.status === 'running') {
      metaItems.push(el('span', { class: 'term-exit-pill running' }, '运行中…'));
    }
    if (durationMs !== null) {
      metaItems.push(el('span', { class: 'term-dur' }, durationMs >= 1000 ? `${(durationMs / 1000).toFixed(1)}s` : `${durationMs}ms`));
    }

    if (metaItems.length) {
      card.appendChild(el('div', { class: 'term-meta-bar' }, metaItems));
    }

    if (cmd) {
      card.appendChild(el('pre', { class: 'term-cmd' }, '$ ' + cmd));
    }

    const lines = mainOutput ? mainOutput.replace(/\r\n?/g, '\n').split('\n') : [];
    const isLong = toolPart.status !== 'running' && (lines.length > 12 || mainOutput.length > 1200);
    let expanded = Boolean(toolPart.outputExpanded);

    const outPre = el('pre', {
      class: 'term-output' + (isLong && !expanded ? ' is-collapsed' : ''),
      'data-term-live': toolPart.callId || ''
    }, mainOutput || (toolPart.status === 'running' ? '等待命令输出…' : '（无标准输出）'));

    card.appendChild(outPre);

    if (isLong) {
      const toggleBtn = el('button', {
        type: 'button',
        class: 'term-expand-btn',
        onclick: () => {
          expanded = !expanded;
          toolPart.outputExpanded = expanded;
          outPre.classList.toggle('is-collapsed', !expanded);
          toggleBtn.textContent = expanded ? '收起输出' : `展开全部输出（共 ${lines.length} 行）`;
        }
      }, expanded ? '收起输出' : `展开全部输出（共 ${lines.length} 行）`);
      card.appendChild(toggleBtn);
    }

    if (stderrText.trim()) {
      card.appendChild(el('div', { class: 'tool-section-label term-err-label' }, '标准错误 (stderr)'));
      card.appendChild(el('pre', { class: 'term-stderr' }, stderrText));
    }

    return card;
  }

  // ---------- write_file / edit_file 红绿 diff 卡片 ----------
  function renderFileDiffCard(name, toolPart, options) {
    const data = toolPart.data && typeof toolPart.data === 'object' ? toolPart.data : {};
    const args = toolPart.args && typeof toolPart.args === 'object' ? toolPart.args : {};
    const filePath = data.path || data.filePath || args.path || args.filePath || '';
    const diffText = buildSyntheticDiff(data, args);
    const stats = diffText ? countDiffStats(diffText) : { added: 0, removed: 0 };
    const opTag = data.created ? '新建文件' : (name === 'write_file' ? '写入文件' : '编辑文件');

    const head = el(
      'div',
      { class: 'diff-card-head' },
      el('span', { class: 'diff-op-badge' }, opTag),
      renderPathNode(filePath, options, 'diff-path'),
      renderRevealMiniBtn(filePath, options),
      diffText
        ? el('div', { class: 'diff-stats' },
            el('span', { class: 'diff-stat-add' }, `+${stats.added}`),
            el('span', { class: 'diff-stat-del' }, `-${stats.removed}`)
          )
        : (data.bytes != null ? el('span', { class: 'diff-bytes' }, formatBytes(data.bytes)) : null)
    );

    const card = el('div', { class: 'diff-card' }, head);
    if (diffText) {
      card.appendChild(renderDiffView(diffText, toolPart, 40));
    } else if (data.message || data.summary) {
      card.appendChild(el('div', { class: 'diff-empty' }, String(data.message || data.summary)));
    }
    return card;
  }

  // ---------- read_file / list_dir / glob / grep 紧凑信息卡片 ----------
  function renderReadFileCard(toolPart, options) {
    const data = toolPart.data && typeof toolPart.data === 'object' ? toolPart.data : { content: toolPart.data };
    const args = toolPart.args && typeof toolPart.args === 'object' ? toolPart.args : {};
    const filePath = data.path || args.path || '';
    const content = typeof data.content === 'string'
      ? data.content
      : (typeof data.text === 'string' ? data.text : '');
    const lines = content ? content.replace(/\r\n?/g, '\n').split('\n') : [];
    const totalLines = typeof data.totalLines === 'number' ? data.totalLines : lines.length;
    const startLine = typeof data.startLine === 'number' ? data.startLine : (typeof args.offset === 'number' ? args.offset : 1);

    const card = el('div', { class: 'compact-tool-card' });
    card.appendChild(
      el('div', { class: 'compact-card-bar' },
        renderPathNode(filePath, options, 'compact-path', filePath || '文件'),
        el('div', { class: 'compact-bar-right' },
          renderRevealMiniBtn(filePath, options),
          el('span', { class: 'compact-meta' }, `${totalLines} 行` + (data.truncated ? '（已截断）' : ''))
        )
      )
    );
    if (content) {
      const numbered = lines.slice(0, 120).map((l, idx) => `${String(startLine + idx).padStart(4, ' ')} │ ${l}`).join('\n');
      card.appendChild(el('pre', { class: 'compact-code-pre' }, numbered + (lines.length > 120 ? `\n… 其余 ${lines.length - 120} 行已省略` : '')));
    } else {
      card.appendChild(el('div', { class: 'diff-empty' }, '（空文件）'));
    }
    return card;
  }

  function renderListDirCard(toolPart, options) {
    const data = toolPart.data;
    const args = toolPart.args && typeof toolPart.args === 'object' ? toolPart.args : {};
    const entries = Array.isArray(data)
      ? data
      : Array.isArray(data?.entries)
        ? data.entries
        : Array.isArray(data?.items)
          ? data.items
          : [];
    const dirPath = (!Array.isArray(data) && data?.path) || args.path || '.';

    const card = el('div', { class: 'compact-tool-card' });
    card.appendChild(
      el('div', { class: 'compact-card-bar' },
        renderPathNode(dirPath, options, 'compact-path', dirPath),
        el('div', { class: 'compact-bar-right' },
          renderRevealMiniBtn(dirPath, options),
          el('span', { class: 'compact-meta' }, `共 ${entries.length} 项`)
        )
      )
    );

    if (!entries.length) {
      card.appendChild(el('div', { class: 'diff-empty' }, '（空目录）'));
      return card;
    }

    const list = el('div', { class: 'compact-list' });
    for (const item of entries.slice(0, 80)) {
      if (typeof item === 'string') {
        const isDir = item.endsWith('/') || item.endsWith('\\');
        const fullItem = joinDisplayPath(dirPath, item);
        list.appendChild(
          el('div', { class: 'compact-list-row' },
            el('span', { class: 'compact-icon' }, isDir ? '📁' : '📄'),
            renderPathNode(fullItem, options, 'compact-name mono', item)
          )
        );
      } else if (item && typeof item === 'object') {
        const isDir = item.type === 'dir' || item.type === 'directory' || item.isDirectory || item.isDir;
        const sizeStr = !isDir && item.size != null ? formatBytes(item.size) : '';
        const nameText = item.name || item.path || '';
        const fullItem = item.path ? item.path : joinDisplayPath(dirPath, nameText);
        list.appendChild(
          el('div', { class: 'compact-list-row' },
            el('span', { class: 'compact-icon' }, isDir ? '📁' : '📄'),
            renderPathNode(fullItem, options, 'compact-name mono', nameText),
            sizeStr ? el('span', { class: 'compact-right' }, sizeStr) : null
          )
        );
      }
    }
    if (entries.length > 80) {
      list.appendChild(el('div', { class: 'compact-more' }, `… 另有 ${entries.length - 80} 项未展开`));
    }
    card.appendChild(list);
    return card;
  }

  function renderGlobCard(toolPart, options) {
    const data = toolPart.data;
    const args = toolPart.args && typeof toolPart.args === 'object' ? toolPart.args : {};
    const files = Array.isArray(data)
      ? data
      : Array.isArray(data?.files)
        ? data.files
        : Array.isArray(data?.matches)
          ? data.matches
          : [];
    const basePath = (!Array.isArray(data) && data?.path) || args.path || '';
    const pattern = (!Array.isArray(data) && data?.pattern) || args.pattern || '';

    const card = el('div', { class: 'compact-tool-card' });
    card.appendChild(
      el('div', { class: 'compact-card-bar' },
        el('code', { class: 'compact-path' }, pattern || '文件搜索'),
        el('span', { class: 'compact-meta' }, `${files.length} 个匹配`)
      )
    );
    if (!files.length) {
      card.appendChild(el('div', { class: 'diff-empty' }, '未找到匹配文件'));
      return card;
    }
    const list = el('div', { class: 'compact-list' });
    for (const f of files.slice(0, 80)) {
      const p = typeof f === 'string' ? f : (f?.path || f?.name || safeJson(f));
      const fullPath = joinDisplayPath(basePath, p);
      list.appendChild(
        el('div', { class: 'compact-list-row' },
          el('span', { class: 'compact-icon' }, '📄'),
          renderPathNode(fullPath, options, 'compact-name mono', p)
        )
      );
    }
    if (files.length > 80) {
      list.appendChild(el('div', { class: 'compact-more' }, `… 另有 ${files.length - 80} 个文件`));
    }
    card.appendChild(list);
    return card;
  }

  function renderGrepCard(toolPart, options) {
    const data = toolPart.data;
    const args = toolPart.args && typeof toolPart.args === 'object' ? toolPart.args : {};
    const matches = Array.isArray(data)
      ? data
      : Array.isArray(data?.matches)
        ? data.matches
        : Array.isArray(data?.results)
          ? data.results
          : [];
    const basePath = (!Array.isArray(data) && data?.path) || args.path || '';
    const pattern = (!Array.isArray(data) && data?.pattern) || args.pattern || '';

    const card = el('div', { class: 'compact-tool-card' });
    card.appendChild(
      el('div', { class: 'compact-card-bar' },
        el('code', { class: 'compact-path' }, pattern ? `/${pattern}/` : '内容搜索'),
        el('span', { class: 'compact-meta' }, `${matches.length} 处匹配`)
      )
    );
    if (!matches.length) {
      card.appendChild(el('div', { class: 'diff-empty' }, '未找到匹配内容'));
      return card;
    }
    const list = el('div', { class: 'compact-list' });
    for (const m of matches.slice(0, 60)) {
      if (typeof m === 'string') {
        list.appendChild(el('div', { class: 'compact-list-row mono' }, m));
      } else if (m && typeof m === 'object') {
        const relFile = m.file || m.path || '';
        const loc = relFile + (m.line != null ? `:${m.line}` : '');
        const fullFile = relFile ? joinDisplayPath(basePath, relFile) : '';
        const text = String(m.text || m.content || m.lineText || '').trim();
        list.appendChild(
          el('div', { class: 'compact-grep-row' },
            loc ? renderPathNode(fullFile, options, 'compact-grep-loc mono', loc) : null,
            el('span', { class: 'compact-grep-text mono' }, truncateBrief(text, 140))
          )
        );
      }
    }
    if (matches.length > 60) {
      list.appendChild(el('div', { class: 'compact-more' }, `… 另有 ${matches.length - 60} 处匹配`));
    }
    card.appendChild(list);
    return card;
  }

  // ---------- 图片预览卡片（点击放大） ----------
  const isImagePreviewTool = (name) => name === 'browser_screenshot' || name === 'generate_attachment_image';

  function renderImagePreviewCard(toolPart, options) {
    const generated = toolPart.name === 'generate_attachment_image';
    const label = generated ? '生成图片' : '网页截图';
    const data = toolPart.data && typeof toolPart.data === 'object' ? toolPart.data : {};
    const args = toolPart.args && typeof toolPart.args === 'object' ? toolPart.args : {};
    const imgSrc = normalizeDataImageUrl(toolPart.data);
    const browserLabel = formatBrowserName(data.browser || args.browser);
    const pageTitle = data.title || '';
    const pageUrl = data.url || '';
    const imageAction = generated && toolPart.callId && options?.onGeneratedImageAction;
    const card = el('div', { class: generated ? 'tool-card-body screenshot-card' : 'screenshot-card' });

    const meta = el('div', { class: 'screenshot-meta' },
      browserLabel ? el('span', { class: 'order-tag' }, browserLabel) : null,
      !generated && pageTitle ? el('span', { class: 'screenshot-title' }, pageTitle) : null,
      pageUrl ? el('span', { class: 'screenshot-url mono', title: pageUrl }, extractDomain(pageUrl)) : null,
      imageAction && data.path ? el('button', {type:'button',onclick:() => imageAction(toolPart.callId,'open')}, '打开原图') : null,
      imageAction && data.path ? el('button', {type:'button',onclick:() => imageAction(toolPart.callId,'reveal')}, '在文件夹中显示') : null
    );
    if (meta.childNodes.length) card.appendChild(meta);

    if (!imgSrc && !generated) {
      card.appendChild(el('div', { class: 'tool-error-box' }, '图片数据无效或非安全图片格式（仅支持 data:image/*;base64）。'));
      return card;
    }

    const openZoom = async () => {
      if (!options?.onOpenLightbox) return;
      const original = imageAction ? await imageAction(toolPart.callId,'preview') : '';
      const src = normalizeDataImageUrl(original) || imgSrc;
      if (!src) return;
      options.onOpenLightbox({
        src,
        title: pageTitle || (browserLabel ? `${browserLabel} ${label}` : `${label}预览`),
        subtitle: pageUrl || ''
      });
    };
    if (!imgSrc) {
      if (imageAction) card.appendChild(el('button', {type:'button',onclick:openZoom}, '查看图片预览'));
      return card;
    }

    const scale = generated && data.width > 0 && data.height > 0 ? Math.min(1,220 / Math.max(data.width,data.height)) : 0;
    const dimensions = scale ? {width:Math.max(1,Math.round(data.width * scale)),height:Math.max(1,Math.round(data.height * scale))} : {};
    const imgWrap = el('button', {
      type: 'button',
      class: 'screenshot-thumb-btn',
      title: `点击放大查看${label}`,
      onclick: openZoom
    },
      el('img', {
        class: `screenshot-thumb${pageTitle.endsWith(' · 水晶标生产稿') ? ' transparent-proof' : ''}`,
        src: imgSrc,
        alt: pageTitle || label,
        ...dimensions
      }),
      el('span', { class: 'screenshot-zoom-hint' }, '🔍 点击放大')
    );

    card.appendChild(imgWrap);
    return card;
  }

  // ---------- browser_tabs / browser_snapshot 折叠列表卡片 ----------
  function renderBrowserTabsCard(toolPart) {
    const data = toolPart.data;
    const args = toolPart.args && typeof toolPart.args === 'object' ? toolPart.args : {};
    const tabs = Array.isArray(data)
      ? data
      : Array.isArray(data?.tabs)
        ? data.tabs
        : [];
    const browserLabel = formatBrowserName((!Array.isArray(data) && data?.browser) || args.browser);

    const card = el('div', { class: 'compact-tool-card' });
    card.appendChild(
      el('div', { class: 'compact-card-bar' },
        el('span', { class: 'compact-path' }, browserLabel ? `${browserLabel} 标签页` : '浏览器标签页'),
        el('span', { class: 'compact-meta' }, `共 ${tabs.length} 个`)
      )
    );
    if (!tabs.length) {
      card.appendChild(el('div', { class: 'diff-empty' }, '暂无打开的标签页'));
      return card;
    }
    const list = el('div', { class: 'compact-list' });
    for (const t of tabs) {
      const title = t?.title || '（无标题）';
      const url = t?.url || '';
      const active = Boolean(t?.active);
      list.appendChild(
        el('div', { class: 'browser-tab-row' + (active ? ' is-active' : '') },
          active ? el('span', { class: 'tab-active-dot', title: '当前激活标签页' }) : el('span', { class: 'tab-idle-dot' }),
          el('div', { class: 'browser-tab-main' },
            el('div', { class: 'browser-tab-title' }, title),
            url ? el('div', { class: 'browser-tab-url mono', title: url }, url) : null
          ),
          t?.id || t?.tabId ? el('span', { class: 'compact-right mono' }, String(t.id || t.tabId)) : null
        )
      );
    }
    card.appendChild(list);
    return card;
  }

  function renderBrowserSnapshotCard(toolPart) {
    const data = toolPart.data && typeof toolPart.data === 'object' ? toolPart.data : { text: toolPart.data };
    const args = toolPart.args && typeof toolPart.args === 'object' ? toolPart.args : {};
    const browserLabel = formatBrowserName(data.browser || args.browser);
    const title = data.title || '';
    const url = data.url || '';
    const elements = Array.isArray(data.elements)
      ? data.elements
      : Array.isArray(data.nodes)
        ? data.nodes
        : [];
    const textBody = typeof data.snapshot === 'string'
      ? data.snapshot
      : (typeof data.text === 'string' ? data.text : '');

    const card = el('div', { class: 'compact-tool-card' });
    card.appendChild(
      el('div', { class: 'compact-card-bar' },
        el('span', { class: 'compact-path' }, [browserLabel, title || extractDomain(url) || '网页快照'].filter(Boolean).join(' · ')),
        el('span', { class: 'compact-meta' }, elements.length ? `${elements.length} 个元素` : '页面快照')
      )
    );
    if (url) {
      card.appendChild(el('div', { class: 'snapshot-url mono', title: url }, url));
    }

    if (elements.length) {
      const list = el('div', { class: 'compact-list' });
      for (const item of elements.slice(0, 60)) {
        const ref = item?.ref || item?.id || '';
        const role = item?.role || item?.tag || '';
        const label = item?.text || item?.label || item?.name || item?.placeholder || '';
        const val = item?.value != null && String(item.value) !== '' ? String(item.value) : '';
        list.appendChild(
          el('div', { class: 'snapshot-el-row' },
            ref ? el('span', { class: 'snapshot-ref mono' }, String(ref)) : null,
            role ? el('span', { class: 'snapshot-role' }, String(role)) : null,
            el('span', { class: 'snapshot-text' }, truncateBrief(label || '（无文字）', 72)),
            val ? el('code', { class: 'snapshot-val mono' }, truncateBrief(val, 28)) : null
          )
        );
      }
      if (elements.length > 60) {
        list.appendChild(el('div', { class: 'compact-more' }, `… 另有 ${elements.length - 60} 个元素`));
      }
      card.appendChild(list);
    } else if (textBody) {
      card.appendChild(el('pre', { class: 'compact-code-pre' }, truncateBrief(textBody, 4000)));
    } else {
      card.appendChild(el('div', { class: 'diff-empty' }, '（快照内容为空）'));
    }

    return card;
  }

  // ---------- 工具卡片头部摘要 ----------
  function summarizeToolPreview(name, status, toolPart) {
    if (status === 'ok' && name === 'compare_order' && toolPart.data) {
      const m = getCompareMetrics(toolPart.data);
      if (m) {
        const oid = m.orderId || toolPart.args?.orderId || '';
        const prefix = oid ? `#${oid}` : '订单';
        if (!m.found) {
          return { text: `${prefix} · 店小秘未找到`, isSummary: true };
        }
        const parts = [`${prefix}`, `✅ 一致 ${m.okCount}`];
        if (m.missingCount > 0) parts.push(`⚠️ 缺失 ${m.missingCount}`);
        parts.push(`${m.misCount > 0 ? '❌ ' : ''}不一致 ${m.misCount}`);
        if (m.naCount > 0) parts.push(`— 无法核对 ${m.naCount}`);
        return { text: parts.join(' · '), isSummary: true };
      }
    }

    if (status === 'ok' && isDxmStatesData(name, toolPart.data)) {
      const d = toolPart.data;
      const orders = Array.isArray(d.orders) ? d.orders : [];
      const total = typeof d.total === 'number' ? d.total : orders.length;
      const unfinishedCnt = typeof d.unprocessedCount === 'number'
        ? d.unprocessedCount
        : orders.filter(isDxmUnfinishedRow).length;
      const groupCounts = buildDxmGroupCounts(d, orders);
      const warehouseCnt = groupCounts.find(g => g.label === '仓库')?.count || 0;
      const notFound = typeof d.notFoundCount === 'number'
        ? d.notFoundCount
        : orders.filter(o => o && !o.found && !o.lookupError).length;
      const errCnt = typeof d.errorCount === 'number'
        ? d.errorCount
        : orders.filter(o => o && Boolean(o.lookupError)).length;
      const bits = [`未完成 ${unfinishedCnt} / 共 ${total} 单`];
      if (warehouseCnt > 0) bits.push(`仓库 ${warehouseCnt}`);
      if (notFound > 0) bits.push(`未找到 ${notFound}`);
      if (errCnt > 0) bits.push(`失败 ${errCnt}`);
      return { text: bits.join(' · '), isSummary: true };
    }

    if (name === 'run_powershell') {
      const cmd = toolPart.data?.command || toolPart.args?.command || '';
      const exitCode = typeof toolPart.data?.exitCode === 'number'
        ? toolPart.data.exitCode
        : (typeof toolPart.data?.code === 'number' ? toolPart.data.code : null);
      const bits = [];
      if (cmd) bits.push(truncateBrief(cmd, 46));
      if (status !== 'running' && exitCode !== null) bits.push(`exit ${exitCode}`);
      if (bits.length) return { text: bits.join(' · '), isSummary: status !== 'running' };
    }

    if ((name === 'write_file' || name === 'edit_file') && status === 'ok') {
      const filePath = toolPart.data?.path || toolPart.args?.path || '';
      const diffText = buildSyntheticDiff(toolPart.data, toolPart.args);
      const bits = [];
      if (filePath) bits.push(truncateBrief(filePath, 42));
      if (diffText) {
        const st = countDiffStats(diffText);
        bits.push(`+${st.added} -${st.removed}`);
      }
      if (bits.length) return { text: bits.join(' · '), isSummary: true };
    }

    if (status === 'ok' && name === 'read_file') {
      const p = toolPart.data?.path || toolPart.args?.path || '';
      const content = typeof toolPart.data?.content === 'string' ? toolPart.data.content : '';
      const totalLines = typeof toolPart.data?.totalLines === 'number'
        ? toolPart.data.totalLines
        : (content ? content.split('\n').length : 0);
      return { text: [truncateBrief(p, 44), `${totalLines} 行`].filter(Boolean).join(' · '), isSummary: true };
    }

    if (status === 'ok' && name === 'list_dir') {
      const entries = Array.isArray(toolPart.data) ? toolPart.data : (toolPart.data?.entries || toolPart.data?.items || []);
      const p = (!Array.isArray(toolPart.data) && toolPart.data?.path) || toolPart.args?.path || '.';
      return { text: `${truncateBrief(p, 40)} · ${entries.length} 项`, isSummary: true };
    }

    if (status === 'ok' && name === 'glob') {
      const files = Array.isArray(toolPart.data) ? toolPart.data : (toolPart.data?.files || toolPart.data?.matches || []);
      const pat = (!Array.isArray(toolPart.data) && toolPart.data?.pattern) || toolPart.args?.pattern || '';
      return { text: `${truncateBrief(pat, 36)} · ${files.length} 个文件`, isSummary: true };
    }

    if (status === 'ok' && name === 'grep') {
      const matches = Array.isArray(toolPart.data) ? toolPart.data : (toolPart.data?.matches || toolPart.data?.results || []);
      const pat = (!Array.isArray(toolPart.data) && toolPart.data?.pattern) || toolPart.args?.pattern || '';
      return { text: `"${truncateBrief(pat, 30)}" · ${matches.length} 处匹配`, isSummary: true };
    }

    if (status === 'ok' && name === 'browser_tabs') {
      const tabs = Array.isArray(toolPart.data) ? toolPart.data : (toolPart.data?.tabs || []);
      const br = formatBrowserName((!Array.isArray(toolPart.data) && toolPart.data?.browser) || toolPart.args?.browser);
      return { text: [br, `${tabs.length} 个标签页`].filter(Boolean).join(' · '), isSummary: true };
    }

    if (status === 'ok' && name === 'browser_snapshot') {
      const els = Array.isArray(toolPart.data?.elements) ? toolPart.data.elements : [];
      const br = formatBrowserName(toolPart.data?.browser || toolPart.args?.browser);
      const title = truncateBrief(toolPart.data?.title || extractDomain(toolPart.data?.url), 28);
      return { text: [br, title, els.length ? `${els.length} 个元素` : ''].filter(Boolean).join(' · '), isSummary: true };
    }

    if (status === 'ok' && isImagePreviewTool(name)) {
      const br = formatBrowserName(toolPart.data?.browser || toolPart.args?.browser);
      const title = truncateBrief(toolPart.data?.title || extractDomain(toolPart.data?.url), 36);
      const fallback = name === 'generate_attachment_image' ? '图片已保存' : '已截取当前页面';
      return { text: [br, title || fallback].filter(Boolean).join(' · '), isSummary: true };
    }

    return { text: summarizeArgs(name, toolPart.args), isSummary: false };
  }

  // 其他工具的紧凑摘要渲染
  function renderGenericSummary(name, data) {
    if (!data || typeof data !== 'object') return null;

    if (name === 'dxm_status') {
      return el(
        'div',
        { class: 'kv-summary' },
        el('span', {}, 'Edge 状态：', el('strong', {}, data.edgeRunning ? '已运行' : '未启动')),
        el('span', {}, '登录状态：', el('strong', {}, data.loggedIn ? '已登录' : '未登录')),
        data.url ? el('span', {}, '页面：', el('strong', {}, data.url)) : null
      );
    }

    if (name === 'ads_list_envs') {
      const list = Array.isArray(data) ? data : Array.isArray(data.envs) ? data.envs : null;
      if (list) {
        const etsyCount = list.filter(e => e.etsyOrdersTab || e.hasEtsyOrders).length;
        return el(
          'div',
          { class: 'kv-summary' },
          el('span', {}, '已发现环境：', el('strong', {}, `${list.length} 个`)),
          el('span', {}, '含 Etsy 订单页：', el('strong', {}, `${etsyCount} 个`))
        );
      }
    }

    if (name === 'dxm_search_order') {
      return el(
        'div',
        { class: 'kv-summary' },
        el('span', {}, '结果：', el('strong', {}, data.found ? '已找到' : '未找到')),
        data.packageCount != null ? el('span', {}, '包裹数：', el('strong', {}, String(data.packageCount))) : null
      );
    }

    if (name === 'etsy_get_order') {
      return el(
        'div',
        { class: 'kv-summary' },
        data.orderId ? el('span', {}, '订单号：', el('strong', {}, '#' + data.orderId)) : null,
        data.buyer || data.buyerName ? el('span', {}, '买家：', el('strong', {}, data.buyer || data.buyerName)) : null,
        data.totalText || data.total ? el('span', {}, '金额：', el('strong', {}, data.totalText || data.total)) : null
      );
    }

    if (name.startsWith('browser_')) {
      const bits = [];
      if (data.browser) bits.push(el('span', {}, '浏览器：', el('strong', {}, formatBrowserName(data.browser))));
      if (data.title) bits.push(el('span', {}, '网页：', el('strong', {}, data.title)));
      if (data.url) bits.push(el('span', {}, '地址：', el('strong', {}, extractDomain(data.url))));
      if (data.message || data.result) bits.push(el('span', {}, '结果：', el('strong', {}, String(data.message || data.result))));
      if (bits.length) return el('div', { class: 'kv-summary' }, bits);
    }

    return null;
  }

  function isRichDefaultExpandTool(name, data) {
    return name === 'compare_order'
      || name === 'etsy_list_orders'
      || name === 'run_powershell'
      || name === 'write_file'
      || name === 'edit_file'
      || name === 'browser_screenshot'
      || isDxmStatesData(name, data);
  }

  function renderEtsyVerificationCard(toolPart, options) {
    const card = el('div', { class: 'tool-card expanded', 'data-tool-name': toolPart.name },
      el('div', { class: 'tool-card-head' }, el('span', { class: 'tool-alias' }, 'Etsy 商品页需要处理')));
    const body = el('div', { class: 'tool-card-body' },
      el('p', null, '请在专用 Edge 中按 Etsy 页面提示操作。看到商品后，点「已完成，重试」。'));
    for (const { id, orderId, listingId, reason } of toolPart.data.entries) {
      const label = reason === 'login' ? 'Etsy 要求登录。' : 'Etsy 要求人机验证或限制了访问。';
      const feedback = el('span', { class: 'perm-actions-hint', role: 'status' });
      const open = el('button', { type: 'button', class: 'perm-btn perm-btn-always' }, '打开验证页');
      const retry = el('button', { type: 'button', class: 'perm-btn perm-btn-allow' }, '已完成，重试');
      const invoke = options?.onEtsyListingVerification;
      open.disabled = retry.disabled = !invoke;
      async function act(action) {
        open.disabled = retry.disabled = true;
        feedback.textContent = '';
        try {
          await invoke(id, action);
          if (action === 'retry') {
            feedback.textContent = '已提交重试。';
            return;
          }
        } catch (error) {
          feedback.textContent = error.message || String(error);
        }
        open.disabled = retry.disabled = false;
      }
      open.addEventListener('click', () => void act('open'));
      retry.addEventListener('click', () => void act('retry'));
      body.append(el('p', null, `#${orderId} · 商品 ${listingId}。${label}`),
        el('div', { class: 'perm-actions' }, open, retry, feedback));
    }
    card.appendChild(body);
    return card;
  }

  // 渲染单个可折叠工具调用卡片
  function renderToolCard(toolPart, options) {
    const name = toolPart.name || 'unknown_tool';
    if (name === 'etsy_listing_verification' && toolPart.data?.kind === 'etsy-listing-verification') {
      return renderEtsyVerificationCard(toolPart, options);
    }
    const alias = TOOL_LABELS[name] || name;
    const status = toolPart.status || (toolPart.ok === true ? 'ok' : toolPart.ok === false ? 'error' : 'running');
    const isStatesTool = isDxmStatesData(name, toolPart.data);
    const isRichTool = isRichDefaultExpandTool(name, toolPart.data) && status === 'ok';
    const isStructuredCompact = COMPACT_TOOLS.has(name) && status === 'ok';
    const isLiveTerminal = name === 'run_powershell' && status === 'running' && Boolean(toolPart.liveOutput);

    if (typeof toolPart.expanded !== 'boolean') {
      toolPart.expanded = isRichTool || isLiveTerminal || status === 'error';
    }

    const card = el('div', {
      class: `tool-card status-${status}` + (toolPart.expanded ? ' expanded' : ''),
      'data-tool-name': name,
      'data-tool-status': status,
      'data-call-id': toolPart.callId || ''
    });

    const statusIcon = status === 'running'
      ? el('span', { class: 'tool-status-icon running', 'aria-hidden': 'true' }, el('span', { class: 'spinner sm' }))
      : status === 'ok'
        ? el('span', { class: 'tool-status-icon ok', 'aria-hidden': 'true' }, '✓')
        : el('span', { class: 'tool-status-icon error', 'aria-hidden': 'true' }, '!');

    const stateLabelText = status === 'running' ? '执行中…' : status === 'ok' ? '成功' : '失败';
    const preview = summarizeToolPreview(name, status, toolPart);

    const body = el('div', { class: 'tool-card-body', hidden: !toolPart.expanded });

    const headBtn = el(
      'button',
      {
        type: 'button',
        class: 'tool-card-head',
        'aria-expanded': String(Boolean(toolPart.expanded)),
        onclick: () => {
          toolPart.userToggled = true;
          toolPart.expanded = !toolPart.expanded;
          card.classList.toggle('expanded', toolPart.expanded);
          body.hidden = !toolPart.expanded;
          headBtn.setAttribute('aria-expanded', String(toolPart.expanded));
        }
      },
      el('span', { class: 'tool-chevron', 'aria-hidden': 'true' }, '▸'),
      statusIcon,
      el('span', { class: 'tool-alias' }, alias),
      el('span', { class: 'tool-tech-name' }, name),
      el(
        'span',
        {
          class: 'tool-arg-preview' + (preview.isSummary ? ' is-summary' : ''),
          title: preview.text || undefined
        },
        preview.text || ''
      ),
      el('span', { class: `tool-state-label ${status}` }, stateLabelText)
    );

    // 卡片内容区域
    if (status === 'error') {
      body.appendChild(el('div', { class: 'tool-error-box' }, toolPart.error || '工具调用失败'));
    }

    const showGeneratedImage = status === 'ok' && name === 'generate_attachment_image';
    let renderedCustom = showGeneratedImage;
    if (name === 'run_powershell' && (status === 'ok' || status === 'running' || (status === 'error' && toolPart.data))) {
      body.appendChild(renderPowershellCard(toolPart));
      renderedCustom = true;
    } else if (status === 'ok' && name === 'compare_order') {
      body.appendChild(renderCompareCard(toolPart.data));
      renderedCustom = true;
    } else if (status === 'ok' && isStatesTool) {
      body.appendChild(renderDxmOrderStatesCard(toolPart.data, toolPart));
      renderedCustom = true;
    } else if (status === 'ok' && name === 'etsy_list_orders') {
      body.appendChild(renderEtsyOrderListCard(toolPart.data, options));
      renderedCustom = true;
    } else if (status === 'ok' && (name === 'write_file' || name === 'edit_file')) {
      body.appendChild(renderFileDiffCard(name, toolPart, options));
      renderedCustom = true;
    } else if (status === 'ok' && name === 'read_file') {
      body.appendChild(renderReadFileCard(toolPart, options));
      renderedCustom = true;
    } else if (status === 'ok' && name === 'list_dir') {
      body.appendChild(renderListDirCard(toolPart, options));
      renderedCustom = true;
    } else if (status === 'ok' && name === 'glob') {
      body.appendChild(renderGlobCard(toolPart, options));
      renderedCustom = true;
    } else if (status === 'ok' && name === 'grep') {
      body.appendChild(renderGrepCard(toolPart, options));
      renderedCustom = true;
    } else if (status === 'ok' && name === 'browser_screenshot') {
      body.appendChild(renderImagePreviewCard(toolPart, options));
      renderedCustom = true;
    } else if (status === 'ok' && name === 'browser_tabs') {
      body.appendChild(renderBrowserTabsCard(toolPart));
      renderedCustom = true;
    } else if (status === 'ok' && name === 'browser_snapshot') {
      body.appendChild(renderBrowserSnapshotCard(toolPart));
      renderedCustom = true;
    } else if (status === 'ok' && !showGeneratedImage) {
      const generic = renderGenericSummary(name, toolPart.data);
      if (generic) body.appendChild(generic);
    }

    // 参数与原始输出区（自定义卡片把原始 JSON 收进次级折叠，保持界面整洁）
    if (renderedCustom || isRichTool || isStructuredCompact) {
      const rawBox = el('div', { hidden: !toolPart.rawExpanded });
      if (toolPart.args && Object.keys(toolPart.args).length) {
        rawBox.appendChild(el('div', { class: 'tool-section-label' }, '调用参数'));
        rawBox.appendChild(el('pre', { class: 'tool-json-pre' }, safeJson(toolPart.args)));
      }
      if (toolPart.data !== undefined && !isImagePreviewTool(name)) {
        rawBox.appendChild(el('div', { class: 'tool-section-label' }, '原始返回'));
        rawBox.appendChild(el('pre', { class: 'tool-json-pre' }, safeJson(toolPart.data)));
      }
      if (rawBox.childNodes.length) {
        const rawToggle = el(
          'button',
          {
            type: 'button',
            class: 'tool-raw-toggle',
            onclick: () => {
              toolPart.rawExpanded = !toolPart.rawExpanded;
              rawBox.hidden = !toolPart.rawExpanded;
              rawToggle.textContent = toolPart.rawExpanded ? '▾ 收起参数与原始数据' : '▸ 查看参数与原始数据';
            }
          },
          toolPart.rawExpanded ? '▾ 收起参数与原始数据' : '▸ 查看参数与原始数据'
        );
        body.appendChild(el('div', { class: 'tool-raw-details' }, rawToggle, rawBox));
      }
    } else {
      if (toolPart.args && Object.keys(toolPart.args).length) {
        body.appendChild(el('div', {},
          el('div', { class: 'tool-section-label' }, '调用参数'),
          el('pre', { class: 'tool-json-pre' }, safeJson(toolPart.args))
        ));
      }
      if (status === 'running') {
        body.appendChild(el('div', { class: 'thinking-placeholder' },
          el('span', { class: 'spinner sm' }),
          '正在执行，请稍候…'
        ));
      } else if (status === 'ok' && toolPart.data !== undefined) {
        body.appendChild(el('div', {},
          el('div', { class: 'tool-section-label' }, '返回结果'),
          el('pre', { class: 'tool-json-pre' }, safeJson(toolPart.data))
        ));
      }
    }

    card.appendChild(headBtn);
    if (showGeneratedImage) card.appendChild(renderImagePreviewCard(toolPart, options));
    card.appendChild(body);
    return card;
  }

  NS.ToolRenderers = {
    TOOL_LABELS,
    DXM_STATUS_ORDER,
    el,
    isRichDefaultExpandTool,
    renderToolCard,
    renderPermissionCard,
    renderCompareCard,
    renderDxmOrderStatesCard,
    renderEtsyOrderListCard
  };
})();
