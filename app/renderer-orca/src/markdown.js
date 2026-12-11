// 安全 DOM Markdown 渲染器（零外部依赖，绝不使用 innerHTML）
(function () {
  'use strict';

  const NS = (window.OrderAssistant = window.OrderAssistant || {});

  function createEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text != null) el.textContent = String(text);
    return el;
  }

  function isSafeHttpUrl(raw) {
    try {
      const u = new URL(String(raw || '').trim());
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch {
      return false;
    }
  }

  // 安全行内解析：支持 `code`、**bold**、*italic*、~~del~~、[text](url)
  function appendInline(parent, text) {
    const src = String(text || '');
    const re = /(`[^`\n]+`|\*\*[^*\n]+\*\*|(?<![\w])__[^_\n]+__(?![\w])|~~[^~\n]+~~|\*[^*\n]+\*|\[[^\]\n]+\]\([^)\n]+\))/g;
    let last = 0;
    let m;

    while ((m = re.exec(src)) !== null) {
      if (m.index > last) {
        parent.appendChild(document.createTextNode(src.slice(last, m.index)));
      }
      const tok = m[0];
      if (tok.startsWith('`') && tok.endsWith('`')) {
        parent.appendChild(createEl('code', 'md-inline-code', tok.slice(1, -1)));
      } else if ((tok.startsWith('**') && tok.endsWith('**')) || (tok.startsWith('__') && tok.endsWith('__'))) {
        const strong = document.createElement('strong');
        appendInline(strong, tok.slice(2, -2));
        parent.appendChild(strong);
      } else if (tok.startsWith('~~') && tok.endsWith('~~')) {
        const del = document.createElement('del');
        appendInline(del, tok.slice(2, -2));
        parent.appendChild(del);
      } else if (tok.startsWith('*') && tok.endsWith('*') && tok.length > 2) {
        const em = document.createElement('em');
        appendInline(em, tok.slice(1, -1));
        parent.appendChild(em);
      } else if (tok.startsWith('[')) {
        const splitIdx = tok.indexOf('](');
        const label = tok.slice(1, splitIdx);
        const href = tok.slice(splitIdx + 2, -1).trim();
        if (isSafeHttpUrl(href)) {
          // 渲染为安全链接文本（不主动导航离开应用，保留地址悬停提示）
          const span = createEl('span', 'md-link-text', label);
          span.title = href;
          parent.appendChild(span);
        } else {
          parent.appendChild(document.createTextNode(label));
        }
      } else {
        parent.appendChild(document.createTextNode(tok));
      }
      last = m.index + tok.length;
    }

    if (last < src.length) {
      parent.appendChild(document.createTextNode(src.slice(last)));
    }
  }

  function isTableSep(line) {
    const trimmed = line.trim();
    if (!trimmed.includes('|')) return false;
    const cells = splitTableRow(trimmed);
    return cells.length >= 2 && cells.every(c => /^:?-{2,}:?$/.test(c.trim()));
  }

  function splitTableRow(line) {
    let s = line.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|')) s = s.slice(0, -1);
    return s.split('|').map(c => c.trim());
  }

  function renderCodeBlock(lang, codeLines) {
    const wrap = createEl('div', 'md-code-block');
    const head = createEl('div', 'md-code-head');
    head.appendChild(createEl('span', '', lang || 'text'));

    const copyBtn = createEl('button', 'btn-mini', '复制');
    copyBtn.type = 'button';
    const rawCode = codeLines.join('\n');
    copyBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(rawCode);
        copyBtn.textContent = '已复制';
        setTimeout(() => { copyBtn.textContent = '复制'; }, 1200);
      } catch {
        copyBtn.textContent = '复制失败';
        setTimeout(() => { copyBtn.textContent = '复制'; }, 1200);
      }
    });
    head.appendChild(copyBtn);

    const pre = createEl('pre', 'md-code-pre');
    const code = createEl('code', '', rawCode);
    pre.appendChild(code);

    wrap.appendChild(head);
    wrap.appendChild(pre);
    return wrap;
  }

  function renderMarkdown(markdownText) {
    const frag = document.createDocumentFragment();
    const lines = String(markdownText || '').replace(/\r\n?/g, '\n').split('\n');
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();

      if (!trimmed) {
        i += 1;
        continue;
      }

      // Fenced code block (```lang)
      const fenceMatch = /^```([^\s`]*)\s*$/.exec(trimmed);
      if (fenceMatch) {
        const lang = fenceMatch[1] || '';
        const codeLines = [];
        i += 1;
        while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
          codeLines.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) i += 1; // skip closing fence
        frag.appendChild(renderCodeBlock(lang, codeLines));
        continue;
      }

      // Horizontal rule
      if (/^([-*_])\1{2,}\s*$/.test(trimmed)) {
        frag.appendChild(createEl('hr', 'md-hr'));
        i += 1;
        continue;
      }

      // Headings (# .. ####)
      const hMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
      if (hMatch) {
        const level = hMatch[1].length;
        const h = createEl('h' + level, `md-h md-h${level}`);
        appendInline(h, hMatch[2].trim());
        frag.appendChild(h);
        i += 1;
        continue;
      }

      // Markdown table
      if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        const headerCells = splitTableRow(line);
        i += 2;
        const bodyRows = [];
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
          bodyRows.push(splitTableRow(lines[i]));
          i += 1;
        }
        const wrap = createEl('div', 'md-table-wrap');
        const table = createEl('table', 'md-table');
        const thead = document.createElement('thead');
        const trH = document.createElement('tr');
        for (const hCell of headerCells) {
          const th = document.createElement('th');
          appendInline(th, hCell);
          trH.appendChild(th);
        }
        thead.appendChild(trH);
        table.appendChild(thead);

        const tbody = document.createElement('tbody');
        for (const row of bodyRows) {
          const tr = document.createElement('tr');
          const cols = Math.max(headerCells.length, row.length);
          for (let c = 0; c < cols; c++) {
            const td = document.createElement('td');
            appendInline(td, row[c] || '');
            tr.appendChild(td);
          }
          tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        wrap.appendChild(table);
        frag.appendChild(wrap);
        continue;
      }

      // Blockquote
      if (/^>\s?/.test(trimmed)) {
        const quoteLines = [];
        while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
          quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
          i += 1;
        }
        const bq = createEl('blockquote', 'md-quote');
        quoteLines.forEach((ql, idx) => {
          if (idx > 0) bq.appendChild(document.createElement('br'));
          appendInline(bq, ql);
        });
        frag.appendChild(bq);
        continue;
      }

      // Unordered list
      if (/^[-*•]\s+/.test(trimmed)) {
        const ul = createEl('ul', 'md-ul');
        while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
          const li = document.createElement('li');
          appendInline(li, lines[i].trim().replace(/^[-*•]\s+/, ''));
          ul.appendChild(li);
          i += 1;
        }
        frag.appendChild(ul);
        continue;
      }

      // Ordered list
      if (/^\d+\.\s+/.test(trimmed)) {
        const ol = createEl('ol', 'md-ol');
        while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
          const li = document.createElement('li');
          appendInline(li, lines[i].trim().replace(/^\d+\.\s+/, ''));
          ol.appendChild(li);
          i += 1;
        }
        frag.appendChild(ol);
        continue;
      }

      // Paragraph
      const pLines = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^```/.test(lines[i].trim()) &&
        !/^(#{1,4})\s+/.test(lines[i].trim()) &&
        !/^[-*•]\s+/.test(lines[i].trim()) &&
        !/^\d+\.\s+/.test(lines[i].trim()) &&
        !/^>\s?/.test(lines[i].trim()) &&
        !/^([-*_])\1{2,}\s*$/.test(lines[i].trim()) &&
        !(lines[i].includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1]))
      ) {
        pLines.push(lines[i]);
        i += 1;
      }
      if (pLines.length) {
        const p = createEl('p', 'md-p');
        pLines.forEach((pl, idx) => {
          if (idx > 0) p.appendChild(document.createElement('br'));
          appendInline(p, pl);
        });
        frag.appendChild(p);
      } else {
        // Guard against infinite loop on unexpected line
        const p = createEl('p', 'md-p');
        appendInline(p, line);
        frag.appendChild(p);
        i += 1;
      }
    }

    return frag;
  }

  NS.renderMarkdown = renderMarkdown;
})();
