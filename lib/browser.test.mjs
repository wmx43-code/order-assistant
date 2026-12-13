import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { browserOpen, browserStatus, canvaRole } from './browser.mjs';
import { CANVA_VERIFICATION_EXPRESSION, isCanvaVerificationPage } from './canva-verification.mjs';

const PORT = 9222;
const cfg = {
  dxm: {
    cdpPort: PORT,
    edgePath: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    startUrl: 'https://www.dianxiaomi.com/web/order/paid',
  },
};
const DXM = cfg.dxm.startUrl;
const DXM_LOGIN = 'https://www.dianxiaomi.com/index.htm';
const PROJECTS = 'https://www.canva.com/projects';
const HOME = 'https://www.canva.com/';
const CANVA_LOGIN = 'https://www.canva.com/login?redirect=%2Fprojects';

const page = (id, url, title = '') => ({ id, url, title, ws: `ws://127.0.0.1:${PORT}/devtools/page/${id}` });

function harness({ pages = [], running = true, edgeExists = true, launchPages } = {}) {
  const calls = [];
  const state = { pages: pages.map(p => ({ ...p })), running };
  const io = {
    async cdpAlive() { calls.push('alive'); return state.running ? { Browser: 'Edg/123' } : null; },
    async cdpPages() { calls.push('pages'); return state.pages.map(p => ({ ...p })); },
    async cdpEval(ws) {
      const tab = state.pages.find(item => item.ws === ws);
      return tab?.url === PROJECTS ? true : null;
    },
    async createBackgroundPage(port, url) {
      calls.push(`create:${url}`);
      assert.equal(port, PORT);
      const tab = page(`made-${calls.length}`, url);
      state.pages.push(tab);
      return { ...tab };
    },
    async launchEdge(config, additionalUrls) {
      calls.push('launch');
      assert.equal(config, cfg);
      assert.deepEqual(additionalUrls, [PROJECTS, HOME]);
      state.running = true;
      state.pages = (launchPages ?? [page('dxm', DXM)]).map(p => ({ ...p }));
    },
    fileExists(file) { calls.push(`exists:${file}`); return edgeExists; },
    async bringToFront(tab) { calls.push(`front:${tab.id}`); },
    async sleep() {},
  };
  return { io, calls, pages: () => state.pages };
}

const stateOf = (h, extra = {}) => h.calls.filter(call => call !== 'alive' && call !== 'pages' && !call.startsWith('exists:') && !Object.hasOwn(extra, call));

test('status 在浏览器未打开时只读返回', async () => {
  const h = harness({ running: false });
  const status = await browserStatus(cfg, h.io);
  assert.deepEqual(status, {
    edge: { running: false, port: PORT, name: 'Microsoft Edge' },
    dxm: { tab: false, loggedIn: null },
    canva: { materialsTab: false, makeTab: false, loggedIn: null },
    hint: '专用浏览器未打开',
  });
  assert.deepEqual(h.calls, ['alive']);
});

test('status 只读识别店小秘和 Canva 两个标签及登录状态', async () => {
  const h = harness({ pages: [page('dxm', DXM, '订单'), page('ref', PROJECTS, 'Canva 项目'), page('make', HOME, 'Canva')] });
  const status = await browserStatus(cfg, h.io);
  assert.deepEqual(status, {
    edge: { running: true, port: PORT, name: 'Microsoft Edge' },
    dxm: { tab: true, loggedIn: true },
    canva: { materialsTab: true, makeTab: true, loggedIn: true },
    hint: '专用浏览器已打开',
  });
  assert.deepEqual(stateOf(h), []);
});

test('status 缺标签时不新建也不导航，只报告缺少项', async () => {
  const h = harness({ pages: [page('dxm', DXM, '订单'), page('ref', CANVA_LOGIN, '登录')] });
  const status = await browserStatus(cfg, h.io);
  assert.equal(status.dxm.tab, true);
  assert.equal(status.dxm.loggedIn, true);
  assert.equal(status.canva.materialsTab, false);
  assert.equal(status.canva.makeTab, false);
  assert.equal(status.canva.loggedIn, false);
  assert.match(status.hint, /登录 Canva/);
  assert.deepEqual(stateOf(h), []);
});

