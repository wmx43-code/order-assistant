import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { sessionModelId } from './models.mjs';
import { restoreOrderStop } from '../tools/order-stop.mjs';
import { defaultWorkspace, ensureWorkspace } from './workspace.mjs';
import { validatePermissions } from './permissions.mjs';
import { readAvatarDataUrl, removeAvatarFile } from './avatars.mjs';

import { resolveShopRole } from './shop-roles.mjs';

function writeJson(file, data) {
  const tmp = `${file}.${randomUUID()}.tmp`;
  try { fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 }); fs.renameSync(tmp, file); }
  finally { fs.rmSync(tmp, { force: true }); }
}
export function sessionBinding({role = 'chat', shop = null, parentId = null, taskParentId = null, taskMeta = null, managedShops, shopRole, roleUnread, history}) {
  return {
    role,
    shop,
    parentId,
    ...(taskParentId && {taskParentId, ...(taskMeta && {taskMeta})}),
    ...(shop && {shopRole:shopRole ?? 'shipper', hasHistory:Boolean(history?.length), unread:roleUnread || 0}),
    ...(role === 'manager' && {managedShops:[...managedShops]}),
  };
}
function managerInfo({id, title, managedShops}, avatar = null) {
  return {id, title, managedShops:[...managedShops], avatar};
}
function validateAllowedClis(value) {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) throw Error('允许调用的 CLI 必须是数组');
  const ids = [...new Set(value.map(item => typeof item === 'string' ? item.trim() : '').filter(Boolean))];
  return ids.length ? ids : null;
}

