const { contextBridge, ipcRenderer } = require('electron');

// runOrderActions({sessionId, envId, orderIds, action: 'audit' | 'ship'}) reports via onEvent.
const api = {};
for (const method of ['listModels', 'rescanClis', 'listSessions', 'createSession', 'runShopTask', 'deleteSession', 'renameSession', 'setSessionModel', 'setSessionEffort', 'getHistory', 'send', 'stop', 'decidePermission', 'getStatus', 'getOrderStates', 'getOrderDetail', 'runOrderAction', 'runOrderActions', 'openDxmEdge', 'getSettings', 'saveSettings', 'getShopSettings', 'setShopSettings', 'listShopListings', 'pickListingExampleImage', 'saveListingExample', 'listWorkspace', 'openWorkspacePath', 'revealWorkspacePath', 'chooseWorkspaceDir']) {
  api[method] = (...args) => ipcRenderer.invoke(`agent:${method}`, ...args);
}
api.skills = {
  list: () => ipcRenderer.invoke('agent:listSkills'),
  read: name => ipcRenderer.invoke('agent:readSkill', name),
};
api.shopRoles = {
  list: () => ipcRenderer.invoke('agent:roleCatalog'),
  panel: (sessionId, action, payload) => ipcRenderer.invoke('agent:rolePanel', sessionId, action, payload),
};
api.review = {
  run: options => ipcRenderer.invoke('agent:reviewRun', options),
  choose: (packageId, choices, cardId) => ipcRenderer.invoke('agent:reviewChoose', packageId, choices, cardId),
  confirm: (cardId, packageIds) => ipcRenderer.invoke('agent:reviewConfirm', cardId, packageIds),
};
// 仓库组勾选后把「运单号申请成功」的自营仓库包裹移入待打单；主进程按会话绑定店铺后回读确认。
api.warehouse = {
  move: options => ipcRenderer.invoke('agent:warehouseMove', options),
};
api.declareSettings = {
  get: () => ipcRenderer.invoke('agent:declareSettingsGet'),
  set: settings => ipcRenderer.invoke('agent:declareSettingsSet', settings),
  reset: () => ipcRenderer.invoke('agent:declareSettingsReset'),
};
api.logisticsSettings = {
  get: () => ipcRenderer.invoke('agent:logisticsSettingsGet'),
  set: settings => ipcRenderer.invoke('agent:logisticsSettingsSet', settings),
  reset: () => ipcRenderer.invoke('agent:logisticsSettingsReset'),
  providers: orderId => ipcRenderer.invoke('agent:logisticsProviders', orderId),
};
// import() 在主进程打开文件选择框；返回 {canceled:true} 表示用户取消，否则返回导入后的 status()。
api.productSheet = {
  status: () => ipcRenderer.invoke('agent:productSheetStatus'),
  import: () => ipcRenderer.invoke('agent:productSheetImport'),
};
api.generatedImageAction = (sessionId, callId, action) => ipcRenderer.invoke('agent:generatedImageAction',sessionId,callId,action);
api.etsyListingVerification = (sessionId, verificationId, action) => ipcRenderer.invoke('agent:etsyListingVerification',sessionId,verificationId,action);
api.attachments = {
  pick: () => ipcRenderer.invoke('agent:pickAttachments'),
  save: file => ipcRenderer.invoke('agent:saveAttachment', file),
  preview: id => ipcRenderer.invoke('agent:previewAttachment', id),
};
api.managers = {
  list: () => ipcRenderer.invoke('agent:listManagers'),
  create: options => ipcRenderer.invoke('agent:createManager', options),
  remove: managerId => ipcRenderer.invoke('agent:removeManager', managerId),
  setShops: (managerId, envIds) => ipcRenderer.invoke('agent:setManagerShops', managerId, envIds),
  pickAvatar: managerId => ipcRenderer.invoke('agent:pickManagerAvatar', managerId),
  clearAvatar: managerId => ipcRenderer.invoke('agent:clearManagerAvatar', managerId),
};
api.browser = {
  status: () => ipcRenderer.invoke('agent:browserStatus'),
  open: () => ipcRenderer.invoke('agent:browserOpen'),
};
api.updater = {
  status: () => ipcRenderer.invoke('agent:getUpdateStatus'),
  check: () => ipcRenderer.invoke('agent:checkUpdate'),
  download: () => ipcRenderer.invoke('agent:downloadUpdate'),
  cancelDownload: () => ipcRenderer.invoke('agent:cancelUpdateDownload'),
  install: () => ipcRenderer.invoke('agent:installUpdate'),
  updateAndRestart: () => ipcRenderer.invoke('agent:updateAndRestart'),
  openDownload: kind => ipcRenderer.invoke('agent:openUpdateDownload', kind),
};
if (typeof process !== 'undefined' && process.platform === 'darwin') {
  api.updater.buildLocalMac = () => ipcRenderer.invoke('agent:buildLocalMac');
}
api.connectors = {
  get: refresh => ipcRenderer.invoke('agent:getConnectors', refresh),
  saveCliConfig: payload => ipcRenderer.invoke('agent:saveCliConfig', payload),
  pickCliPath: id => ipcRenderer.invoke('agent:pickCliPath', id),
  installCli: id => ipcRenderer.invoke('agent:installCli', id),
  loginCli: id => ipcRenderer.invoke('agent:loginCli', id),
  openCliDocs: id => ipcRenderer.invoke('agent:openCliDocs', id),
  saveApiProvider: payload => ipcRenderer.invoke('agent:saveApiProvider', payload),
  deleteApiProvider: id => ipcRenderer.invoke('agent:deleteApiProvider', id),
  testApiProvider: payload => ipcRenderer.invoke('agent:testApiProvider', payload),
};
api.automations = {
  create: (managerId,row) => ipcRenderer.invoke('agent:createAutomation',managerId,row),
  list: managerId => ipcRenderer.invoke('agent:listAutomations', managerId),
  setEnabled: (id, enabled) => ipcRenderer.invoke('agent:setAutomationEnabled', id, enabled),
  runNow: id => ipcRenderer.invoke('agent:runAutomationNow', id),
  remove: id => ipcRenderer.invoke('agent:removeAutomation', id),
  onChanged: callback => subscribe('automations:changed',callback),
};
api.manager = {
  stopTask: (managerId,sessionId,includeChildren) => ipcRenderer.invoke('agent:stopManagerTask',managerId,sessionId,includeChildren),
  inbox: managerId => ipcRenderer.invoke('agent:managerInbox',managerId),
  review: (managerId,childId,id,action,payload) => ipcRenderer.invoke('agent:managerReview',managerId,childId,id,action,payload),
  items: managerId => ipcRenderer.invoke('agent:managerItems', managerId),
  onItemsChanged: callback => subscribe('manager:items-changed',callback),
};
api.shops = {
  list: () => ipcRenderer.invoke('shops:list'),
  remove: envId => ipcRenderer.invoke('agent:removeShop', envId),
  detect: () => ipcRenderer.invoke('agent:shopDetect'),
  detectAndImport: (envId, openOrdersPage = false) => ipcRenderer.invoke('shops:detectAndImport', { envId, openOrdersPage: openOrdersPage === true }),
  refresh: envId => ipcRenderer.invoke('shops:refresh', envId),
};
function subscribe(channel,callback) {
  if (typeof callback !== 'function') throw new TypeError('需要事件处理函数');
  const handler = (_event, message) => callback(message);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}
api.onEvent = callback => subscribe('agent:event',callback);
if (typeof process !== 'undefined' && ['win32', 'darwin'].includes(process.platform)) {
  api.windowBar = {
    platform: process.platform,
    theme: dark => ipcRenderer.invoke('agent:setCaptionTheme', dark),
  };
}
contextBridge.exposeInMainWorld('agentApi', api);
