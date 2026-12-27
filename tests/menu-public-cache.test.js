// node --test tests/menu-public-cache.test.js
const test = require("node:test");
const assert = require("node:assert");
const Module = require("node:module");

const env = { redisFails: false, dbFails: false };
class FakeRedis {
  async get() {
    if (env.redisFails) throw new Error("redis down");
    return JSON.stringify({ _tapCount: 4, 1: { name: "决心", sponsor_name: "old" } });
  }
}
function query() {
  const q = {
    then: (ok) => ok(env.dbFails ? { data: null, error: new Error("db down") } : { data: [], error: null }),
  };
  for (const m of ["select", "eq", "gt", "order"]) q[m] = () => q;
  return q;
}
const realLoad = Module._load;
Module._load = function (id, ...rest) {
  if (id === "ioredis") return FakeRedis;
  if (id === "./_lib/supabase") return { getSupabase: () => ({ from: query }) };
  if (id === "./_lib/mybeer-handler") return (req, res) => res.status(200).end("mybeer");
  return realLoad.call(this, id, ...rest);
};
process.env.REDIS_URL = "redis://fake";
const handler = require("../api/menu-public.js");
Module._load = realLoad;

async function call(q = {}) {
  const out = { headers: {} };
  const res = {
    setHeader: (k, v) => { out.headers[k.toLowerCase()] = v; },
    status(c) { out.status = c; return res; },
    end(b) { out.body = b; return res; },
  };
  await handler({ method: "GET", query: q, headers: {} }, res);
  return out;
}
test.beforeEach(() => { env.redisFails = false; env.dbFails = false; });

for (const q of [{}, { poster: "1" }, { funfacts: "1" }]) {
  const name = JSON.stringify(q);
  test(`complete result is shared by the CDN, not the browser ${name}`, async () => {
    const r = await call(q);
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.body).ok, true);
    assert.equal(r.headers["vercel-cdn-cache-control"], "max-age=20");
    assert.equal(r.headers["cache-control"], "public, max-age=0, must-revalidate");
    assert.equal(r.headers["vercel-cache-tag"], "menu-public");
  });
  test(`partial result is never cached ${name}`, async () => {
    env.dbFails = true;
    const r = await call(q);
    assert.equal(r.status, 200);
    assert.equal(r.headers["vercel-cdn-cache-control"], undefined);
    assert.equal(r.headers["cache-control"], "no-store");
  });
}
test("error is never cached and menu data is unchanged", async () => {
  const ok = JSON.parse((await call()).body);
  assert.equal(ok.tapCount, 4);
  assert.equal(ok.items.length, 4);
  assert.equal(ok.items[0].name, "决心");
  assert.equal(ok.items[0].sponsor_name, null);
  env.redisFails = true;
  const r = await call();
  assert.equal(r.status, 500);
  assert.equal(r.headers["cache-control"], "no-store");
  assert.equal(r.headers["vercel-cdn-cache-control"], undefined);
});
test("mybeer requests get no shared cache", async () => {
  const r = await call({ mybeer: "1", op: "get" });
  assert.equal(r.body, "mybeer");
  assert.equal(r.headers["vercel-cdn-cache-control"], undefined);
});