test('status 未登录店小秘时给出登录提示', async () => {
  const h = harness({ pages: [page('login', DXM_LOGIN, '登录'), page('ref', PROJECTS, 'Canva 项目'), page('make', HOME, 'Canva')] });
  const status = await browserStatus(cfg, h.io);
  assert.equal(status.dxm.tab, true);
  assert.equal(status.dxm.loggedIn, false);
  assert.equal(status.canva.loggedIn, true);
  assert.match(status.hint, /登录店小秘/);
  assert.deepEqual(stateOf(h), []);
});

test('Canva 标签按出图流程识别资料和制作', () => {
  assert.equal(canvaRole(page('a', `${PROJECTS}/search?query=cake`, 'Canva')), 'materials');
  assert.equal(canvaRole(page('b', 'https://www.canva.com/design/A1/edit', '模板样例')), 'materials');
  assert.equal(canvaRole(page('c', HOME, 'Canva')), 'make');
  assert.equal(canvaRole(page('d', 'https://www.canva.com/your-projects', 'Canva')), 'make');
  assert.equal(canvaRole(page('e', 'https://www.canva.com/design/B2/edit', '4272261898 - 20 × 20 厘米')), 'make');
  assert.equal(canvaRole(page('f', CANVA_LOGIN, '登录')), null);
  assert.equal(canvaRole(page('g', HOME + 'pricing')), null);
  assert.equal(canvaRole(page('h', HOME + 'design/editor/shell?mode=edit&designId=A1')), 'materials');
  assert.equal(canvaRole(page('i', HOME + 'design/A1/share/edit')), 'materials');
  assert.equal(canvaRole(page('j', HOME + 'design/A1/view')), null);
});

test('仅首页和公开营销页不能证明已登录或已经打开资料标签', async () => {
  const h = harness({ pages: [page('dxm', DXM), page('home', HOME), page('price', HOME + 'pricing')] });
  const status = await browserStatus(cfg, h.io);
  assert.deepEqual(status.canva, { materialsTab:false, makeTab:true, loggedIn:null });
  assert.match(status.hint, /缺少Canva 查资料/);
  assert.deepEqual(stateOf(h), []);
});

test('只读探测不会访问其他域名、错误端口、伪造页面目标或无关 Canva 标签', async () => {
  const h = harness({ pages: [
    page('dxm', DXM), page('other','https://www.canva.com.example.org/projects'),
    page('http','http://www.canva.com/projects'), page('auth','https://other@www.canva.com/projects'),
    page('port','https://www.canva.com:8443/projects'), page('price',HOME + 'pricing'),
    { ...page('addr', HOME), ws:'ws://example.org:9222/devtools/page/addr' },
    { ...page('target', HOME), ws:'ws://127.0.0.1:9222/devtools/page/wrong' },
    { ...page('other-port', HOME), ws:'ws://127.0.0.1:9223/devtools/page/other-port' },
    { ...page('query', HOME), ws:'ws://127.0.0.1:9222/devtools/page/query?x=1' },
    { id:'no-ws', url:PROJECTS },
  ] });
  const probes = [];
  h.io.cdpEval = async ws => { probes.push(ws); return true; };
  const status = await browserStatus(cfg, h.io);
  assert.deepEqual(probes, []);
  assert.equal(status.canva.loggedIn, null);
  assert.match(status.hint, /尚未确认 Canva 登录状态/);
});

