// Canva's design and download panel establish the physical dimensions. Read only
// the JPEG frame shape here so all metadata and compressed image bytes survive.
export function verifyPrintJpeg(jpg) {
  if (!Buffer.isBuffer(jpg) || jpg.length < 12 || jpg.readUInt16BE(0) !== 0xffd8 || jpg.readUInt16BE(jpg.length - 2) !== 0xffd9) {
    throw Error('Canva 未返回完整 JPG');
  }
  let width, height;
  for (let offset = 2; offset + 4 <= jpg.length && jpg[offset] === 0xff;) {
    const marker = jpg[offset + 1];
    const size = jpg.readUInt16BE(offset + 2);
    if (size < 2 || offset + 2 + size > jpg.length) throw Error('Canva JPG 格式无效');
    if ([0xc0, 0xc1, 0xc2].includes(marker) && size >= 8) {
      height = jpg.readUInt16BE(offset + 5);
      width = jpg.readUInt16BE(offset + 7);
    }
    if (marker === 0xda && width && height) {
      if (width !== height) throw Error(`Canva JPG 不是正方形（${width} × ${height}）`);
      return jpg;
    }
    offset += 2 + size;
  }
  throw Error('无法读取 Canva JPG 尺寸');
}
