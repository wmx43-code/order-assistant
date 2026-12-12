import * as kefu from './kefu.mjs';
import * as meishu from './meishu.mjs';
import { maxAttachments } from './attachments.mjs';
import { runPanelSkill } from './skills/index.mjs';
import { AI_MOCKUP_SLOTS } from '../../lib/meishu-ai-image.mjs';

const mockupSlotKeys = AI_MOCKUP_SLOTS.map(slot=>slot.slotKey);

const panelSkills = {
  meishu:{prepareMockup:'art-mockup-set',generateMockup:'art-mockup-set',regenerateMockupSlots:'art-mockup-revise'},
  kefu:{redraft:'kefu-draft',agree:'kefu-draft'},
};

export const regenerateMockupTool = {
  name:'meishu_regenerate_mockup_slots',
  description:'按意见重绘本店方案已保存的指定 AI 图位，在应用确认卡批准后开始。',
  requiresUserTurn:true,
  inputSchema:{type:'object',required:['designId','slotKeys','feedback'],additionalProperties:false,properties:{
    designId:{type:'string'},slotKeys:{type:'array',minItems:1,maxItems:mockupSlotKeys.length,items:{type:'string',enum:mockupSlotKeys},
      description:AI_MOCKUP_SLOTS.map(slot=>`${slot.slotKey}=${slot.shortLabel}`).join('、')},
    baseVersion:{type:'integer',minimum:1},feedback:{type:'string',minLength:1,maxLength:600},
  }},
  async run({sessionId,shop,args,signal,permit,event}) {
    const {designId,slotKeys,baseVersion,feedback} = args;
    if (typeof designId !== 'string' || !designId || !Array.isArray(slotKeys) || !slotKeys.length || slotKeys.length > mockupSlotKeys.length ||
        slotKeys.some(key=>!mockupSlotKeys.includes(key)) || typeof feedback !== 'string' || !feedback.trim() || feedback.length > 600 ||
        baseVersion !== undefined && (!Number.isSafeInteger(baseVersion) || baseVersion < 1)) {
      throw Error('请指定方案、AI 图位和修改意见');
    }
    await permit('cli','按意见重新生成所选效果图',{方案:designId,版本:baseVersion ?? '最新',图位:slotKeys.join('、'),意见:feedback});
    signal.throwIfAborted();
    const {plan,mockup,partialFailure} = await meishu.regenerateDesignPlanMockupSlots({
      sessionId,shop,designId,slotKeys,baseVersion,feedback,confirm:true,signal,event,
    });
    const summary = {designId:plan.id,version:mockup.version,revision:mockup.revision,partialFailure,failedItems:mockup.failedItems};
    return {data:summary,summary};
  },
};

export const attachmentImageTool = {
  name: 'generate_attachment_image',
  description: '使用本机 Codex CLI 按用户要求生成一张图片。美术使用参考图时会核对每件产品的结构与样式，通过后保存并显示预览。references 可指定本会话的附件或工作区图片，也可传空数组纯文字生图。其他会话用 attachmentIndex 选择本轮的一张附件。',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['prompt'],
    properties: {
      prompt: {type:'string', description:'忠实转述用户要求的画面和要保留或修改的内容'},
      attachmentIndex: {type:'integer', minimum:1, description:'参考图片在本轮附件列表中的位置，从 1 开始。与 references 二选一'},
      references: {
        type:'array', maxItems:maxAttachments,
        description:'仅美术使用。省略时，若本轮有且仅有一张图则使用该图，若本轮无图则纯文字生图。要明确不使用参考图请传空数组。',
        items:{type:'object', additionalProperties:false, minProperties:1, maxProperties:1, properties:{
          attachmentName:{type:'string', description:'本会话中上传的图片文件名，可引用历史轮次'},
          attachmentNumber:{type:'integer', minimum:1, description:'从本会话开头起累计的图片序号，从 1 开始，只计图片'},
          workspacePath:{type:'string', description:'当前店铺工作区内的图片相对路径'},
        }},
      },
    },
  },
};

