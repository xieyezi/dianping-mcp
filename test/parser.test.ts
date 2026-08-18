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
