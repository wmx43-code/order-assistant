import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

function element(tag, textContent = '') {
  return {
    nodeType: 1, tag, textContent, childNodes: [], attributes: {}, events: {},
    classList: {toggle() {}},
    appendChild(node) { this.childNodes.push(node); this.textContent += node.textContent; },
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(name, handler) { this.events[name] = handler; },
  };
}
const window = {};
runInNewContext(readFileSync(new URL('./renderers.js',import.meta.url),'utf8'),{
  window,
  document:{createElement:element,createTextNode:text=>element('#text',text)},
});
const {renderToolCard} = window.OrderAssistant.ToolRenderers;

function find(node, predicate) {
  if (predicate(node)) return node;
  for (const child of node.childNodes) {
    const found = find(child,predicate);
    if (found) return found;
  }
}

test('折叠运行中的生图详情后，成功卡片仍直接显示缩略图和文件操作', async () => {
  const thumb = 'data:image/webp;base64,AAAA';
  const original = 'data:image/png;base64,BBBB';
  const part = {name:'generate_attachment_image',callId:'image',args:{prompt:'类实拍图'},status:'running'};
  const working = renderToolCard(part,{});
  working.childNodes[0].events.click();
  working.childNodes[0].events.click();
  assert.equal(part.expanded,false);

  const calls = [];
  let zoom;
  const completed = renderToolCard({...part,status:'ok',data:{path:'AI-result.png',dataUrl:thumb,width:640,height:480}}, {
    onGeneratedImageAction: async (...args) => { calls.push(args); return original; },
    onOpenLightbox: image => { zoom = image; },
  });
  const [, preview, details] = completed.childNodes;
  assert.equal(details.hidden,true);
  assert.equal(preview.hidden,undefined);
  const img = find(preview,node=>node.tag==='img');
  assert.equal(img.attributes.src,thumb);
  assert.deepEqual([img.attributes.width,img.attributes.height],['220','165']);
  await find(preview,node=>node.className==='screenshot-thumb-btn').events.click();
  assert.equal(zoom.src,original);
  await find(preview,node=>node.tag==='button'&&node.textContent==='打开原图').events.click();
  await find(preview,node=>node.tag==='button'&&node.textContent==='在文件夹中显示').events.click();
  assert.deepEqual(calls,[['image','preview'],['image','open'],['image','reveal']]);
});
