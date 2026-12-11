import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { withinWorkspace } from './workspace.mjs';

function parseRule(rule) {
  const match = typeof rule === 'string' && rule.length <= 1024 && /^(Shell|Write|Browser)\(([^\r\n\x00]+)\)$/.exec(rule);
  if (!match || match[2] !== match[2].trim()) throw Error('权限规则格式无效');
  let [, kind, value] = match;
  if (kind === 'Browser') {
    value = value.toLowerCase();
    if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(value)) throw Error('Browser 规则须填写域名');
  } else if (kind === 'Write') {
    value = value.replaceAll('\\', '/');
    if (value.includes(':') || value.split('/').some(p => !p || p === '.' || p === '..')) throw Error('Write 规则须填写相对工作区的文件名或通配符');
  } else if (/[\x00-\x1f|;&`$<>*?]/.test(value)) throw Error('Shell 规则须填写命令前缀');
  return { kind, value };
}

export function validatePermissions(settings = { mode: 'ask', allow: [], deny: [] }) {
  if (!settings || !['ask', 'acceptEdits'].includes(settings.mode)) throw Error('权限模式无效');
  const normalized = { mode: settings.mode };
  for (const key of ['allow', 'deny']) {
    if (!Array.isArray(settings[key])) throw Error('权限规则须为列表');
    for (const rule of settings[key]) parseRule(rule);
    normalized[key] = [...new Set(settings[key])];
  }
  return normalized;
}

function host(url) {
  try { const parsed = new URL(url); return /^https?:$/.test(parsed.protocol) ? parsed.hostname.toLowerCase().replace(/\.$/, '') : ''; }
  catch { return ''; }
}

function policy(settings, category, detail) {
  const { permissions, workspaceDir } = settings;
  const local = category === 'file' && workspaceDir && withinWorkspace(workspaceDir, detail.path);
  const rel = local ? path.relative(workspaceDir, detail.path).split(path.sep).join('/') : '';
  const sites = category === 'browser' ? [...new Set([host(detail.url), ...(detail.destination ? [host(detail.destination)] : []), ...(detail.href ? [host(detail.href)] : [])])] : [];
  const allowsSite = (domain, name) => name === domain || name.endsWith(`.${domain}`);
  const allowTargets = category === 'browser' && detail.destination ? [host(detail.destination)] : sites;
  let suggestedRule = '';
  if (local && rel && !/[?*{}()[\]!]/.test(rel)) suggestedRule = `Write(${rel})`;
  if (category === 'shell') suggestedRule = `Shell(${detail.command.split(/\s/)[0]})`;
  if (category === 'browser') {
    const missing = allowTargets.filter(site => !permissions.allow.some(rule => matches(rule,site)));
    if (missing.length === 1 && missing[0]) suggestedRule = `Browser(${missing[0]})`;
  }
  if (suggestedRule) { try { parseRule(suggestedRule); } catch { suggestedRule = ''; } }
  function matches(rule, domain) {
    const {kind, value} = parseRule(rule);
    if (kind === 'Browser') return category === 'browser' && allowsSite(value, domain);
    if (kind === 'Write') return local && path.matchesGlob(rel.toLowerCase(), value.toLowerCase());
    if (kind === 'Shell' && category === 'shell') {
      const command = detail.command.toLowerCase(), prefix = value.toLowerCase();
      return command === prefix || command.startsWith(prefix) && /\s/.test(command[prefix.length] || '');
    }
    return false;
  }
  const targets = sites.length ? sites : [''];
  if (targets.some(t => permissions.deny.some(rule => matches(rule, t)))) return { decision: 'deny', by: 'rule', reason: '权限规则已拒绝' };
  const requiredTargets = category === 'browser' ? allowTargets : targets;
  if (requiredTargets.every(t => permissions.allow.some(rule => matches(rule, t)))) return { decision: 'allow', by: 'rule', suggestedRule };
  if (local && permissions.mode === 'acceptEdits') return { decision: 'allow', by: 'mode', suggestedRule };
  return { suggestedRule };
}

export function permissionBroker(emit, timeoutMs = 600000, getSettings = () => ({permissions:validatePermissions()}), remember = () => { throw Error('无法保存权限规则'); }) {
  const pending = new Map();
  function request(sessionId, callId, tool, category, summary, detail, signal) {
    signal.throwIfAborted();
    const requestId = randomUUID();
    const evaluate = () => policy(getSettings(), category, detail);
    const initial = evaluate();
    const event = { requestId, callId, tool };
    return new Promise((resolve, reject) => {
      let timer;
      const abort = () => finish('deny', 'stop', '已停止');
      function finish(decision, by, reason = '') {
        pending.delete(requestId);
        clearTimeout(timer); signal.removeEventListener('abort', abort);
        emit(sessionId, {type:'permission-decided', ...event, decision, by, reason});
        if (decision === 'allow') resolve(); else reject(Error(reason || '用户已拒绝'));
      }
      if (initial.decision) return finish(initial.decision, initial.by, initial.reason);
      pending.set(requestId, choice => {
        const current = evaluate();
        if (current.decision === 'deny') { finish('deny', 'rule', current.reason); return {decision:'deny'}; }
        if (choice === 'allow-always') {
          if (!initial.suggestedRule) throw Error('该操作需要单次确认');
          if (!(current.decision === 'allow' && current.by === 'rule')) {
            if (current.suggestedRule !== initial.suggestedRule) throw Error('适用规则已变化，请单次确认');
            remember(initial.suggestedRule);
          }
        }
        const decision = choice === 'deny' ? 'deny' : 'allow';
        finish(decision, 'user', decision === 'deny' ? '用户已拒绝' : '');
        return {decision};
      });
      timer = setTimeout(() => finish('deny','timeout','确认超时'), timeoutMs);
      signal.addEventListener('abort', abort, {once:true});
      emit(sessionId,{type:'permission-request', ...event, category, summary, detail:{...detail,suggestedRule:initial.suggestedRule}});
    });
  }
  function decide(requestId, decision) {
    if (!['allow','allow-always','deny'].includes(decision)) throw Error('无效的确认结果');
    const resolve = pending.get(requestId);
    if (!resolve) throw Error('该确认已结束');
    return resolve(decision);
  }
  return {request, decide};
}
