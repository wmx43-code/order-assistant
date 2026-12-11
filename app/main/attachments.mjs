import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const maxFileSize = 20 * 1024 * 1024;
export const maxAttachments = 10;
const types = {png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', webp:'image/webp', gif:'image/gif', bmp:'image/bmp', avif:'image/avif', svg:'image/svg+xml', tif:'image/tiff', tiff:'image/tiff', heic:'image/heic', txt:'text/plain', log:'text/plain', csv:'text/csv', json:'application/json', md:'text/markdown', pdf:'application/pdf', xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'};
const textFile = /\.(?:txt|csv|json|md|log)$/i;
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;
function fileName(name) {
  if (typeof name !== 'string' || !name.trim() || name.length > 255 || /[<>:"/\\|?*\x00-\x1f]|[ .]$/.test(name) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)) throw Error('附件文件名无效');
  return name;
}
function checkSize(bytes) {
  if (bytes > maxFileSize) throw Error('单个附件最多 20 MiB');
}
function checkCount(list) {
  if (!Array.isArray(list) || list.length > maxAttachments) throw Error('每条消息最多 10 个附件');
}
function scaledImage(image, limit) {
  if (image.isEmpty()) throw Error('无法读取此图片，请转为 PNG 或 JPEG');
  const {width,height} = image.getSize();
  return Math.max(width,height) <= limit ? image : image.resize(width >= height ? {width:limit} : {height:limit});
}

export function attachmentStore(userData, nativeImage) {
  const root = path.join(userData,'attachments');
  function location({id,name}) {
    if (typeof id !== 'string' || !uuid.test(id)) throw Error('附件 ID 无效');
    return path.join(root,id,fileName(name));
  }
  async function persist(name, suppliedMime, bytes) {
    fileName(name);
    checkSize(bytes.length);
    const extension = path.extname(name).slice(1).toLowerCase();
    const mime = Object.hasOwn(types,extension) ? types[extension] : typeof suppliedMime === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(suppliedMime) ? suppliedMime.toLowerCase() : 'application/octet-stream';
    const id = randomUUID();
    const meta = {id, name, mime, size:bytes.length, kind:mime.startsWith('image/') ? 'image' : 'file'};
    await mkdir(root,{recursive:true,mode:0o700});
    const dir = path.join(root,id);
    await mkdir(dir,{mode:0o700});
    try {
      await writeFile(location(meta),bytes,{flag:'wx',mode:0o600});
      await writeFile(dir+'.json',JSON.stringify(meta),{flag:'wx',mode:0o600});
      return meta;
    } catch (err) { await rm(dir,{recursive:true,force:true}); await rm(dir+'.json',{force:true}); throw err; }
  }
  async function save({name,mime,dataBase64} = {}) {
    fileName(name);
    if (typeof dataBase64 !== 'string') throw Error('附件 Base64 数据无效');
    if (dataBase64.length > 4 * Math.ceil(maxFileSize/3)) throw Error('单个附件最多 20 MiB');
    const padding = dataBase64.indexOf('=');
    if (dataBase64.length % 4 || /[^A-Za-z0-9+/=]/.test(dataBase64) || (padding >= 0 && !/^={1,2}$/.test(dataBase64.slice(padding)))) throw Error('附件 Base64 数据无效');
    const bytes = Buffer.from(dataBase64,'base64');
    return persist(name,mime,bytes);
  }
  async function pick(paths) {
    checkCount(paths);
    const saved = [];
    try {
      for (const source of paths) {
        const handle = await open(source,'r');
        try {
          const stat = await handle.stat();
          if (!stat.isFile()) throw Error('请选择普通文件');
          checkSize(stat.size);
          // Read only the measured range, including one byte to detect growth.
          const bytes = Buffer.alloc(stat.size + 1);
          let total = 0;
          while (total < bytes.length) {
            const {bytesRead} = await handle.read(bytes,total,bytes.length-total,total);
            if (!bytesRead) break;
            total += bytesRead;
          }
          if (total !== stat.size) throw Error('附件读取期间已改变，请重新选择');
          saved.push(await persist(path.basename(source),null,bytes.subarray(0,total)));
        } finally { await handle.close(); }
      }
    } catch (error) {
      for (const {id} of saved) { await rm(path.join(root,id),{recursive:true,force:true}); await rm(path.join(root,id+'.json'),{force:true}); }
      throw error;
    }
    return saved;
  }
  async function resolve(id) {
    if (typeof id !== 'string' || !uuid.test(id)) throw Error('附件 ID 无效');
    const meta = JSON.parse(await readFile(path.join(root,id+'.json'),'utf8').catch(()=>{ throw Error('找不到附件，请重新选择'); }));
    if (meta.id !== id) throw Error('附件元数据无效');
    const stat = await lstat(location(meta));
    if (!stat.isFile() || stat.size !== meta.size) throw Error('本地附件已改变，请重新选择');
    checkSize(stat.size);
    return meta;
  }
  async function resolveAll(ids) {
    checkCount(ids);
    return Promise.all(ids.map(resolve));
  }
  async function preview(id) {
    const meta = await resolve(id);
    if (meta.kind !== 'image') return null;
    return scaledImage(nativeImage.createFromBuffer(await readFile(location(meta))),512).toDataURL();
  }
  async function promptBlocks(attachments, caps, model) {
    if (attachments.some(a=>a.kind==='image') && !caps.image) throw Error(`当前模型 ${model} 不支持图片，请换模型`);
    const blocks = [];
    for (const meta of attachments) {
      const file = location(meta), uri = pathToFileURL(file).href;
      if (meta.kind === 'image') {
        const image = scaledImage(nativeImage.createFromBuffer(await readFile(file)),2000);
        const png = image.toPNG();
        const useJpeg = png.length > 4 * 1024 * 1024;
        const bytes = useJpeg ? image.toJPEG(85) : png;
        blocks.push({type:'text',text:`[附件: ${meta.name}]`},{type:'image',mimeType:useJpeg ? 'image/jpeg' : 'image/png',data:bytes.toString('base64')});
      } else if (caps.embeddedContext && textFile.test(meta.name) && meta.size <= 200 * 1024) {
        blocks.push({type:'resource',resource:{uri,mimeType:meta.mime,text:await readFile(file,'utf8')}});
      } else {
        blocks.push({type:'text',text:`[附件: ${meta.name} ${file}]`},{type:'resource_link',uri,name:meta.name,mimeType:meta.mime,size:meta.size});
      }
    }
    return blocks;
  }
  return {save,pick,resolveAll,preview,promptBlocks,location};
}
