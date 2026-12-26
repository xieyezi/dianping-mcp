import assert from "node:assert/strict";
import test from "node:test";
import { buildSearchUrl, resolveCity } from "../src/cities.js";
import { normalizeShopUrl } from "../src/dianping.js";
import { parsePlaceDetails, parseSearchResults, shopIdFromUrl } from "../src/parser.js";

test("resolves common city names and builds encoded search URLs", () => {
  assert.deepEqual(resolveCity("上海市"), { id: 1, name: "上海" });
  assert.deepEqual(resolveCity("beijing"), { id: 2, name: "北京" });
  assert.equal(buildSearchUrl(1, "静安寺 火锅", 2), "https://www.dianping.com/search/keyword/1/0_%E9%9D%99%E5%AE%89%E5%AF%BA%20%E7%81%AB%E9%94%85/p2");
});

test("parses desktop search list cards", () => {
  const html = `
    <div id="shop-all-list"><ul><li>
      <div class="pic"><a href="/shop/G1"><img data-src="//img.example/a.jpg"></a></div>
      <div class="txt"><div class="tit"><a href="/shop/G1"><h4>小巷火锅</h4></a></div>
      <div class="comment"><span class="sml-rank-stars sml-str50" title="五星"></span><a class="review-num"><b>128</b> 条评价</a><a class="mean-price"><b>￥98</b>/人</a></div>
      <div class="tag-addr"><a><span>火锅</span></a><a><span>静安寺</span></a><span class="addr">愚园路 1 号</span></div></div>
    </li></ul></div>`;
  assert.deepEqual(JSON.parse(JSON.stringify(parseSearchResults(html, 10))), [{
    id: "G1",
    name: "小巷火锅",
    url: "https://www.dianping.com/shop/G1",
    imageUrl: "https://img.example/a.jpg",
    category: "火锅",
    region: "静安寺",
    address: "愚园路 1 号",
    rating: "五星",
    reviewCount: "128 条评价",
    averagePrice: "￥98/人",
  }]);
});

test("parses JSON-LD details and visible reviews", () => {
  const html = `
    <script type="application/ld+json">{"@type":"Restaurant","name":"示例餐厅","url":"https://www.dianping.com/shop/G2","telephone":"021-1234","address":{"streetAddress":"南京西路 2 号"},"aggregateRating":{"ratingValue":"4.5","reviewCount":"88"}}</script>
    <h1 class="shop-name">示例餐厅</h1>
    <div class="reviews-items"><ul><li><span class="name">用户 A</span><span class="review-words">味道很好，服务也不错</span></li></ul></div>`;
  const result = parsePlaceDetails(html, "https://www.dianping.com/shop/G2", 5);
  assert.equal(result.id, "G2");
  assert.equal(result.name, "示例餐厅");
  assert.equal(result.address, "南京西路 2 号");
  assert.equal(result.phone, "021-1234");
  assert.equal(result.rating, "4.5");
  assert.equal(result.reviewCount, "88");
  assert.deepEqual(JSON.parse(JSON.stringify(result.reviews)), [{ author: "用户 A", content: "味道很好，服务也不错" }]);
  assert.match(result.fetchedAt, /^\d{4}-\d{2}-\d{2}T/);
});

test("restricts details to Dianping shop URLs", () => {
  assert.equal(normalizeShopUrl("G123"), "https://www.dianping.com/shop/G123");
  assert.equal(normalizeShopUrl("https://www.dianping.com/shop/G123?foo=bar"), "https://www.dianping.com/shop/G123");
  assert.equal(shopIdFromUrl("https://www.dianping.com/shop/G123"), "G123");
  assert.throws(() => normalizeShopUrl("https://example.com/shop/G123"), /只允许访问/);
});

