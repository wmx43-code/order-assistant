import test from 'node:test';
import assert from 'node:assert/strict';
import { documentTime, resolveBidiTab } from './bidi.mjs';

test('上一个 BiDi 会话的标签 id 不能用，要按网址和文档时间对上当前会话', async () => {
  const session = {
    async tabs() {
      return [
        { id: 'new-a', url: 'https://www.etsy.com/messages?ref=seller-platform-mcnav' },
        { id: 'new-b', url: 'https://www.etsy.com/messages?ref=seller-platform-mcnav' },
        { id: 'new-c', url: 'https://www.etsy.com/listing/1' },
      ];
    },
    async evaluate(id, expression) {
      assert.match(expression, /timeOrigin/);
      return id === 'new-b' ? '170000' : '160000';
    },
  };
  const found = await resolveBidiTab(session, {
    id: 'old-dead',
    url: 'https://www.etsy.com/messages?ref=seller-platform-mcnav',
    time: '170000',
  });
  assert.equal(found.id, 'new-b');
  const same = await resolveBidiTab(session, { id: 'new-c', url: 'https://example.test/' });
  assert.equal(same.id, 'new-c');
  const only = await resolveBidiTab(session, { url: 'https://www.etsy.com/listing/1' });
  assert.equal(only.id, 'new-c');
  assert.equal(await resolveBidiTab(session, { id: 'gone', url: 'https://www.etsy.com/messages/999' }), null);
});

test('相同网址有多张标签时，对不上文档时间就不乱选', async () => {
  const session = {
    async tabs() {
      return [
        { id: 'a', url: 'https://www.etsy.com/messages' },
        { id: 'b', url: 'https://www.etsy.com/messages' },
      ];
    },
    async evaluate() { return '1'; },
  };
  assert.equal(await resolveBidiTab(session, { url: 'https://www.etsy.com/messages' }), null);
  await assert.rejects(
    () => resolveBidiTab(session, { url: 'https://www.etsy.com/messages', time: '1' }),
    error => error.code === 'BIDI_TAB_AMBIGUOUS',
  );
});

test('读不到文档时间就当没有，避免拿错标签', async () => {
  assert.equal(await documentTime({ async evaluate() { throw Error('no such frame'); } }, 'c'), null);
  assert.equal(await documentTime({ async evaluate() { return '42'; } }, 'c'), '42');
  assert.equal(await documentTime({ async evaluate() { return ''; } }, 'c'), null);
});
