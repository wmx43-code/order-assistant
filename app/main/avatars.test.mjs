// 管家头像单元测试：图片校验/裁剪用假 nativeImage，文件写入用临时 userData 目录，不启动 Electron。
// 运行：node --test app/main/avatars.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  AVATAR_SIZE, MAX_AVATAR_BYTES, avatarFilePath, checkAvatarFile, cropRect, readAvatarDataUrl,
  removeAvatarFile, saveAvatarFromFile, squareAvatarPng,
} from './avatars.mjs';
import { openStore } from './store.mjs';

async function tempDir() {
  return fsp.mkdtemp(path.join(os.tmpdir(), 'avatar-test-'));
}

function fakeNativeImage({ width = 1024, height = 512, empty = false, png = Buffer.from('avatar-png') } = {}) {
  const calls = { buffer: null, crop: null, resize: null };
  const image = {
    isEmpty: () => empty,
    getSize: () => ({ width, height }),
    crop(rect) { calls.crop = rect; return image; },
    resize(options) { calls.resize = options; return image; },
    toPNG: () => png,
  };
  return { nativeImage: { createFromBuffer(buffer) { calls.buffer = buffer; return image; } }, calls };
}

test('居中裁方：横图、竖图和方图', () => {
  assert.deepEqual(cropRect(1024, 512), { x: 256, y: 0, width: 512, height: 512 });
  assert.deepEqual(cropRect(512, 1024), { x: 0, y: 256, width: 512, height: 512 });
  assert.deepEqual(cropRect(800, 800), { x: 0, y: 0, width: 800, height: 800 });
  assert.throws(() => cropRect(0, 100), /尺寸/);
});

test('头像文件格式与大小限制', async () => {
  const dir = await tempDir();
  try {
    const png = path.join(dir, 'avatar.png');
    fs.writeFileSync(png, Buffer.alloc(32));
    assert.equal(checkAvatarFile(png), 32);
    const jpg = path.join(dir, 'avatar.JPG');
    fs.writeFileSync(jpg, Buffer.alloc(32));
    assert.equal(checkAvatarFile(jpg), 32);

    const gif = path.join(dir, 'avatar.gif');
    fs.writeFileSync(gif, Buffer.alloc(32));
    assert.throws(() => checkAvatarFile(gif), /仅支持 PNG、JPEG/);
    assert.throws(() => checkAvatarFile(path.join(dir, 'missing.png')), /找不到/);
    assert.throws(() => checkAvatarFile(''), /请选择图片/);
    const empty = path.join(dir, 'empty.png');
    fs.writeFileSync(empty, Buffer.alloc(0));
    assert.throws(() => checkAvatarFile(empty), /空的/);

    const big = path.join(dir, 'big.png');
    fs.writeFileSync(big, Buffer.alloc(64));
    assert.throws(() => checkAvatarFile(big, { maxBytes: 63 }), /63 字节/);
    assert.ok(MAX_AVATAR_BYTES >= 1024 * 1024);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('图片裁成 256 方图并输出 PNG', () => {
  const { nativeImage, calls } = fakeNativeImage();
  const png = squareAvatarPng(nativeImage, Buffer.from('src'));
  assert.equal(png.toString(), 'avatar-png');
  assert.deepEqual(calls.crop, { x: 256, y: 0, width: 512, height: 512 });
  assert.deepEqual(calls.resize, { width: AVATAR_SIZE, height: AVATAR_SIZE, quality: 'best' });
  assert.equal(AVATAR_SIZE, 256);

  assert.throws(() => squareAvatarPng(fakeNativeImage({ empty: true }).nativeImage, Buffer.from('src')), /无法识别/);
  assert.throws(() => squareAvatarPng(fakeNativeImage({ width: 9000, height: 9000 }).nativeImage, Buffer.from('src')), /尺寸过大/);
  assert.throws(() => squareAvatarPng(fakeNativeImage().nativeImage, Buffer.alloc(0)), /空的/);
});

test('头像写入 userData/avatars，可读取、覆盖和删除', async () => {
  const dir = await tempDir();
  try {
    const id = randomUUID();
    const source = path.join(dir, 'source.png');
    fs.writeFileSync(source, Buffer.from('raw'));

    const first = saveAvatarFromFile({ userDataDir: dir, managerId: id, filePath: source, nativeImage: fakeNativeImage({ png: Buffer.from('png-1') }).nativeImage });
    const file = path.join(dir, 'avatars', `${id}.png`);
    assert.equal(first.ok, true);
    assert.equal(first.avatar, `data:image/png;base64,${Buffer.from('png-1').toString('base64')}`);
    assert.deepEqual(fs.readFileSync(file), Buffer.from('png-1'));
    assert.equal(readAvatarDataUrl(dir, id), first.avatar);
    assert.equal(avatarFilePath(dir, id), file);

    const second = saveAvatarFromFile({ userDataDir: dir, managerId: id, filePath: source, nativeImage: fakeNativeImage({ png: Buffer.from('png-2') }).nativeImage });
    assert.equal(readAvatarDataUrl(dir, id), second.avatar);
    assert.deepEqual(fs.readFileSync(file), Buffer.from('png-2'));

    removeAvatarFile(dir, id);
    assert.equal(fs.existsSync(file), false);
    assert.equal(readAvatarDataUrl(dir, id), null);
    assert.throws(() => avatarFilePath(dir, '../../evil'), /管家 ID 无效/);
    assert.equal(readAvatarDataUrl(dir, 'not-a-valid-session-id'), null);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('管家列表带头像；换图、清空与删除管家时清理文件', async () => {
  const dir = await tempDir();
  try {
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ workspaceDir: dir }));
    const store = openStore(dir);
    const manager = store.createManager({ title: '北区管家', managedShops: ['north'] });
    assert.equal(manager.ok, true);
    assert.equal(manager.avatar, null);
    assert.deepEqual(store.listManagers(), [{ id: manager.id, title: '北区管家', managedShops: ['north'], avatar: null }]);

    const source = path.join(dir, 'source.png');
    fs.writeFileSync(source, Buffer.from('raw'));
    const saved = saveAvatarFromFile({ userDataDir: dir, managerId: manager.id, filePath: source, nativeImage: fakeNativeImage({ png: Buffer.from('png-1') }).nativeImage });
    assert.equal(store.listManagers()[0].avatar, saved.avatar);
    assert.equal(store.setShops(manager.id, ['north', 'south']).avatar, saved.avatar);

    const reopened = openStore(dir);
    assert.equal(reopened.listManagers()[0].avatar, saved.avatar);

    const file = path.join(dir, 'avatars', `${manager.id}.png`);
    assert.equal(fs.existsSync(file), true);
    store.remove(manager.id);
    assert.equal(fs.existsSync(file), false);
    assert.deepEqual(store.listManagers(), []);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});