test("parses detail info from the embedded shop.bin XHR cache", () => {
  const html = `
    <script>
    window.__xhrCache__ = {
      "GET_//m.dianping.com/wxmapi/shop/shopinfo?{x#&}":{"statusCode":200,"data":{"code":200}},
      "GET_//mapi.dianping.com/mapi/base/unify/shop.bin?{x#&}":{"statusCode":200,"data":{
        "name":"桂园餐厅",
        "categoryName":"天津菜",
        "address":"成都道62号（张自忠旧宅旁）",
        "phoneNos":["81******","23******"],
        "avgPrice":92,
        "priceText":"¥92/人",
        "voteTotal":"32174条",
        "scoreText":"口味:4.5 环境:4.6 服务:4.5 ",
        "scoreTextList":["口味:4.5","环境:4.6","服务:4.5"],
        "bizStatusTime":{"bizTime":"11:00-14:00, 17:00-21:00","bizStatus":"营业中"},
        "defaultPic":"//img.example/a.jpg"
      }}
    };
    </script>`;
  const result = parsePlaceDetails(html, "https://www.dianping.com/shop/G3", 5);
  assert.equal(result.name, "桂园餐厅");
  assert.equal(result.address, "成都道62号（张自忠旧宅旁）");
  assert.equal(result.phone, "81****** / 23******");
  assert.equal(result.openingHours, "11:00-14:00, 17:00-21:00");
  assert.equal(result.reviewCount, "32174条");
  assert.equal(result.averagePrice, "¥92/人");
  assert.deepEqual(result.scores, { 口味: "4.5", 环境: "4.6", 服务: "4.5" });
});

test("reports security verification pages instead of a generic parse error", () => {
  const html = `<html><head><title>验证中心</title></head><body>安全验证</body></html>`;
  assert.throws(() => parsePlaceDetails(html, "https://www.dianping.com/shop/G3", 5), /安全验证/);
});

const shopUrl = "https://www.dianping.com/shop/G3";
function shopScript(data: unknown): string {
  const key = "GET_//mapi.dianping.com/mapi/base/unify/shop.bin?{}";
  return `<script>window.__xhrCache__ = ${JSON.stringify({ [key]: { statusCode: 200, data } })};</script>`;
}

test("keeps the overall rating separate from category scores and reviewer stars", () => {
  const html = shopScript({ name: "小店", scoreText: "口味:4.9 环境:4.5", scoreTextList: ["口味:4.9"] }) +
    `<div itemprop="review"><i class="rank-stars" title="五星"></i><p itemprop="reviewBody">好吃</p></div>`;
  const result = parsePlaceDetails(html, shopUrl, 1);
  assert.equal(result.rating, undefined);
  assert.equal(result.scores?.口味, "4.9");
  assert.equal(result.reviews[0].rating, "五星");
  assert.equal(parsePlaceDetails(html, shopUrl, 0).reviews.length, 0);
});

test("combines partial cache entries with JSON-LD and visible shop fields", () => {
  const html = shopScript({ name: "新店名", phoneNos: [], voteTotal: 0, avgPrice: 68, scoreTextList: ["口味:4.8"] }) + `
    <script type="application/ld+json">{"@type":"Restaurant","name":"旧店名","telephone":"1234",
      "aggregateRating":{"ratingValue":4.3,"reviewCount":43}}</script>
    <span class="shop-addr">一号路</span>`;
  const result = parsePlaceDetails(html, shopUrl, 1);
  assert.equal(result.name, "新店名");
  assert.equal(result.rating, "4.3");
  assert.equal(result.reviewCount, "0");
  assert.equal(result.averagePrice, "¥68/人");
  assert.equal(result.phone, "1234");
  assert.equal(result.address, "一号路");
  assert.equal(parsePlaceDetails(shopScript({ name: "小店", scoreText: "4.7" }), shopUrl, 0).rating, "4.7");
});

test("uses business hours or a labeled entry regardless of the position of other extras", () => {
  const shopExtraInfo = { shopExtraInfos: [{ title: "停车", value: "免费" }, { title: "营业时间", value: "全天" }] };
  const data = { name: "小店", shopExtraInfo };
  assert.equal(parsePlaceDetails(shopScript(data), shopUrl, 0).openingHours, "全天");
  const html = shopScript({ ...data, bizStatusTime: { bizTime: "09:00-20:00" } });
  assert.equal(parsePlaceDetails(html, shopUrl, 0).openingHours, "09:00-20:00");
});

test("accepts spaced assignments, escaped braces and adjacent statements without executing scripts", () => {
  const name = '一家"}; \\{店';
  const script = shopScript({ name }).replace("window.__xhrCache__ = ", "window.__xhrCache__=\n")
    .replace("</script>", "throw new Error('page script');</script>");
  const html = `<script>window.__xhrCache__ = {bad};</script>${script}`;
  assert.equal(parsePlaceDetails(html, shopUrl, 0).name, name);
});

