const test = require('node:test');
const assert = require('node:assert');
const m = require('../api/_lib/shop');

const full = (over = {}) => ({ beers: Object.fromEntries(m.SHOP_BEERS.map((k) => [k, { canned: '', newMonth: '', soldOut: false, ...(over[k] || {}) }])) });
function fakeRes() {
  return { statusCode: 0, headers: {}, body: null, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; }, end(b) { this.body = b ? JSON.parse(b) : null; return this; }, send(b) { this.body = b; return this; } };
}
function setup(redis) {
  const store = {};
  const r = redis === undefined ? { get: async (k) => store[k] || null, set: async (k, v) => { store[k] = v; } } : redis;
  const h = m.createShopHandler({ getRedis: () => r, verifyAdmin: (q) => { if (q.headers['x-admin-pass'] !== 'test') { const e = new Error('Unauthorized'); e.status = 401; throw e; } } });
  const call = async (method, q, body, pass = 'test') => { const res = fakeRes(); await h({ method, url: '/api/menu-public?shop=1' + q, headers: pass ? { 'x-admin-pass': pass } : {}, body }, res); return res; };
  return { store, call };
}

test('save, then the shop reads the same values', async () => {
  const { call } = setup();
  const s = await call('POST', '&op=save', full({ 'Hazy-IPA': { canned: '2026-12-18', newMonth: '2027-01', soldOut: true } }));
  assert.strictEqual(s.statusCode, 200);
  const g = await call('GET', '', undefined, null);
  assert.deepStrictEqual(g.body.beers['Hazy-IPA'], { canned: '2026-12-18', newMonth: '2027-01', soldOut: true });
  assert.strictEqual(g.headers['Access-Control-Allow-Origin'], '*');
});
test('nothing saved yet: public read answers with no beers', async () => {
  const g = await setup().call('GET', '', undefined, null);
  assert.deepStrictEqual(g.body, { ok: true, beers: {}, updatedAt: null, campaigns: m.normalizeCampaigns(null) });
});
test('save and get need the password', async () => {
  const { call, store } = setup();
  assert.strictEqual((await call('POST', '&op=save', full(), 'bad')).statusCode, 401);
  assert.strictEqual((await call('GET', '&op=get', undefined, null)).statusCode, 401);
  assert.deepStrictEqual(store, {});
});
test('future, impossible and partial input is refused and nothing is stored', async () => {
  const { call, store } = setup();
  const tomorrow = m.hkDate(new Date(Date.now() + 864e5));
  assert.strictEqual((await call('POST', '&op=save', full({ 'Hazy-IPA': { canned: tomorrow } }))).statusCode, 400);
  assert.strictEqual((await call('POST', '&op=save', full({ 'Hazy-IPA': { canned: '2026-02-30' } }))).statusCode, 400);
  assert.strictEqual((await call('POST', '&op=save', { beers: { 'Hazy-IPA': {} } })).statusCode, 400);
  assert.deepStrictEqual(store, {});
});
test('unknown beers and bad values are dropped', () => {
  const n = m.normalizeShop({ beers: { Nope: { soldOut: true }, 'Hazy-IPA': { canned: '<b>', newMonth: '2027-13', soldOut: 'yes' } } });
  assert.deepStrictEqual(n.beers, { 'Hazy-IPA': { canned: '', newMonth: '', soldOut: false } });
});
test('store down: public 503 uncached, admin get 503, never an empty answer', async () => {
  const { call } = setup({ get: async () => { throw new Error('x'); } });
  const g = await call('GET', '', undefined, null);
  assert.strictEqual(g.statusCode, 503); assert.strictEqual(g.headers['Cache-Control'], 'no-store');
  assert.strictEqual((await call('GET', '&op=get')).statusCode, 503);
});
const camps = (over = {}) => ({ campaigns: { ...m.normalizeCampaigns(null), ...over } });
test('campaigns are offline until switched on', async () => {
  const g = await setup().call('GET', '', undefined, null);
  assert.deepStrictEqual(Object.values(g.body.campaigns).map((c) => c.on), [false, false]);
});
test('campaign save is read by the shop and leaves the beers alone, and the other way round', async () => {
  const { call } = setup(), ny = { on: true, popup: false, banner: true, soldOut: false };
  await call('POST', '&op=save', full({ 'Hazy-IPA': { soldOut: true } }));
  assert.strictEqual((await call('POST', '&op=save-campaigns', camps({ 'newyear-2027': ny }))).statusCode, 200);
  await call('POST', '&op=save', full({ 'Hazy-IPA': { soldOut: true } }));
  const g = await call('GET', '', undefined, null);
  assert.deepStrictEqual(g.body.campaigns['newyear-2027'], ny);
  assert.strictEqual(g.body.campaigns['valentine-2027'].on, false);
  assert.strictEqual(g.body.beers['Hazy-IPA'].soldOut, true);
});
test('last saved time counts campaign saves too', async () => {
  const { call } = setup();
  const s = await call('POST', '&op=save-campaigns', camps());
  const g = await call('GET', '', undefined, null);
  assert.ok(g.body.updatedAt); assert.strictEqual(g.body.updatedAt, s.body.data.updatedAt);
});
test('campaign save needs the password and complete values', async () => {
  const { call, store } = setup();
  assert.strictEqual((await call('POST', '&op=save-campaigns', camps(), 'bad')).statusCode, 401);
  assert.strictEqual((await call('POST', '&op=save-campaigns', { campaigns: {} })).statusCode, 400);
  assert.strictEqual((await call('POST', '&op=save-campaigns', camps({ 'newyear-2027': { on: 'yes' } }))).statusCode, 400);
  assert.deepStrictEqual(store, {});
});
test('Hong Kong date rolls over at 16:00 UTC', () => {
  assert.strictEqual(m.hkDate(new Date('2026-12-28T15:59:00Z')), '2026-12-28');
  assert.strictEqual(m.hkDate(new Date('2026-12-28T16:00:00Z')), '2026-12-29');
});
