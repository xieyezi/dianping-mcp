import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright-core";
import { BrowserSession, BrowserUnavailableError, findBrowserExecutable, LoginRequiredError, VerificationRequiredError } from "../src/browser.js";
import { loadConfig } from "../src/config.js";
import { DianpingClient } from "../src/dianping.js";
import { parsePlaceDetails, parseSearchResults } from "../src/parser.js";

test("browser navigation with offline fixtures", async (t) => {
  const config = loadConfig({ navigationTimeoutMs: 3000 });
  let executablePath: string;
  try {
    executablePath = findBrowserExecutable(config.browserExecutablePath);
  } catch (error) {
    if (!(error instanceof BrowserUnavailableError)) throw error;
    return t.skip("Install Chrome, Edge or Chromium to run browser tests");
  }
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ offline: true, serviceWorkers: "block" });
  class OfflineSession extends BrowserSession {
    override async newPage() { return context.newPage(); }
  }
  const session = new OfflineSession(config);
  const shop = "https://www.dianping.com/shop/G3";
  const login = "https://account.dianping.com/login?next=private";
  const verify = "https://verify.meituan.com/check";
  const pages = new Map<string, string>([[login, "<h1>登录</h1>"], [verify, "<h1>验证</h1>"]]);
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    const body = pages.get(url.href) ?? (url.pathname.startsWith("/search/")
      ? `<script>setTimeout(() => location.replace('${login}'), 100)</script>`
      : undefined);
    return body ? route.fulfill({ contentType: "text/html; charset=utf-8", body }) : route.abort();
  });

  await t.test("check_session recognizes delayed account redirects without returning their query", async () => {
    const status = await session.checkStatus();
    assert.equal(status.state, "login_required");
    assert.doesNotMatch(status.currentUrl ?? "", /private/);
  });

  await t.test("a placeholder heading must not hide a login or verification redirect", async (t) => {
    const page = await session.newPage();
    t.after(() => page.close());
    for (const [target, error] of [[login, LoginRequiredError], [verify, VerificationRequiredError]] as const) {
      pages.set(shop, `<h1>加载中</h1><script>setTimeout(() => location.replace('${target}'), 750)</script>`);
      await assert.rejects(session.navigate(page, shop), error);
    }
  });

  await t.test("does not treat a stalled placeholder as a store or an accessible session", async (t) => {
    const page = await session.newPage();
    t.after(() => page.close());
    const limited = new OfflineSession({ ...config, navigationTimeoutMs: 400 });
    pages.set(shop, `<h1 class="shop-name">加载中...</h1>`);
    await assert.rejects(limited.navigate(page, shop), /未能确认/);
  });

  await t.test("waits for a pending review section after the shop has rendered", async (t) => {
    const page = await session.newPage();
    t.after(() => page.close());
    pages.set(shop, `<h1 class="shop-name">测试店</h1><div class="reviews-items"></div>
      <script>setTimeout(() => document.querySelector('.reviews-items').innerHTML =
        '<ul><li><span class="review-words">按时上菜</span></li></ul>', 250)</script>`);
    await session.navigate(page, shop, 1);
    assert.equal(parsePlaceDetails(await page.content(), shop, 1).reviews[0]?.content, "按时上菜");
  });

  await t.test("a failed or incomplete cache entry must not hide an account redirect", async (t) => {
    const page = await session.newPage();
    t.after(() => page.close());
    for (const response of [{ statusCode: 500, data: { name: "错误页" } }, { data: { voteTotal: 10 } }]) {
      pages.set(shop, `<script>
        window.__xhrCache__ = {"GET_//mapi.dianping.com/mapi/base/unify/shop.bin":${JSON.stringify(response)}};
        setTimeout(() => location.replace('${login}'), 150);
      </script>`);
      await assert.rejects(session.navigate(page, shop), LoginRequiredError);
    }
  });

  await t.test("reads shop data added in memory without an inline JSON assignment", async (t) => {
    const page = await session.newPage();
    t.after(() => page.close());
    pages.set(shop, `<script>
      window.__xhrCache__ = {};
      const key = 'GET_//mapi.dianping.com/mapi/base/unify/shop.bin?{}';
      setTimeout(() => window.__xhrCache__[key] = { data: { name: '动态店铺', avgPrice: 68 } }, 150);
    </script><div class="shop-addr">一号路</div>`);
    const data = await session.navigate(page, shop);
    const result = parsePlaceDetails(await page.content(), shop, 0, data);
    assert.equal(result.name, "动态店铺");
    assert.equal(result.averagePrice, "¥68/人");
    assert.equal(result.address, "一号路");
  });

  await t.test("waits for a usable result even if its image link appears before its name", async (t) => {
    const page = await session.newPage();
    t.after(() => page.close());
    const search = "https://www.dianping.com/search/keyword/9/0_test";
    pages.set(search, `<ul class="shop-list"><li><a href="/shop/G3"><img></a><h4></h4></li></ul>
      <script>setTimeout(() => document.querySelector('h4').textContent = '测试店', 150)</script>`);
    await session.navigate(page, search);
    assert.equal(parseSearchResults(await page.content(), 1)[0]?.name, "测试店");
  });

  await t.test("waits for a late review list and ignores unrelated review text", async (t) => {
    const page = await session.newPage();
    t.after(() => page.close());
    pages.set(shop, `<h1>测试店</h1><p class="review-words">列表外</p>
      <script>setTimeout(() => document.body.insertAdjacentHTML('beforeend',
        '<ul class="reviews-items"><li><p class="review-words"></p></li><li><p class="review-words">有效评论</p></li></ul>'), 200)</script>`);
    await session.navigate(page, shop, 1);
    const details = parsePlaceDetails(await page.content(), shop, 1);
    assert.deepEqual(details.reviews.map((review) => review.content), ["有效评论"]);
  });

  await t.test("returns shop details when the review section remains empty", async (t) => {
    const page = await session.newPage();
    t.after(() => page.close());
    const limited = new OfflineSession({ ...config, navigationTimeoutMs: 400 });
    pages.set(shop, `<h1>无评论商户</h1><div class="review-list"></div>`);
    await limited.navigate(page, shop, 1);
    const details = parsePlaceDetails(await page.content(), shop, 1);
    assert.equal(details.name, "无评论商户");
    assert.deepEqual(details.reviews, []);
  });

  await t.test("allows an explicit empty search result but rejects an unrecognized page", async (t) => {
    const page = await session.newPage();
    t.after(() => page.close());
    const limited = new OfflineSession({ ...config, navigationTimeoutMs: 500 });
    const search = "https://www.dianping.com/search/keyword/9/0_empty";
    for (const html of [
      `<div class="no-result">没有找到相关商户</div>`,
      `<div class="no-result">没有找到\n相关商户</div>`,
      `<div class="empty"></div><div class="no-result"></div><p class="no-results">暂无相关结果</p>`,
    ]) {
      pages.set(search, html);
      await limited.navigate(page, search);
      assert.deepEqual(parseSearchResults(await page.content(), 10), []);
    }
    pages.set(search, `<div>暂时无法加载</div>`);
    await assert.rejects(limited.navigate(page, search), /未能确认/);
  });

  await t.test("malformed or incomplete structured data cannot mask a delayed verification", async (t) => {
    const page = await session.newPage();
    t.after(() => page.close());
    for (const json of ['{"@type":"Restaurant","name":"店铺"', '{"@type":"Store","name":""}', '{"@type":"Store","name":"加载中"}']) {
      pages.set(shop, `<script type="application/ld+json">${json}</script>
        <script>setTimeout(() => location.replace('${verify}'), 150)</script>`);
      await assert.rejects(session.navigate(page, shop), VerificationRequiredError);
    }
  });

  await t.test("detects a verification message below a heading before returning the shop", async (t) => {
    const page = await session.newPage();
    t.after(() => page.close());
    pages.set(shop, `<h1>访问受限</h1><p>请完成验证</p>`);
    await assert.rejects(session.navigate(page, shop), VerificationRequiredError);
  });

  await t.test("a visible heading does not preempt a pending shop response when reviews are disabled", async (t) => {
    const page = await session.newPage();
    t.after(() => page.close());
    pages.set(shop, `<h1 class="shop-name">旧店名</h1><script>
      window.__xhrCache__ = {};
      const key = 'GET_//mapi.dianping.com/mapi/base/unify/shop.bin';
      setTimeout(() => window.__xhrCache__[key] = { data: { name: '新店名', address: '新地址' } }, 200);
    </script>`);
    const data = await session.navigate(page, shop, 0);
    const details = parsePlaceDetails(await page.content(), shop, 0, data);
    assert.equal(details.name, "新店名");
    assert.equal(details.address, "新地址");
  });

  await t.test("uses the completed shop response when deciding to wait for reviews", async (t) => {
    const page = await session.newPage();
    t.after(() => page.close());
    pages.set(shop, `<h1>火锅店</h1><script>
      const key = 'GET_//mapi.dianping.com/mapi/base/unify/shop.bin';
      window.__xhrCache__ = { [key]: { data: { voteTotal: 0 } } };
      setTimeout(() => window.__xhrCache__[key].data = { name: '真实店铺', voteTotal: 1 }, 150);
      setTimeout(() => document.body.insertAdjacentHTML('beforeend',
        '<div itemprop="review"><p itemprop="reviewBody">够辣</p></div>'), 500);
    </script>`);
    const data = await session.navigate(page, shop, 1);
    const details = parsePlaceDetails(await page.content(), shop, 1, data);
    assert.equal(details.name, "真实店铺");
    assert.equal(details.reviewCount, "1");
    assert.equal(details.reviews[0]?.content, "够辣");
  });

  await t.test("falls back to a valid legacy heading when the shop name is a placeholder", async (t) => {
    const page = await session.newPage();
    t.after(() => page.close());
    const limited = new OfflineSession({ ...config, navigationTimeoutMs: 400 });
    pages.set(shop, `<h1>人气店</h1><span class="shop-name">加载中…</span>`);
    await limited.navigate(page, shop);
    assert.equal(parsePlaceDetails(await page.content(), shop, 0).name, "人气店");
  });

  await t.test("recognizes a verification prompt after another notice", async (t) => {
    const page = await session.newPage();
    t.after(() => page.close());
    pages.set(shop, `<p>系统提示</p><h1>访问受限</h1><p>请完成验证</p>`);
    await assert.rejects(session.navigate(page, shop), VerificationRequiredError);
  });

  await t.test("ignores a verification prompt quoted in a review", async (t) => {
    const page = await session.newPage();
    t.after(() => page.close());
    pages.set(shop, `<h1>火锅店</h1><div itemprop="review"><p itemprop="reviewBody">请完成验证</p></div>`);
    await session.navigate(page, shop, 1);
    assert.equal(parsePlaceDetails(await page.content(), shop, 1).reviews[0]?.content, "请完成验证");
  });

  await t.test("allows the shop script to initialize its cache after a heading is visible", async (t) => {
    const page = await session.newPage();
    t.after(() => page.close());
    pages.set(shop, `<h1>旧店名</h1><script>
      setTimeout(() => window.__xhrCache__ = {
        'GET_//mapi.dianping.com/mapi/base/unify/shop.bin': { data: { name: '新店名', address: '新地址' } }
      }, 200);
    </script>`);
    const data = await session.navigate(page, shop, 0);
    assert.equal(parsePlaceDetails(await page.content(), shop, 0, data).address, "新地址");
  });

  await t.test("recognizes a desktop shop after hydration clears the live cache", async (t) => {
    const page = await session.newPage();
    t.after(() => page.close());
    const limited = new OfflineSession({ ...config, navigationTimeoutMs: 700 });
    pages.set(shop, `<script>
      window.__xhrCache__ = {"GET_//mapi.dianping.com/mapi/base/unify/shop.bin":{"statusCode":200,"data":{"name":"小店","branchName":"南桥寺店","address":"一号路"}}};
      window.__xhrCache__ = {};
    </script><div class="shop-head shop-head-pc"><div class="pc-shopInfo wx-view">
      <span class="shopName wx-text">小店(南桥寺店)</span>
      <div class="component-star"><span class="star-score score-40">4.4</span></div>
    </div></div><div class="component-review-list-v2"></div>`);
    const live = await limited.navigate(page, shop, 1);
    const details = parsePlaceDetails(await page.content(), shop, 1, live);
    assert.equal(details.name, "小店(南桥寺店)");
    assert.equal(details.address, "一号路");
    assert.equal(details.rating, "4.4");
    assert.deepEqual(details.reviews, []);
  });

  await t.test("honors the configured shop readiness timeout past five seconds", async (t) => {
    const page = await session.newPage();
    t.after(() => page.close());
    const patient = new OfflineSession({ ...config, navigationTimeoutMs: 8_000 });
    pages.set(shop, `<div class="pc-shopInfo"><span class="shopName">加载中…</span></div>
      <script>setTimeout(() => document.querySelector('.shopName').textContent = '慢加载店', 5500)</script>`);
    await patient.navigate(page, shop, 0);
    assert.equal(parsePlaceDetails(await page.content(), shop, 0).name, "慢加载店");
  });

  await t.test("details preserve the shop and report inaccessible review text without retrying", async (t) => {
    const reviewUrl = "https://mapi.dianping.com/fixture/reviews/list";
    const requests: string[] = [];
    await context.route(reviewUrl, (route) => {
      requests.push(route.request().url());
      return route.fulfill({ status: 403, body: "" });
    });
    t.after(() => context.unroute(reviewUrl));
    t.mock.method(BrowserSession.prototype, "newPage", () => context.newPage());
    const client = new DianpingClient({ ...config, navigationTimeoutMs: 700, minimumIntervalMs: 0 });
    t.after(() => client.close());
    pages.set(shop, `<div class="pc-shopInfo"><span class="shopName">小店</span><span class="reviews">128条</span></div>
      <script>fetch('${reviewUrl}').catch(() => {})</script>`);
    const details = await client.details("G3", 1);
    assert.equal(details.name, "小店");
    assert.equal(details.reviewCount, "128条");
    assert.deepEqual(details.reviews, []);
    assert.deepEqual(requests, [reviewUrl]);
    assert.match(details.reviewNotice ?? "", /403/);
    assert.doesNotMatch(details.reviewNotice ?? "", /https?:/);
  });

  await t.test("reviewLimit zero skips review data requests but keeps other shop data", async (t) => {
    const seen: string[] = [];
    const prefix = "https://www.dianping.com/fixture/";
    await context.route(`${prefix}**`, (route) => {
      seen.push(route.request().url());
      return route.fulfill({ status: 200, body: "{}" });
    });
    t.after(() => context.unroute(`${prefix}**`));
    t.mock.method(BrowserSession.prototype, "newPage", () => context.newPage());
    const client = new DianpingClient({ ...config, navigationTimeoutMs: 900, minimumIntervalMs: 0 });
    t.after(() => client.close());
    pages.set(shop, `<div class="pc-shopInfo"><span class="shopName">加载中…</span></div>
      <script>Promise.allSettled([
          fetch('${prefix}review/list'), fetch('${prefix}reviews.bin'), fetch('${prefix}comment/list'),
          fetch('${prefix}shop?review=1'), fetch('${prefix}shop/storeView'), fetch('${prefix}shop/preview')
        ])
        .then(() => document.querySelector('.shopName').textContent = '测试店')</script>`);
    const details = await client.details("G3", 0);
    assert.equal(details.name, "测试店");
    assert.deepEqual(details.reviews, []);
    assert.equal(details.reviewNotice, undefined);
    assert.deepEqual(seen.sort(), [`${prefix}shop/preview`, `${prefix}shop/storeView`, `${prefix}shop?review=1`]);
  });

  await t.test("a positive review count with no readable text is distinguished from zero reviews", async (t) => {
    t.mock.method(BrowserSession.prototype, "newPage", () => context.newPage());
    const client = new DianpingClient({ ...config, navigationTimeoutMs: 450, minimumIntervalMs: 0, cacheTtlMs: 0 });
    t.after(() => client.close());
    for (const count of ["0条", "30条"]) {
      pages.set(shop, `<div class="pc-shopInfo"><span class="shopName">小店</span><span class="reviews">${count}</span></div>`);
      const details = await client.details("G3", 2);
      assert.deepEqual(details.reviews, []);
      if (count === "0条") assert.equal(details.reviewNotice, undefined);
      else assert.match(details.reviewNotice ?? "", /未读到评论正文/);
    }
  });

  await t.test("reads marked-up review bodies in a desktop review section after a delay", async (t) => {
    const page = await session.newPage();
    t.after(() => page.close());
    const limited = new OfflineSession({ ...config, navigationTimeoutMs: 800 });
    pages.set(shop, `<div class="pc-shopInfo"><span class="shopName">分店</span><span class="reviews">12条</span></div>
      <div class="component-review-list-v2"><p class="review-words">加载中…</p></div>
      <div class="review-words">无关文字</div>
      <script>setTimeout(() => document.querySelector('.component-review-list-v2').innerHTML =
        '<span class="review-words">加载中…</span><div><span class="review-words">好吃</span></div>' +
        '<div><p itemprop="reviewBody">服务好</p></div>', 150)</script>`);
    const live = await limited.navigate(page, shop, 2);
    const html = await page.content();
    assert.deepEqual(parsePlaceDetails(html, shop, 2, live).reviews.map((r) => r.content), ["好吃", "服务好"]);
    assert.equal(parsePlaceDetails(html, shop, 1, live).reviews.length, 1);
    assert.deepEqual(parsePlaceDetails(html, shop, 0, live).reviews, []);
  });

  await t.test("does not return an HTTP error heading as a desktop shop", async (t) => {
    const page = await session.newPage();
    t.after(() => page.close());
    const limited = new OfflineSession({ ...config, navigationTimeoutMs: 400 });
    for (const status of [403, 404, 429]) {
      await page.route(shop, (route) => route.fulfill({
        status, contentType: "text/html", body: `<h1>HTTP ${status}</h1>`,
      }), { times: 1 });
      await assert.rejects(limited.navigate(page, shop), new RegExp(`HTTP ${status}`));
    }
    await page.route(shop, (route) => route.fulfill({
      status: 403, contentType: "text/html", body: '<div id="spiderindefence"></div>',
    }));
    await assert.rejects(limited.navigate(page, shop), VerificationRequiredError);
  });

  await t.test("a desktop review section alert is a gate unless quoted in a review", async (t) => {
    const page = await session.newPage();
    t.after(() => page.close());
    for (const message of [
      '<div class="component-review-list-v2" role="alert">请完成验证</div>',
      '<div class="component-review-list-v2"><p role="alert">请完成验证</p></div>',
    ]) {
      pages.set(shop, `<h1>访问受限</h1>${message}`);
      await assert.rejects(session.navigate(page, shop), VerificationRequiredError);
    }
    pages.set(shop, `<h1>火锅店</h1><div class="component-review-list-v2">
      <p class="review-words" role="alert">请完成验证</p></div>`);
    await session.navigate(page, shop, 1);
    assert.equal(parsePlaceDetails(await page.content(), shop, 1).reviews[0]?.content, "请完成验证");
  });

  await t.test("waits for deferred shop content and parses its visible review", async (t) => {
    const page = await session.newPage();
    t.after(() => page.close());
    pages.set(shop, `<h1>加载中</h1><script>setTimeout(() => {
      const script = document.createElement('script');
      script.textContent = 'window.__xhrCache__={"GET_//mapi.dianping.com/mapi/base/unify/shop.bin":{"data":{"name":"测试店"}}}';
      document.body.appendChild(script);
      document.body.insertAdjacentHTML('beforeend', '<div itemprop="review"><p itemprop="reviewBody">好吃</p></div>');
    }, 750)</script>`);
    await session.navigate(page, shop);
    const result = parsePlaceDetails(await page.content(), shop, 1);
    assert.equal(result.name, "测试店");
    assert.equal(result.reviews[0]?.content, "好吃");
  });
});