test('读取真实探测表达式，仅在当前工作页有项目或编辑器证据时显示登录', async () => {
  const h = harness({pages:[page('dxm', DXM), page('work', PROJECTS), page('home', HOME)]});
  let probe;
  h.io.cdpEval = async (_ws, expression) => { probe = expression; throw Error('WebSocket closed'); };
  const status = await browserStatus(cfg, h.io);
  assert.equal(status.canva.loggedIn, null);
  assert.match(status.hint, /尚未确认 Canva 登录状态/);

  const evaluate = (url, { card, navigator, login, label, offline, loading } = {}) => runInNewContext(probe, {
    location:new URL(url), URL, URLSearchParams,
    document: {
      readyState: loading ? 'loading' : 'complete',
      querySelector: selector => selector.includes('.neterror') ? offline
        : selector.includes('page-navigator') ? navigator : selector.includes('/design/') && card,
      querySelectorAll: selector => {
        if (label && selector.includes('header button')) return [{getClientRects: () => [1], getAttribute:()=>label}];
        return login ? [{getClientRects: () => [1]}] : [];
      },
    },
    getComputedStyle: () => ({ visibility:'visible' }),
  });
  assert.equal(evaluate(PROJECTS, {card:true}), true);
  assert.equal(evaluate(HOME + 'design/AB/CD/edit', {navigator:true}), true);
  assert.equal(evaluate(HOME + 'design/editor/shell?mode=edit&designId=A1', {navigator:true}), true);
  assert.equal(evaluate(HOME), null);
  assert.equal(evaluate(HOME, {card:true, login:true}), false);
  assert.equal(evaluate(HOME, {label:'Log in'}), false);
  assert.equal(evaluate(PROJECTS, {label:'登录'}), false);
  assert.equal(evaluate(CANVA_LOGIN), false);
  assert.equal(evaluate(PROJECTS, {offline:true, card:true}), null);
  assert.equal(evaluate(PROJECTS, {loading:true, card:true}), null);
  assert.equal(evaluate('https://example.org/projects', {card:true}), null);
  assert.equal(evaluate(HOME + 'pricing', {card:true}), null);
});

test('有效项目标签优先于遗留登录页，并且可补齐缺少的制作标签', async () => {
  const h = harness({pages:[page('dxm', DXM), page('old',CANVA_LOGIN), page('work',PROJECTS)]});
  assert.equal((await browserStatus(cfg,h.io)).canva.loggedIn, true);
  const result = await browserOpen(cfg,h.io);
  assert.deepEqual(result.canva, { materialsTab:true, makeTab:true, loggedIn:true });
  assert.deepEqual(stateOf(h), ['create:' + HOME]);
});

const help = 'https://canva.com/en/help/troubleshoot-cloudflare-error/';

test('Canva 语言路径的验证页优先于正常工作页和登录页，状态只读，打开只前置验证页', async () => {
  const h = harness({pages:[
    page('dxm', DXM_LOGIN), page('ref', PROJECTS), page('home', HOME), page('login', CANVA_LOGIN),
    page('verify', help, '请稍候…'),
  ]});
  const status = await browserStatus(cfg,h.io);
  assert.equal(status.canva.verificationRequired, true);
  assert.equal(status.canva.loggedIn, null);
  assert.match(status.hint, /Canva.*手动.*验证.*工作台/);
  assert.deepEqual(stateOf(h), []);
  for (let i=0; i<2; i++) {
    const opened = await browserOpen(cfg,h.io);
    assert.equal(opened.canva.verificationRequired,true);
    assert.equal(opened.canva.loggedIn,null);
  }
  assert.deepEqual(stateOf(h), ['front:verify', 'front:verify']);
  h.pages().pop();
  const cleared = await browserStatus(cfg,h.io);
  assert.equal(cleared.canva.loggedIn,true);
  assert.equal(Object.hasOwn(cleared.canva,'verificationRequired'), false);
});

test('普通帮助文章和不受信站点不触发 Canva 验证，工作页中英文提示能触发', async () => {
  assert.equal(isCanvaVerificationPage({url:help}),false);
  assert.equal(isCanvaVerificationPage({url:help,title:'Cloudflare 故障排除',text:'如果出现“请验证您是真人”，请查看说明。'}),false);
  assert.equal(isCanvaVerificationPage({url:'https://canva.com.example.org/',title:'请稍候…'}),false);
  assert.equal(isCanvaVerificationPage({url:'http://canva.com/',title:'请稍候…'}),false);
  assert.equal(isCanvaVerificationPage({url:PROJECTS,title:'Just a moment...'}),true);
  assert.equal(isCanvaVerificationPage({url:help,text:'请验证您是真人'}),true);
  assert.equal(isCanvaVerificationPage({url:HOME,text:'Verify you are human.'}),true);
  const h = harness({pages:[page('dxm',DXM),page('ref',PROJECTS),page('home',HOME),page('article',help,'Cloudflare 帮助')]});
  assert.equal((await browserOpen(cfg,h.io)).canva.loggedIn,true);
  assert.deepEqual(stateOf(h), []);
});

