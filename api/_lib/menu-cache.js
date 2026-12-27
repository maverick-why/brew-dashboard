// 店内屏幕共用的 CDN 缓存：平时省计算，后台一保存就清掉，下次刷新（5 秒内）立刻是新内容
const { dangerouslyDeleteByTag, waitUntil } = require('@vercel/functions');

const MENU_TAG = 'menu-public';
const RECHECK_MS = 1500;

// 数据写入成功后调用。清缓存失败不能影响保存：最坏情况是等 20 秒缓存自己过期
async function purge() {
  try {
    await dangerouslyDeleteByTag(MENU_TAG);
  } catch (e) {
    console.error('menu cache purge failed:', e && e.message);
  }
}

async function purgeMenuCache() {
  await purge();
  // 保存前一刻开始读取的请求，可能在清理之后才把旧内容放进缓存，所以稍后再清一次
  waitUntil(new Promise((r) => setTimeout(r, RECHECK_MS)).then(purge));
}

module.exports = { MENU_TAG, purgeMenuCache };
