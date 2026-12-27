// node --test tests/menu-cache-purge.test.js
// 每个会改变屏幕内容的保存，都必须先写入数据、再清缓存、最后才回复成功
const test = require("node:test");
const assert = require("node:assert");
const Module = require("node:module");
const { Readable } = require("node:stream");

const env = { log: [], purgeFails: false, dbFails: false, background: [] };
class FakeRedis {
  async get() { return JSON.stringify({ 3: { sponsor_name: "x" } }); }
  async set() { env.log.push("write"); }
}
function query() {
  const q = {
    then: (ok) => ok(env.dbFails
      ? { data: null, error: new Error("db down") }
      : { data: [{ id: 1, tap_no: 3 }], error: null, count: 0 }),
  };
  for (const m of ["select", "eq", "neq", "in", "gt", "lt", "order"]) q[m] = () => q;
  for (const m of ["insert", "update", "delete", "upsert"]) q[m] = () => { env.log.push("write"); return q; };
  q.single = q.maybeSingle = async () => env.dbFails
    ? { data: null, error: new Error("db down") } : { data: { id: 1, tap_no: 3 }, error: null };
  return q;
}
const fakes = {
  ioredis: FakeRedis,
  "@vercel/functions": {
    dangerouslyDeleteByTag: async (tag) => {
      env.log.push(`purge:${tag}`);
      if (env.purgeFails) throw new Error("429");
    },
    waitUntil: (p) => env.background.push(p),
  },
  "./_lib/supabase": { getSupabase: () => ({ from: query }) },
  "../_lib/supabase": { getSupabase: () => ({ from: query }) },
  "./_lib/admin-auth": { verifyAdmin: () => true },
  "./_lib/pospal": { PospalClient: class { async adjustPointsAndBalance() {} } },
  "./_lib/claude": { verifyReviewToken: () => ({ valid: true, reviewResult: "pass" }) },
  "./_lib/member-cache": { lookupCache: async () => ({ found: true, customerUid: "u" }), writeCache: async () => {} },
};
const realLoad = Module._load;
Module._load = function (id, ...rest) { return id in fakes ? fakes[id] : realLoad.call(this, id, ...rest); };
Object.assign(process.env, { REDIS_URL: "redis://fake", ADMIN_WRITE_PASSWORD: "test-only", CRON_SECRET: "test-only" });
const menuEdit = require("../api/menu-edit.js");
const admin = require("../api/admin.js");
const sponsor = require("../api/sponsor.js");
const cron = require("../api/cron/sponsor-expiry.js");
Module._load = realLoad;

async function call(handler, url, body) {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body || {}))]), {
    method: "POST", url,
    headers: { "x-admin-pass": "test-only", authorization: "Bearer test-only", "content-type": "application/json" },
  });
  const out = {};
  const done = (b) => { env.log.push("reply"); out.body = b; return res; };
  const res = { setHeader() {}, status(c) { out.status = c; return res; }, end: done, json: done, send: done };
  await handler(req, res);
  return out;
}
test.beforeEach(() => {
  test.mock.timers.reset();
  test.mock.timers.enable({ apis: ["setTimeout"] });
  Object.assign(env, { log: [], purgeFails: false, dbFails: false, background: [] });
});

const saves = {
  "menu save": [menuEdit, "/api/menu-edit", { 1: { name: "决心" } }],
  "sponsor review": [admin, "/api/admin?op=review", { id: 1, action: "approve" }],
  "sponsor add": [admin, "/api/admin?op=add", { tapNo: 3, sponsorName: "a" }],
  "sponsor remove": [admin, "/api/admin?op=remove", { sponsorId: 1 }],
  "tap toggle": [admin, "/api/admin?op=tap-toggle", { tapNo: 3, active: false }],
  "poster save": [admin, "/api/admin?op=poster-upsert", { id: 1, type: "image", title: "t", image_url: "https://x.test/a.png" }],
  "poster delete": [admin, "/api/admin?op=poster-delete", { id: 1 }],
  "fun fact save": [admin, "/api/admin?op=funfacts-upsert", { id: 1, category: "sales", label: "l", title: "t", text: "t", content: "c", value: "v" }],
  "fun fact delete": [admin, "/api/admin?op=funfacts-delete", { id: 1 }],
  "customer sponsors a tap": [sponsor, "/api/sponsor", { phone: "13800000000", tapNo: 3, sponsorName: "a", reviewToken: "t" }],
  "sponsor expiry cron": [cron, "/api/cron/sponsor-expiry", {}],
};
for (const [name, args] of Object.entries(saves)) {
  test(`${name}: write, purge, then reply`, async () => {
    const r = await call(...args);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const { log } = env;
    assert.ok(log.includes("write"));
    assert.ok(log.lastIndexOf("write") < log.indexOf("purge:menu-public"), log.join());
    assert.ok(log.indexOf("purge:menu-public") < log.indexOf("reply"), log.join());
    assert.equal(env.background.length, 1);
  });
}
test("a failed purge never fails the save, and it is purged again shortly after", async () => {
  env.purgeFails = true;
  assert.equal((await call(...saves["menu save"])).status, 200);
  test.mock.timers.tick(1500);
  await Promise.all(env.background);
  assert.equal(env.log.filter((x) => x.startsWith("purge")).length, 2);
});
test("a failed save does not purge", async () => {
  env.dbFails = true;
  assert.equal((await call(...saves["poster delete"])).status, 500);
  assert.ok(!env.log.some((x) => x.startsWith("purge")));
});