test('仅在工作页正文出现验证时，即使其他项目标签可用，也停止补齐并定位该页', async () => {
  const challenge = 'https://www.canva.com/zh-CN/projects/search?query=example';
  const h = harness({pages:[page('dxm',DXM),page('ref',PROJECTS),page('other',challenge)]});
  const context = {
    URL, location:new URL(challenge),
    document:{title:'Canva',body:{innerText:'Canva\n请验证您是真人\nCloudflare'},querySelector:()=>null},
  };
  assert.equal(runInNewContext(CANVA_VERIFICATION_EXPRESSION,context),true);
  h.io.cdpEval = async (ws, expression) => ws.endsWith('/ref') ? true : runInNewContext(expression, context);
  const status = await browserOpen(cfg, h.io);
  assert.equal(status.canva.loggedIn, null);
  assert.equal(status.canva.verificationRequired,true);
  assert.deepEqual(stateOf(h),['front:other']);
});

test('新开资料标签跳转到验证页后，不再新建其他页面，完成验证后再补齐', async () => {
  const h = harness({pages:[page('dxm',DXM)]});
  const create = h.io.createBackgroundPage;
  h.io.createBackgroundPage = async (port,url) => {
    const tab = await create(port,url);
    if (url === PROJECTS) Object.assign(h.pages().at(-1), {url:help,title:'请稍候…'});
    return tab;
  };
  assert.equal((await browserOpen(cfg,h.io)).canva.verificationRequired,true);
  assert.equal((await browserOpen(cfg,h.io)).canva.verificationRequired,true);
  assert.deepEqual(h.pages().map(tab=>tab.url),[DXM,help]);
  Object.assign(h.pages().at(-1), {url:PROJECTS,title:'Canva'});
  assert.equal((await browserOpen(cfg,h.io)).canva.loggedIn,true);
  assert.deepEqual(h.pages().map(tab=>tab.url),[DXM,PROJECTS,HOME]);
});

test('登录框出现在已有工作页时，仅前置该页，不重复补齐', async () => {
  const h = harness({pages:[page('dxm', DXM), page('work', PROJECTS), page('home', HOME)]});
  h.io.cdpEval = async ws => ws.endsWith('/home') ? false : null;
  const result = await browserOpen(cfg,h.io);
  assert.equal(result.canva.loggedIn, false);
  assert.match(result.hint, /登录 Canva/);
  assert.deepEqual(stateOf(h), ['front:home']);
});

test('大量标签仅对稳定后的少量候选页做短时并行探测，单页连接失败不影响其他工作页', async () => {
  const launchPages = [page('dxm', DXM), page('work', PROJECTS), page('home', HOME)];
  for (let i=0; i<12; i++) launchPages.push(page('editor-'+i, HOME+'design/E'+i+'/edit'));
  const h = harness({running:false, launchPages});
  let active=0, peak=0;
  const probes=[];
  h.io.cdpEval = async (ws, _expression, timeout) => {
    probes.push({ws,timeout});
    peak=Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    if (ws.endsWith('/work')) throw Error('CDP timeout');
    return ws.endsWith('/editor-0') ? true : null;
  };
  assert.equal((await browserOpen(cfg,h.io)).canva.loggedIn,true);
  assert.equal(peak,2);
  assert.equal(probes.length,4);
  assert.ok(probes.every(p=>p.timeout > 0 && p.timeout <= 1200));
  assert.equal(new Set(probes.map(p=>p.ws)).size,probes.length);
});

test('open 在浏览器未打开时启动并补齐缺失标签', async () => {
  const h = harness({ running: false, launchPages: [page('dxm', DXM, '订单')] });
  const result = await browserOpen(cfg, h.io);
  assert.equal(result.launched, true);
  assert.equal(result.edge.running, true);
  assert.equal(result.dxm.tab, true);
  assert.equal(result.dxm.loggedIn, true);
  assert.equal(result.canva.materialsTab, true);
  assert.equal(result.canva.makeTab, true);
  assert.deepEqual(h.calls.filter(call => call.startsWith('create:')), [`create:${PROJECTS}`, `create:${HOME}`]);
  assert.ok(h.calls.includes('launch'));
  assert.ok(h.calls.includes(`exists:${cfg.dxm.edgePath}`));
  assert.deepEqual(h.calls.filter(call => call.startsWith('front:')), ['front:dxm']);
});