export const shopRoles = {
  shipper: {
    id:'shipper', name:'发货员', icon:'Truck', panel:'orders',
    prompt: ({orderPrompt, identity, aliases}) => `会话角色是店铺 ${JSON.stringify(identity)} 的发货员。${aliases}订单业务仅限本店，不能切换环境。店小秘状态查询以本店订单面板为准。\n${orderPrompt}`,
    tools: ({definitions, reviewTool}) => [...definitions.filter(d=>d.name !== 'ads_list_envs').map(d=>d.name), reviewTool.name],
  },
  kefu: {id:'kefu', name:'客服', icon:'MessagesSquare', panel:'kefu', ...kefu,
    tools: kefu.tools.map(tool => ({...tool, readOnly:['kefu_recent','kefu_thread'].includes(tool.name)})),
    awaitingUser: session => session.roleUnread > 0,
    prompt: ({identity}) => `会话角色是店铺 ${JSON.stringify(identity)} 的 Etsy 客服。明确要求读取买家对话或准备回复卡时使用客服 skill。用户提供的文本可以直接翻译或起草回复。`},
  meishu: {id:'meishu', name:'美术', icon:'Palette', panel:'meishu', ...meishu,
    tools: [...meishu.tools.map(tool => ({...tool,
      readOnly:['meishu_list_themes','meishu_list_own_catalog','meishu_list_designs'].includes(tool.name),
      requiresUserTurn:['meishu_confirm_sku_match','meishu_generate_mockup'].includes(tool.name)})), regenerateMockupTool],
    prompt: ({identity}) => `会话角色是店铺 ${JSON.stringify(identity)} 的美术。已有方案整套效果图、重绘某张方案图、独立生图各有对应 skill。趋势和方案管理按用户要求使用现有工具。区别已核实的销售数据和设计建议。`},
};
export function resolveShopRole(id = 'shipper') {
  if (!Object.hasOwn(shopRoles,id)) throw Error('未知店铺子智能体');
  return shopRoles[id];
}
export const roleCatalog = () => Object.values(shopRoles).map(({id,name,icon,panel}) => ({id,name,icon,panel}));
export function rolePanelMethods(store, emit) {
  const handlers = new Map();
  for (const role of Object.values(shopRoles)) {
    const actions = new Map();
    handlers.set(role.id, actions);
    role.registerIpc?.({
      handle(name, fn) { actions.set(name, fn); },
      sessions: () => [...store.sessions.values()].filter(s => s.shop && s.shopRole === role.id),
      createChildSession(parentSession, opts = {}) {
        const created = store.createTaskSession({
          parentSession,
          shopRole: role.id,
          modelId: opts.modelId || parentSession.modelId,
          title: opts.title,
          taskMeta: opts.taskMeta,
        });
        emit(null, { type: 'sessions-changed' });
        return created;
      },
      saveSession(session) {
        store.save(session);
      },
      emitSessionEvent(sessionId, payload) {
        emit(sessionId, payload);
      },
      notify(sessionId, data = {}, unread) {
        const session = store.sessions.get(sessionId);
        if (!session?.shop || session.shopRole !== role.id) return;
        if (Number.isSafeInteger(unread) && unread >= 0) { session.roleUnread = unread; store.save(session); }
        emit(sessionId, {type:'shop-role-update', data, unread:session.roleUnread || 0});
      },
    });
  }
  return {
    roleCatalog,
    rolePanel(sessionId, name, payload) {
      const session = store.get(sessionId);
      const action = handlers.get(session.shopRole)?.get(name);
      if (!session.shop || !action) throw Error('当前子智能体未提供此操作');
      const parentSession = session.taskParentId ? store.sessions.get(session.taskParentId) || session : session;
      const run = () => action({session: parentSession, callerSession: session, shop: session.shop, payload});
      const skill = panelSkills[session.shopRole]?.[name];
      return skill ? runPanelSkill(session,skill,emit,run) : run();
    },
  };
}