test("ignores unrelated endpoints, failed responses, malformed cache data and missing names", () => {
  const fallback = `<h1 class="shop-name">正常店铺</h1><span class="shop-addr">一号路</span>`;
  for (const script of [
    shopScript({ name: "无关商铺" }).replace("shop.bin?", "shop.bin.backup?"),
    shopScript({ name: "失败响应" }).replace('"statusCode":200', '"statusCode":500'),
    shopScript([]),
    shopScript({ name: 0 }),
    `<script type="application/ld+json">{"@type":"Restaurant","name":0}</script>`,
    `<script>window.__xhrCache__ = {bad};</script>`,
  ]) {
    const result = parsePlaceDetails(script + fallback, shopUrl, 0);
    assert.equal(result.name, "正常店铺");
    assert.equal(result.address, "一号路");
  }
  assert.throws(() => parsePlaceDetails(shopScript({ priceText: "¥68/人" }), shopUrl, 0), /未找到店铺/);
});

test("distinguishes verification pages from references inside normal shop content", () => {
  const normal = shopScript({ name: "小店" }) + `<script>const link = "https://verify.meituan.com/";</script>
    <p itemprop="review"><span itemprop="reviewBody">停车场有验证中心</span></p>`;
  assert.equal(parsePlaceDetails(normal, shopUrl, 1).name, "小店");
  for (const html of [
    `<h1>安全验证</h1>`,
    `<div id="spiderindefence"></div>`,
    `<iframe src="https://verify.meituan.com/check"></iframe>`,
    `<script>location.href="https://verify.meituan.com/check";</script>`,
    `<h1>加载中…</h1><script>location.href="https://verify.meituan.com/check";</script>`,
  ]) {
    assert.throws(() => parsePlaceDetails(html, shopUrl, 1), /安全验证/);
  }
});

test("rejects placeholders and preserves legacy headings with a shop name", () => {
  assert.throws(() => parsePlaceDetails("<h1>加载中…</h1>", shopUrl, 0), /未找到店铺/);
  assert.equal(parsePlaceDetails("<h1>人气店</h1>", shopUrl, 0).name, "人气店");
  const mixed = `<h1>人气店</h1><span class="shop-name">加载中…</span>`;
  assert.equal(parsePlaceDetails(mixed, shopUrl, 0).name, "人气店");
});

test("filters placeholder names before applying search limits", () => {
  const html = `<ul class="shop-list">
    <li><a href="/shop/G1"><h4>加载中...</h4></a></li>
    <li><a href="/shop/G2"><h4>火锅店</h4></a></li></ul>`;
  assert.equal(parseSearchResults(html, 1)[0]?.name, "火锅店");
  const jsonLd = `<script type="application/ld+json">[
    {"@type":"Restaurant","name":"加载中","url":"/shop/G1"},
    {"@type":"Restaurant","name":"火锅店","url":"/shop/G2"}]</script>`;
  assert.equal(parseSearchResults(jsonLd, 1)[0]?.name, "火锅店");
  assert.equal(parsePlaceDetails(jsonLd, shopUrl, 0).name, "火锅店");
});

test("prefers a named shop.bin entry while preserving partial data as a fallback", () => {
  const key = "GET_//mapi.dianping.com/mapi/base/unify/shop.bin";
  const html = `<script>window.__xhrCache__ = ${JSON.stringify({
    [`${key}?a`]: { data: {} },
    [`${key}?b`]: { data: { name: "加载中", address: "旧地址" } },
    [`${key}?c`]: { data: { name: "真实店铺", address: "新地址" } },
  })};</script>`;
  assert.equal(parsePlaceDetails(html, shopUrl, 0).address, "新地址");
  const partial = shopScript({ address: "新地址" }) + "<h1>真实店铺</h1>";
  assert.equal(parsePlaceDetails(partial, shopUrl, 0).address, "新地址");
});

test("keeps ratings inside direct review-list children out of the shop score", () => {
  const html = `<h1>火锅店</h1><ul class="review-list"><li>
    <i class="rank-stars" title="五星"></i><p class="review-words">好吃</p></li></ul>`;
  const result = parsePlaceDetails(html, shopUrl, 1);
  assert.equal(result.rating, undefined);
  assert.equal(result.reviews[0]?.rating, "五星");
});