export function openStore(dir, {lookupShop = () => null} = {}) {
  function shopLabel(envId) {
    const shop = lookupShop(envId);
    return shop?.displayName || shop?.name || envId;
  }
  const folder = path.join(dir, 'sessions');
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(dir, 'settings.json');
  const persisted = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  let settings = {
    workspaceDir: ensureWorkspace(persisted.workspaceDir ?? defaultWorkspace),
    permissions: validatePermissions(persisted.permissions),
    maxSteps: persisted.maxSteps ?? 50,
    allowedClis: validateAllowedClis(persisted.allowedClis),
  };
  if (Object.keys(persisted).some(key => !Object.hasOwn(settings, key))) writeJson(file, settings);
  const sessions = new Map();
  const removedShippers = new Map();
  for (const entry of fs.readdirSync(folder)) {
    if (!/^[\da-f-]{36}\.json$/i.test(entry)) continue;
    const sessionPath = path.join(folder, entry);
    const session = JSON.parse(fs.readFileSync(sessionPath, 'utf8'));
    if (`${session.id}.json` !== entry) continue;
    if (session.removedShipper) { removedShippers.set(session.removedShipper, sessionPath); continue; }
    if (!Array.isArray(session.history)) continue;
    if (session.shop) session.shopRole ??= 'shipper';
    const model = sessionModelId(session.modelId);
    if (session.modelId !== model) {
      session.modelId = model;
      delete session.cliSession;
      writeJson(sessionPath, session);
    }
    restoreOrderStop(session);
    sessions.set(session.id, session);
  }
  const get = id => { const s = sessions.get(id); if (!s) throw Error('会话不存在'); return s; };
  const save = s => { writeJson(path.join(folder, `${s.id}.json`), s); sessions.set(s.id, s); };
  const getSettings = () => structuredClone(settings);
  const canvaDir=path.join(dir,'canva-matches');
  function loadCanvaMatches(){
    if(!fs.existsSync(canvaDir))return [];
    return fs.readdirSync(canvaDir).filter(name=>/^\d+(?:-\d+){3}\.json$/.test(name)).flatMap(name=>{
      try{return [[name.slice(0,-5),JSON.parse(fs.readFileSync(path.join(canvaDir,name),'utf8'))]];}catch{return [];}
    });
  }
  function saveCanvaMatch(key,value){
    if(!/^\d+(?:-\d+){3}$/.test(key))return;
    fs.mkdirSync(canvaDir,{recursive:true});writeJson(path.join(canvaDir,key+'.json'),value);
  }
  const orderDesignFile=path.join(dir,'canva-order-designs.json');
  const orderDesigns=fs.existsSync(orderDesignFile)?JSON.parse(fs.readFileSync(orderDesignFile,'utf8')):{};
  const getOrderDesign=id=>orderDesigns[id];
  const saveOrderDesign=(id,designId)=>{writeJson(orderDesignFile,{...orderDesigns,[id]:designId});orderDesigns[id]=designId;};
  const managers = () => [...sessions.values()].filter(s => s.role === 'manager');
  const owners = new Map();
  // Derive the owner index and shop parents from manager files on load and after each edit.
  function refreshParents() {
    owners.clear();
    for (const manager of managers()) {
      for (const envId of manager.managedShops) owners.set(envId,manager);
    }
    for (const s of sessions.values()) if (s.shop) s.parentId = owners.get(s.shop.envId)?.id ?? null;
  }
  const previousManagers = managers();
  for (const manager of previousManagers) {
    if (Array.isArray(manager.managedShops)) continue;
    const children = [...sessions.values()].filter(s => s.shop && (previousManagers.length === 1 || s.parentId === manager.id));
    manager.managedShops = [...new Set(children.map(s => s.shop.envId))];
    save(manager);
  }
  refreshParents();

  function checkShops(managerId, requested) {
    if (!Array.isArray(requested) || requested.some(id => typeof id !== 'string' || !id.trim())) throw Error('请提供店铺环境 ID 列表');
    const managedShops = [...new Set(requested.map(id => id.trim()))];
    const conflicts = [];
    for (const envId of managedShops) {
      const owner = owners.get(envId);
      if (owner && owner.id !== managerId) conflicts.push({envId, managerId:owner.id, managerTitle:owner.title});
    }
    if (!conflicts.length) return {ok:true, managedShops};
    const {envId, managerTitle} = conflicts[0];
    return {ok:false, conflicts, message:`「${shopLabel(envId)}」已由「${managerTitle}」管理，请先从那边移出`};
  }
  function newSession({role, parentId = null, shop = null, modelId, title, ...fields}) {
    const session = {id:randomUUID(), role, parentId, shop, modelId, createdAt:Date.now(), history:[], ...fields,
      title:String(title || shop?.name || (role === 'manager' ? '管家' : '新会话')).slice(0,120)};
    save(session);
    return session;
  }
  function createManager({title, modelId, managedShops = []} = {}) {
    const checked = checkShops(null,managedShops);
    if (!checked.ok) return checked;
    const session = newSession({role:'manager', title, modelId, managedShops:checked.managedShops});
    refreshParents();
    return {ok:true, ...managerInfo(session)};
  }
  function setShops(id, requested, shopBusy = () => false) {
    const manager = get(id);
    if (manager.role !== 'manager') throw Error('请选择管家会话');
    const checked = checkShops(id,requested);
    if (!checked.ok) return checked;
    if (manager.managedShops.some(envId => !checked.managedShops.includes(envId) && shopBusy(envId))) throw Error('请等待该店当前派单完成');
    // Commit the only authoritative file before changing any live session object.
    writeJson(path.join(folder, `${id}.json`), {...manager, managedShops:checked.managedShops});
    manager.managedShops = checked.managedShops;
    refreshParents();
    return {ok:true, ...managerInfo(manager, readAvatarDataUrl(dir, manager.id))};
  }
  function createSession({role = 'chat', parentId = null, shop = null, modelId, title, managedShops, shopRole} = {}) {
    if (shopRole !== undefined && !shop) throw Error('子智能体必须绑定店铺');
    const explicitRole = shopRole !== undefined;
    if (shop) shopRole = resolveShopRole(shopRole).id;
    if (!['chat', 'manager'].includes(role)) throw Error('无效的会话角色');
    if (role === 'manager') {
      if (parentId || shop) throw Error('管家会话不能绑定店铺或上级');
      const result = createManager({title,modelId,managedShops});
      if (!result.ok) throw Error(result.message);
      return get(result.id);
    }
    if (parentId && !shop) throw Error('请指定管家负责的店铺');
    if (shop) {
      if (typeof shop.envId !== 'string' || !shop.envId.trim() || typeof shop.name !== 'string' || !shop.name.trim()) throw Error('请指定店铺名称及环境');
      shop = {envId:shop.envId.trim(), name:shop.name.trim()};
      const owner = owners.get(shop.envId);
      if (parentId && parentId !== owner?.id) throw Error(owner ? `「${shopLabel(shop.envId)}」归「${owner.title}」管理` : `「${shopLabel(shop.envId)}」尚未分配给管家`);
      parentId = owner?.id ?? null;
      for (const existing of sessions.values()) {
        if (!existing.shop || existing.taskParentId) continue;
        const sameName = existing.shop.name.toLowerCase() === shop.name.toLowerCase();
        if (existing.shop.envId !== shop.envId) {
          if (sameName) throw Error('该店铺子会话已绑定其他环境');
          continue;
        }
        if (!sameName) throw Error('该环境已绑定其他店铺');
        if (existing.shopRole === shopRole) return existing;
      }
      if (!explicitRole && removedShippers.has(shop.envId)) throw Error('请先为该店铺添加发货员');
      const knownShop = lookupShop(shop.envId);
      if (knownShop && knownShop.name.toLowerCase() !== shop.name.toLowerCase()) throw Error('店铺名称与已导入环境不符');
    }
    return newSession({role,parentId,shop,modelId,title,...(shop && {shopRole})});
  }
  function createTaskSession({parentSession, shopRole, modelId, title, taskMeta} = {}) {
    if (!parentSession?.id || !parentSession?.shop) throw Error('子智能体必须归属店铺角色');
    const resolvedRole = resolveShopRole(shopRole || parentSession.shopRole || 'shipper').id;
    return newSession({
      role: 'chat',
      parentId: parentSession.parentId ?? owners.get(parentSession.shop.envId)?.id ?? null,
      taskParentId: parentSession.id,
      shop: {envId: parentSession.shop.envId, name: parentSession.shop.name},
      shopRole: resolvedRole,
      modelId: modelId || parentSession.modelId,
      title: String(title || '子智能体').slice(0, 120),
      ...(taskMeta && {taskMeta}),
    });
  }
  function ensureShippers(shops, modelId) {
    const existing = new Set([...sessions.values()].filter(s => s.shopRole === 'shipper' && !s.taskParentId).map(s => s.shop.envId));
    for (const shop of shops) {
      if (!existing.has(shop.envId) && !removedShippers.has(shop.envId)) createSession({shop,modelId});
    }
  }
  function removeRole(id) {
    const s = get(id);
    if (!s.shop) throw Error('请选择店铺子智能体');
    const filename = path.join(folder, `${id}.json`);
    if (s.shopRole === 'shipper' && !s.taskParentId && !removedShippers.has(s.shop.envId)) {
      // Atomically replace its history with an opt-out so startup cannot recreate a removed shipper.
      writeJson(filename, {id, removedShipper:s.shop.envId});
      removedShippers.set(s.shop.envId, filename);
    } else fs.unlinkSync(filename);
    sessions.delete(id);
  }
  function forgetRemovedShipper(envId) {
    const filename = removedShippers.get(envId);
    if (filename) fs.rmSync(filename, {force:true});
    removedShippers.delete(envId);
  }
  return {sessions, get, save, ensureShippers, removeRole, forgetRemovedShipper, createSession, createTaskSession, createManager, setShops, listManagers:() => managers().map(manager=>managerInfo(manager, readAvatarDataUrl(dir, manager.id))), getSettings, loadCanvaMatches,saveCanvaMatch,getOrderDesign,saveOrderDesign,
    remove(id) { const s = get(id); fs.unlinkSync(path.join(folder, `${id}.json`)); sessions.delete(id); removeAvatarFile(dir,id); if (s.role === 'manager') refreshParents(); },
    saveSettings(input) {
      const maxSteps = input.maxSteps ?? getSettings().maxSteps;
      if (!Number.isSafeInteger(maxSteps) || maxSteps < 1) throw Error('最大工具步数必须是正整数');
      const permissions = validatePermissions(input.permissions ?? settings.permissions);
      const workspaceDir = input.workspaceDir === undefined ? settings.workspaceDir : ensureWorkspace(input.workspaceDir);
      const allowedClis = input.allowedClis === undefined ? settings.allowedClis : validateAllowedClis(input.allowedClis);
      const next = { maxSteps, workspaceDir, permissions, allowedClis };
      writeJson(file, next); settings = next; return getSettings();
    }
  };
}
