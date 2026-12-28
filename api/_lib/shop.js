// api/_lib/shop.js — what the owner sets for the beers on club.dbbrewbeer.com:
// canning date of the batch on sale, the month a beer leads
// the page, and whether it is sold out. Also which campaigns are online.
const SHOP_KEY = 'shop_settings_v1';
const SHOP_BEERS = ['Session-IPA', 'Hazy-IPA', 'Rice-Lager', 'Belgian-Wheat', 'Apple-Cider', 'Chungking-Express', 'West-Coast-IPA', 'Harvest', 'Kombucha'];
// Campaigns are kept apart from the beers, so saving one can never undo the other.
const CAMPAIGN_KEY = 'shop_campaigns_v1';
const CAMPAIGNS = ['newyear-2027', 'valentine-2027'];
const READ_TIMEOUT_MS = 1500;

const hkDate = (now = new Date()) => new Date(now.getTime() + 8 * 36e5).toISOString().slice(0, 10);

function isRealDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(s + 'T00:00:00Z');
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === s;
}

// Drops anything that is not a known beer or not a usable value. Never throws.
function normalizeShop(input) {
  const src = (input && typeof input === 'object' && input.beers && typeof input.beers === 'object') ? input.beers : {};
  const beers = {};
  for (const key of SHOP_BEERS) {
    const row = src[key];
    if (!row || typeof row !== 'object') continue;
    beers[key] = {
      canned: isRealDate(row.canned) ? row.canned : '',
      newMonth: /^\d{4}-(0[1-9]|1[0-2])$/.test(row.newMonth) ? row.newMonth : '',
      soldOut: row.soldOut === true,
    };
  }
  return { beers, updatedAt: input && typeof input.updatedAt === 'string' ? input.updatedAt : null };
}

// A campaign nobody has switched on is offline.
function normalizeCampaigns(input) {
  const src = (input && typeof input === 'object' && input.campaigns) || {};
  return Object.fromEntries(CAMPAIGNS.map((id) => {
    const c = (src[id] && typeof src[id] === 'object') ? src[id] : {};
    return [id, { on: c.on === true, popup: c.popup !== false, banner: c.banner !== false, soldOut: c.soldOut === true }];
  }));
}
function checkCampaigns(input) {
  const c = input && input.campaigns;
  const good = c && typeof c === 'object' && CAMPAIGNS.every((id) => c[id] && ['on', 'popup', 'banner', 'soldOut'].every((f) => typeof c[id][f] === 'boolean'));
  if (!good) { const e = new Error('活动资料不完整，请刷新页面再试'); e.status = 400; throw e; }
}

// A mistyped date must be told to the owner, not dropped in silence.
function checkShop(input, now = new Date()) {
  const beers = input && input.beers;
  const fail = (message) => { const e = new Error(message); e.status = 400; throw e; };
  if (!beers || typeof beers !== 'object' || SHOP_BEERS.some((k) => !beers[k])) fail('资料不完整，请刷新页面再试');
  for (const key of SHOP_BEERS) {
    const d = beers[key].canned;
    if (!d) continue;
    if (!isRealDate(d)) fail('罐装日期格式不对');
    if (d > hkDate(now)) fail('罐装日期不能晚于今天');
  }
}

async function readKey(redis, key) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Redis timeout')), READ_TIMEOUT_MS); });
  try {
    const raw = await Promise.race([redis.get(key), timeout]);
    return raw ? JSON.parse(raw) : null;
  } finally { clearTimeout(timer); }
}

//   GET  ?shop=1          public: { ok, beers, campaigns, updatedAt }; 503 when the store cannot be read
//   GET  ?shop=1&op=get   admin (x-admin-pass)
//   POST ?shop=1&op=save  admin: { beers: { KEY: { canned, newMonth, soldOut } } }
//   POST ?shop=1&op=save-campaigns  admin: { campaigns: { ID: { on, popup, banner, soldOut } } }
function createShopHandler(deps) {
  const { handleOptions, getQuery, readJsonBody } = require('./http');
  const { ok, error, setCors } = require('./response');
  const redisOrNull = () => { try { return deps.getRedis() || null; } catch (_) { return null; } };

  return async function handler(req, res) {
    if (handleOptions(req, res)) return;
    const { op } = getQuery(req);
    const load = async () => {
      const r = redisOrNull();
      if (!r) throw new Error('no store');
      const [beers, campaigns] = await Promise.all([readKey(r, SHOP_KEY), readKey(r, CAMPAIGN_KEY)]);
      const shop = normalizeShop(beers), last = campaigns && typeof campaigns.updatedAt === 'string' ? campaigns.updatedAt : '';
      return { ...shop, updatedAt: [shop.updatedAt || '', last].sort().pop() || null, campaigns: normalizeCampaigns(campaigns) };
    };

    if (!op && req.method === 'GET') {
      setCors(res);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      try {
        const data = await load();
        res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=20');
        return res.status(200).end(JSON.stringify({ ok: true, ...data }));
      } catch (_) {
        res.setHeader('Cache-Control', 'no-store');
        return res.status(503).end(JSON.stringify({ ok: false }));
      }
    }

    res.setHeader('Cache-Control', 'no-store');
    try {
      deps.verifyAdmin(req);
      if (req.method === 'GET' && op === 'get') {
        try { return ok(res, await load()); } catch (_) { return error(res, 503, '暂时读不到资料，请稍后再试'); }
      }
      if (req.method === 'POST' && op === 'save') {
        const body = await readJsonBody(req);
        checkShop(body);
        const r = redisOrNull();
        if (!r) return error(res, 500, '服务器未配置 Redis，无法保存');
        const saved = { beers: normalizeShop(body).beers, updatedAt: new Date().toISOString() };
        await r.set(SHOP_KEY, JSON.stringify(saved));
        return ok(res, saved);
      }
      if (req.method === 'POST' && op === 'save-campaigns') {
        const body = await readJsonBody(req);
        checkCampaigns(body);
        const r = redisOrNull();
        if (!r) return error(res, 500, '服务器未配置 Redis，无法保存');
        const saved = { campaigns: normalizeCampaigns(body), updatedAt: new Date().toISOString() };
        await r.set(CAMPAIGN_KEY, JSON.stringify(saved));
        return ok(res, saved);
      }
      return error(res, 400, '未知操作');
    } catch (err) {
      return error(res, err.status || 500, err.message || '服务器错误');
    }
  };
}

module.exports = { createShopHandler, normalizeCampaigns, CAMPAIGNS, CAMPAIGN_KEY, normalizeShop, checkShop, hkDate, SHOP_KEY, SHOP_BEERS };
