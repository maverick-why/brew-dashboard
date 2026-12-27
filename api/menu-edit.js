// /api/menu-edit.js  —  admin only, GET=load POST=save
const Redis = require("ioredis");
const { getSupabase } = require("./_lib/supabase");
const { purgeMenuCache } = require("./_lib/menu-cache");

const KEY = "brew_dash_menu_v1";

let redis;
function getRedis() {
  if (!redis) {
    if (!process.env.REDIS_URL) throw new Error("REDIS_URL is missing");
    redis = new Redis(process.env.REDIS_URL, {
      maxRetriesPerRequest: 1,
      enableReadyCheck: false,
      lazyConnect: true,
    });
  }
  return redis;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let buf = "";
    req.on("data", (c) => (buf += c));
    req.on("end", () => resolve(buf));
    req.on("error", reject);
  });
}

module.exports = async (req, res) => {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");

  const pass = req.headers["x-admin-pass"] || req.headers["x-admin-password"] || "";
  if (!pass || pass !== process.env.ADMIN_WRITE_PASSWORD) {
    return res.status(401).end(JSON.stringify({ ok: false, error: "Unauthorized" }));
  }

  if (req.method === "GET") {
    try {
      const r = getRedis();
      const val = await r.get(KEY);
      const data = val ? JSON.parse(val) : {};

      // Merge active sponsors from Supabase
      try {
        const supabase = getSupabase();
        const { data: sponsors } = await supabase
          .from("sponsor_records")
          .select("tap_no, sponsor_name")
          .in("status", ["live", "pending"]);
        if (sponsors) {
          for (const s of sponsors) {
            const key = String(s.tap_no);
            if (!data[key]) data[key] = {};
            data[key].sponsor_name = s.sponsor_name;
          }
        }
      } catch {
        // Supabase failure is non-fatal; return menu data as-is
      }

      return res.status(200).end(JSON.stringify({ ok: true, ...data }));
    } catch (e) {
      return res.status(500).end(JSON.stringify({ ok: false, error: String(e.message || e) }));
    }
  }

  if (req.method === "POST") {
    try {
      const body = await readBody(req);
      let data;
      try {
        data = JSON.parse(body);
      } catch {
        return res.status(400).end(JSON.stringify({ ok: false, error: "Invalid JSON" }));
      }
      const r = getRedis();
      await r.set(KEY, JSON.stringify(data));
      await purgeMenuCache();
      return res.status(200).end(JSON.stringify({ ok: true }));
    } catch (e) {
      return res.status(500).end(JSON.stringify({ ok: false, error: String(e.message || e) }));
    }
  }

  return res.status(405).end(JSON.stringify({ ok: false, error: "Method Not Allowed" }));
};
