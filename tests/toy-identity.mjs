import test from 'node:test';
import assert from 'node:assert/strict';
import { ToyIdentity, isToyEnvironment } from '../scripts/maps/mode-ui/toy-identity.js';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
}

test('isToyEnvironment detects Bilibili Toy hosts and rejects non-Toy hosts', () => {
  assert.equal(isToyEnvironment({ location: { href: 'https://www.bilibilitoy.com/game/cs' } }, {}), true);
  assert.equal(isToyEnvironment({ location: { href: 'https://www.bilibili.com/toy/cs2/index.html' } }, {}), true);
  assert.equal(isToyEnvironment({ location: { href: 'http://127.0.0.1:3240/perf/' } }, { referrer: '' }), false);
});

test('ToyIdentity resolves authenticated Toy OpenID & nickname automatically via SDK', async () => {
  const storage = memoryStorage();
  const sdk = {
    async getUserProfile() {
      return { toyOpenId: 'toy_open_99887766', nickname: '夜露干员', avatar: 'https://i0.hdslb.com/a.jpg' };
    },
  };
  const identity = new ToyIdentity({ sdk, storage, window: { location: { href: 'https://www.bilibilitoy.com/' } }, document: {} });
  const pending = identity.init();
  assert.match(identity.playerName, /^干员#[A-F0-9]{5}$/);
  assert.equal(identity.uid, null);
  const state = await pending;
  assert.equal(identity.playerName, '夜露干员');
  assert.equal(state.source, 'toy');
  assert.equal(state.authenticated, true);
  assert.equal(state.uid, 'toy_open_99887766');
  assert.equal(state.displayName, '夜露干员');
  assert.equal(state.shortId, '887766');
  assert.equal(state.avatar, 'https://i0.hdslb.com/a.jpg');
});

test('ToyIdentity assigns persistent non-UGC guest operator ID outside Toy environment', async () => {
  const storage = memoryStorage();
  const a = new ToyIdentity({ storage, window: { location: { href: 'http://127.0.0.1:3240/perf/' } }, document: { referrer: '' } });
  const s1 = await a.init();
  assert.equal(s1.source, 'guest');
  assert.match(s1.displayName, /^干员#[A-F0-9]{5}$/);

  const b = new ToyIdentity({ storage, window: { location: { href: 'http://127.0.0.1:3240/perf/' } }, document: { referrer: '' } });
  const s2 = await b.init();
  assert.equal(s2.displayName, s1.displayName);
  assert.equal(s2.uid, s1.uid);
});

test('missing host ID only suppresses futile authorization in author previews',async()=>{
  for (const [pathname,message,expected] of [
    ['/toy/preview/author_test/index.html','[ToySDK] toy id not available on host',true],
    ['/toy/preview/author_test/index.html','toy id not available on host',true],
    ['/toy/anytime-cs/index.html','toy id not available on host',false],
    ['/toy/preview/author_test/index.html','permission denied',false],
  ]) {
    const sdk={async getUserProfile(){throw new Error(message);}};
    const id=new ToyIdentity({sdk,storage:memoryStorage(),window:{location:{pathname}},document:{}});
    const state=await id.init();
    assert.equal(state.previewWithoutId,expected);
    assert.equal(state.authenticated,false);
    sdk.getUserProfile=async()=>({toyOpenId:'example',nickname:'test'});
    assert.equal((await id.init()).previewWithoutId,false);
  }
});
