// 极简只读 ZIP 读取器：只给 xlsx 解析用。
// 通过中央目录定位条目，按需 read 指定 byte range，不把整个文件读进内存。
// 支持 store(0) 和 deflate(8)，不支持 ZIP64/加密；遇到就抛明确错误。
import { open } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

// FileHandle.read 返回 { bytesRead, buffer }，且一次可能读不满；这里循环读够。
async function readExact(fh, buffer, offset, length, position) {
  let done = 0;
  while (done < length) {
    const { bytesRead } = await fh.read(buffer, offset + done, length - done, position + done);
    if (!bytesRead) break;
    done += bytesRead;
  }
  return done;
}

function findEocd(tail) {
  // EOCD 固定 22 字节，后面最多跟 65535 字节注释；从后往前找。
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === EOCD_SIG) return i;
  }
  return -1;
}

function parseCentralDirectory(cd) {
  const entries = new Map();
  let p = 0;
  while (p + 46 <= cd.length) {
    if (cd.readUInt32LE(p) !== CD_SIG) break;
    const flags = cd.readUInt16LE(p + 8);
    const method = cd.readUInt16LE(p + 10);
    const compSize = cd.readUInt32LE(p + 20);
    const uncompSize = cd.readUInt32LE(p + 24);
    const nameLen = cd.readUInt16LE(p + 28);
    const extraLen = cd.readUInt16LE(p + 30);
    const commentLen = cd.readUInt16LE(p + 32);
    const localOffset = cd.readUInt32LE(p + 42);
    const name = cd.toString(flags & 0x800 ? 'utf8' : 'latin1', p + 46, p + 46 + nameLen);
    entries.set(name, { name, method, compSize, uncompSize, localOffset, flags });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

// 返回 Map<条目名, Buffer>；只读取 names 里列出的条目。
export async function readZipEntries(filePath, names) {
  const wanted = [...new Set((names || []).filter(Boolean))];
  const result = new Map();
  if (!wanted.length) return result;
  const fh = await open(filePath, 'r');
  try {
    const stat = await fh.stat();
    if (!stat.isFile()) throw new Error(`不是文件：${filePath}`);
    const size = stat.size;
    if (size < 22) throw new Error(`不是有效的 ZIP 文件：${filePath}`);

    // EOCD 最多需要尾部 22 + 65535 字节；文件更小就整个尾部读完。
    const tailLen = Math.min(size, 22 + 0xffff);
    const tail = Buffer.alloc(tailLen);
    const tailRead = await readExact(fh, tail, 0, tailLen, size - tailLen);
    if (tailRead !== tailLen) throw new Error(`ZIP 尾部读取不完整：${filePath}`);
    const eocd = findEocd(tail);
    if (eocd < 0) throw new Error(`ZIP 缺少中央目录结尾记录：${filePath}`);
    const cdCount = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);
    if (cdCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      throw new Error('暂不支持 ZIP64 格式的产品表');
    }
    if (cdOffset + cdSize > size) throw new Error(`ZIP 中央目录越界：${filePath}`);

    const cd = Buffer.alloc(cdSize);
    const cdRead = await readExact(fh, cd, 0, cdSize, cdOffset);
    if (cdRead !== cdSize) throw new Error(`ZIP 中央目录读取不完整：${filePath}`);
    const entries = parseCentralDirectory(cd);

    for (const name of wanted) {
      const entry = entries.get(name);
      if (!entry) continue;
      if (entry.method !== 0 && entry.method !== 8) {
        throw new Error(`ZIP 条目 ${name} 使用了不支持的压缩方式 ${entry.method}`);
      }
      const local = Buffer.alloc(30);
      const got = await readExact(fh, local, 0, 30, entry.localOffset);
      if (got < 30 || local.readUInt32LE(0) !== LOCAL_SIG) {
        throw new Error(`ZIP 条目 ${name} 的本地头损坏`);
      }
      const nameLen = local.readUInt16LE(26);
      const extraLen = local.readUInt16LE(28);
      const dataStart = entry.localOffset + 30 + nameLen + extraLen;
      if (dataStart + entry.compSize > size) throw new Error(`ZIP 条目 ${name} 数据越界`);
      const compressed = Buffer.alloc(entry.compSize);
      if (entry.compSize) {
        const dataRead = await readExact(fh, compressed, 0, entry.compSize, dataStart);
        if (dataRead !== entry.compSize) throw new Error(`ZIP 条目 ${name} 数据读取不完整`);
      }
      const raw = entry.method === 0 ? compressed : inflateRawSync(compressed);
      if (entry.uncompSize && raw.length !== entry.uncompSize) {
        throw new Error(`ZIP 条目 ${name} 解压长度不符（${raw.length} != ${entry.uncompSize}）`);
      }
      result.set(name, raw);
    }
    return result;
  } finally {
    await fh.close();
  }
}