test('open 在浏览器未打开且找不到 Edge 时直接报错', async () => {
  const h = harness({ running: false, edgeExists: false });
  await assert.rejects(browserOpen(cfg, h.io), /未找到专用浏览器/);
  assert.ok(!h.calls.includes('launch'));
  assert.ok(!h.calls.some(call => call.startsWith('create:')));
});

test('open 三个标签都在时不新开、不前置', async () => {
  const h = harness({ pages: [page('dxm', DXM, '订单'), page('ref', PROJECTS, 'Canva 项目'), page('make', HOME, 'Canva')] });
  const result = await browserOpen(cfg, h.io);
  assert.equal(result.launched, false);
  assert.equal(result.hint, '专用浏览器已打开');
  assert.deepEqual(stateOf(h), []);
});

test('open 浏览器已开但缺一个标签时只补缺的', async () => {
  const h = harness({ pages: [page('dxm', DXM, '订单'), page('ref', PROJECTS, 'Canva 项目')] });
  const result = await browserOpen(cfg, h.io);
  assert.equal(result.launched, false);
  assert.equal(result.canva.makeTab, true);
  assert.deepEqual(h.calls.filter(call => call.startsWith('create:')), [`create:${HOME}`]);
  assert.ok(!h.calls.includes('launch'));
  assert.deepEqual(h.calls.filter(call => call.startsWith('front:')), []);
});

test('open 缺少店小秘标签时只补店小秘，Canva 标签复用', async () => {
  const h = harness({ pages: [page('ref', PROJECTS, 'Canva 项目'), page('make', HOME, 'Canva')] });
  const result = await browserOpen(cfg, h.io);
  assert.equal(result.launched, false);
  assert.equal(result.dxm.tab, true);
  assert.deepEqual(h.calls.filter(call => call.startsWith('create:')), [`create:${DXM}`]);
  assert.deepEqual(h.calls.filter(call => call.startsWith('front:')), []);
});

test('open 未登录店小秘时提示并把店小秘标签前置', async () => {
  const h = harness({ pages: [page('login', DXM_LOGIN, '登录'), page('ref', PROJECTS, 'Canva 项目'), page('make', HOME, 'Canva')] });
  const result = await browserOpen(cfg, h.io);
  assert.equal(result.launched, false);
  assert.equal(result.dxm.loggedIn, false);
  assert.match(result.hint, /登录店小秘/);
  assert.deepEqual(h.calls.filter(call => call.startsWith('front:')), ['front:login']);
  assert.ok(!h.calls.some(call => call.startsWith('create:')));
});

test('open Canva 未登录时复用并前置登录页，避免再次打开重定向到登录的资料标签', async () => {
  const h = harness({ pages: [page('dxm', DXM, '订单'), page('login', CANVA_LOGIN, '登录'), page('make', HOME, 'Canva')] });
  const result = await browserOpen(cfg, h.io);
  assert.equal(result.launched, false);
  assert.equal(result.canva.materialsTab, false);
  assert.equal(result.canva.loggedIn, false);
  assert.match(result.hint, /登录 Canva/);
  assert.deepEqual(h.calls.filter(call => call.startsWith('create:')), []);
  assert.deepEqual(h.calls.filter(call => call.startsWith('front:')), ['front:login']);
});

test('open 同时未登录时先前置店小秘，提示包含两个平台', async () => {
  const h = harness({ pages: [page('dxm-login', DXM_LOGIN, '登录'), page('canva-login', CANVA_LOGIN, '登录'), page('make', HOME, 'Canva')] });
  const result = await browserOpen(cfg, h.io);
  assert.match(result.hint, /店小秘 \/ Canva/);
  assert.deepEqual(h.calls.filter(call => call.startsWith('front:')), ['front:dxm-login']);
  assert.deepEqual(h.calls.filter(call => call.startsWith('create:')), []);
});

