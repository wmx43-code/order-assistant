import {actionDefinition} from './order-actions.mjs';
import {localTool} from './local-tools.mjs';
import {browserContext} from './browser-tools.mjs';
const str={type:'string'}, browser={type:'string',enum:['ads','edge']};
const define=(name,description,properties,required)=>({name,description,inputSchema:{type:'object',properties,required,additionalProperties:false}});
const file=(name,description,extra={},optional=[])=>define(name,description,{path:str,...extra},['path',...Object.keys(extra).filter(k=>!optional.includes(k))]);
const web=(name,description,extra={})=>define('browser_'+name,description,{browser,envId:str,...(name==='tabs'?{}:{tabId:str}),...extra},['browser',...(name==='switch_tab'?['tabId']:[]),...Object.keys(extra)]);
export const generalDefinitions=[
  actionDefinition,
  file('read_file','读取普通本地 UTF-8 文本。'),file('list_dir','列出本地目录内容。'),
  file('glob','递归查找相对路径匹配 glob 的文件。',{pattern:str}),file('grep','递归查找包含指定原文的文本行。',{pattern:str}),
  file('write_file','经用户确认，新建或覆盖本地 TXT、Markdown、CSV、TSV、LOG 文档。',{content:str}),
  file('edit_file','经用户确认，替换文档中唯一匹配的一段原文。',{oldText:str,newText:str}),
  define('run_powershell','经确认运行 Get-Date、Get-Location 或 echo/Write-Output 文本。',{command:str,cwd:str},['command']),
  web('tabs','列出 ADS 环境或专用 Edge 的标签页。多 ADS 环境须传 envId。'),web('snapshot','读取页面文字及元素引用，下次操作前使用最新快照。'),web('screenshot','捕获当前标签页截图并在本机显示。'),
  web('navigate','经确认打开网页。Canva 设计和项目、Etsy 商品、店小秘业务页按网址复用后台标签，缺少时新开，后续操作可省略 tabId。其他网址在指定标签页中打开。',{url:str}),web('switch_tab','经确认，在后台选定本轮的操作标签页，后续工具可省略 tabId。'),
  web('click','经确认点击快照中的元素，element 为 ref。',{element:str}),web('type','经确认在普通输入框填写文本，element 为 ref。',{element:str,value:str}),
  web('select','经确认按选项值选择，element 为 ref。',{element:str,value:str}),web('press_key','经确认向指定元素发送 Enter、Escape、ArrowUp 或 ArrowDown。',{element:str,key:str}),
  web('scroll','经确认垂直滚动，amount 为带正负号的像素数。',{amount:{type:'integer'}})
];
const byName=new Map(generalDefinitions.map(d=>[d.name,d]));
export function generalContext(serial, workspace, onOrderControl) {
  const browse=browserContext(serial,onOrderControl);
  return async function execute(name,args,signal,permit) {
    const spec=byName.get(name)?.inputSchema;
    if(!spec || !args || typeof args!=='object' || Array.isArray(args) || spec.required.some(k=>!Object.hasOwn(args,k))) throw Error('工具名称或参数无效');
    for(const [key,value] of Object.entries(args)) {
      const prop=Object.hasOwn(spec.properties,key) && spec.properties[key];
      if(!prop || (prop.type==='integer' ? !Number.isInteger(value) : typeof value!=='string' || value.length>64000) || prop.enum && !prop.enum.includes(value)) throw Error('工具参数无效');
    }
    return name.startsWith('browser_') ? browse(name,args,permit,signal) : localTool(name,args,permit,signal,workspace);
  };
}