test("recognizes a verification prompt under an access restriction heading", () => {
  const restricted = `<h1>访问受限</h1><p>请完成验证</p>`;
  assert.throws(() => parsePlaceDetails(restricted, shopUrl, 0), /安全验证/);
  const review = `<h1>火锅店</h1><div itemprop="review"><p itemprop="reviewBody">请完成验证后停车</p></div>`;
  assert.equal(parsePlaceDetails(review, shopUrl, 1).name, "火锅店");
});

test("checks every verification notice outside reviews", () => {
  const html = `<p>系统提示</p><h1>访问受限</h1><p>请完成验证</p>`;
  assert.throws(() => parsePlaceDetails(html, shopUrl, 0), /安全验证/);
});

test("treats verification wording inside a review as review text", () => {
  for (const list of [
    `<div itemprop="review"><p itemprop="reviewBody">请完成验证</p></div>`,
    `<div class="reviews-items"><ul><li><p class="review-words">请完成验证</p></li></ul></div>`,
  ]) {
    const result = parsePlaceDetails(`<h1>火锅店</h1>${list}`, shopUrl, 1);
    assert.equal(result.reviews[0]?.content, "请完成验证");
  }
});

test("does not substitute recommended shops for an explicitly empty search", () => {
  const html = `<div class="no-result">没有找到\n相关商户</div>
    <script type="application/ld+json">{"@type":"Restaurant","name":"推荐店","url":"/shop/G1"}</script>`;
  assert.deepEqual(parseSearchResults(html, 10), []);
});

test("reads desktop fields within the shop header when no cache survives", () => {
  const html = `<aside><span class="shopName">附近推荐</span><span class="star-score">5.0</span></aside>
    <div class="pc-shopInfo wx-view"><span class="shopName wx-text">小店(总店)</span>
      <div class="component-star"><span class="star-score score-40">4.4</span></div>
      <span class="reviews">128条</span><span class="price">¥79/人</span>
      <span class="category">重庆火锅</span><span class="scoreText">口味:4.4 环境：4.3 服务:4.6</span>
      <span class="biz-time">10:00-次日01:00</span><span class="addressText">一号路</span>
    </div><div class="component-review-list-v2"></div>`;
  const details = parsePlaceDetails(html, shopUrl, 3);
  assert.equal(details.name, "小店(总店)");
  assert.equal(details.rating, "4.4");
  assert.equal(details.averagePrice, "¥79/人");
  assert.equal(details.reviewCount, "128条");
  assert.equal(details.category, "重庆火锅");
  assert.equal(details.openingHours, "10:00-次日01:00");
  assert.equal(details.address, "一号路");
  assert.deepEqual(details.scores, { 口味: "4.4", 环境: "4.3", 服务: "4.6" });
  assert.deepEqual(details.reviews, []);
  assert.throws(() => parsePlaceDetails(`<aside class="shopName">推荐商户</aside>`, shopUrl, 0), /未找到店铺/);
});

test("detects an alert in the desktop review section without treating a quote as a gate", () => {
  const alert = '<div class="component-review-list-v2" role="alert">请完成验证</div>';
  assert.throws(() => parsePlaceDetails(`<h1>访问受限</h1>${alert}`, shopUrl, 1), /安全验证/);
  const quote = `<h1>火锅店</h1><div class="component-review-list-v2">
    <p class="review-words" role="alert">请完成验证</p><span class="rank-stars" title="五星"></span></div>`;
  const details = parsePlaceDetails(quote, shopUrl, 1);
  assert.equal(details.reviews[0]?.content, "请完成验证");
  assert.equal(details.rating, undefined);
});

test("desktop placeholders do not override valid fallbacks", () => {
  const html = `<script type="application/ld+json">{"@type":"Restaurant","name":"小店",
    "address":"一号路","aggregateRating":{"reviewCount":88}}</script>
    <div class="pc-shopInfo"><span class="shopName">小店</span>
      <span class="reviews">加载中…</span><span class="price">加载中…</span>
      <span class="addressText">请稍候</span><span class="biz-time">Loading...</span>
      <span class="category">正在加载</span></div>`;
  const details = parsePlaceDetails(html, shopUrl, 0, { name: "小店", avgPrice: 68 });
  assert.deepEqual([details.reviewCount, details.averagePrice, details.address, details.openingHours, details.category],
    ["88", "¥68/人", "一号路", undefined, undefined]);
});