test('首次启动等待系统打开的三个标签，欢迎页和空白页不导致重复创建', async () => {
  const h = harness({ running: false, launchPages: [page('welcome', 'edge://welcome/'), page('tab', 'about:blank')] });
  let count = 0;
  const read = h.io.cdpPages;
  h.io.cdpPages = async () => {
    if (++count === 1) throw Error('not ready');
    if (count === 8) h.pages().splice(1, 1, page('dxm', DXM), page('ref', PROJECTS), page('make', HOME));
    return read();
  };
  const result = await browserOpen(cfg, h.io);
  assert.equal(result.hint, '专用浏览器已打开');
  assert.deepEqual(stateOf(h), ['launch', 'front:dxm']);
});

test('启动命令失败时直接显示启动错误，不轮询未启动的浏览器', async () => {
  const h = harness({ running: false });
  h.io.launchEdge = async () => { throw Error('Edge 无法启动'); };
  await assert.rejects(browserOpen(cfg, h.io), /Edge 无法启动/);
  assert.equal(h.calls.filter(c => c === 'alive').length, 1);
});

test('已打开的 Edge 列表读取失败先重试，不能当作空列表重复建页', async () => {
  const h = harness({ pages: [page('dxm', DXM), page('ref', PROJECTS), page('make', HOME)] });
  const read = h.io.cdpPages;
  let count = 0;
  h.io.cdpPages = async () => {
    if (++count === 1) throw Error('未就绪');
    return read();
  };
  assert.equal((await browserOpen(cfg, h.io)).hint, '专用浏览器已打开');
  h.io.cdpPages = async () => { throw Error('端口不可达'); };
  await assert.rejects(browserOpen(cfg, h.io), /无法读取专用浏览器标签页.*端口不可达/);
  assert.deepEqual(stateOf(h), []);
});

test('店小秘创建失败仍独立补齐 Canva，重试只创建缺失页并提示失败项', async () => {
  const h = harness();
  const create = h.io.createBackgroundPage, attempts = [];
  h.io.createBackgroundPage = async (port, url) => {
    attempts.push(url);
    if (url === DXM) throw Error('标签加载超时');
    return create(port, url);
  };
  const result = await browserOpen(cfg, h.io);
  assert.deepEqual(attempts, [DXM, PROJECTS, HOME, DXM]);
  assert.match(result.hint, /未能打开店小秘.*标签加载超时/);
  assert.match(result.hint, /点击「补齐」/);
  assert.equal(result.canva.materialsTab && result.canva.makeTab, true);
});

test('资料页临时失败时继续创建制作页，重读列表并仅重试资料页', async () => {
  const h = harness({ pages: [page('dxm', DXM)] });
  const create = h.io.createBackgroundPage, attempts = [];
  h.io.createBackgroundPage = async (port, url) => {
    attempts.push(url);
    if (attempts.length === 1) throw Error('暂时不可用');
    return create(port, url);
  };
  assert.equal((await browserOpen(cfg, h.io)).hint, '专用浏览器已打开');
  assert.deepEqual(attempts, [PROJECTS, HOME, PROJECTS]);
});

test('创建回执超时但页面已打开，重试前重读列表避免重复标签', async () => {
  const h = harness({ pages: [page('dxm', DXM), page('ref', PROJECTS)] });
  const create = h.io.createBackgroundPage;
  h.io.createBackgroundPage = async (port, url) => {
    await create(port, url);
    throw Error('超时');
  };
  assert.equal((await browserOpen(cfg, h.io)).hint, '专用浏览器已打开');
  assert.deepEqual(stateOf(h), [`create:${HOME}`]);
});

test('新建资料页跳转到登录页，重复打开不再新建，登录后补齐制作页', async () => {
  const h = harness({ pages: [page('dxm', DXM)] });
  const create = h.io.createBackgroundPage;
  h.io.createBackgroundPage = (port, url) => create(port, url === PROJECTS ? CANVA_LOGIN : url);
  for (let i = 0; i < 2; i++) assert.match((await browserOpen(cfg, h.io)).hint, /登录 Canva/);
  assert.equal(h.pages().length, 2);
  h.pages()[1].url = PROJECTS;
  assert.equal((await browserOpen(cfg, h.io)).hint, '专用浏览器已打开');
  assert.deepEqual(h.pages().map(p => p.url), [DXM, PROJECTS, HOME]);
});
