const reviewItems = ".reviews-items > ul > li, .reviews-items > li, .review-list > ul > li, .review-list > li, [itemprop='review']";
const desktopReviewList = ".component-review-list-v2";
const reviewBody = ".review-words, [itemprop='reviewBody']";

// Pass these same markers into Playwright and use them on static HTML.
export const markers = {
  desktopShop: ".pc-shopInfo",
  desktopName: ".shopName",
  shopCacheKey: /^GET_(?:https?:)?\/\/mapi\.dianping\.com\/mapi\/base\/unify\/shop\.bin(?:\?|$)/,
  placeholder: /^(?:正在)?(?:加载中|加载|loading|请稍候)[.。…\s]*$/i,
  verificationTitle: /验证中心|安全验证|请完成验证/,
  notice: `body > p, main > p, h1 + p, h1 + div, [role='alert'], ${desktopReviewList}`,
  verificationPrompt: /^\s*(?:请先?)?完成(?:安全)?验证(?:后重试|后继续)?[。！!，\s]*$/,
  verificationSelector: [
    "#spiderindefence", ".spiderindefence", "iframe[src*='//verify.meituan.com/']",
    "form[action*='//verify.meituan.com/']",
  ].join(", "),
  reviewItems,
  reviewBody,
  reviewQuote: `${reviewItems}, ${reviewBody}`,
  reviewContent: `:is(${reviewItems}, ${desktopReviewList}) :is(${reviewBody})`,
  reviewArea: `.reviews-items, .review-list, [itemprop='review'], ${desktopReviewList}, ${reviewBody}`,
  emptyResults: ".no-result, .no-results, .not-found, .search-no-result, #shop-all-list .empty",
  emptyMessage: /(?:没有找到|未找到|没找到|暂无|没有搜到).{0,100}(?:商户|商家|店铺|结果)/,
  searchItems: "#shop-all-list li, .shop-list li",
  searchName: "h4, [data-testid='shop-name']",
  searchLink: ".tit a[href], a[data-click-name='shop_title_click'][href], a[href*='/shop/']",
  businessTypes: ["LocalBusiness", "Restaurant", "Store", "FoodEstablishment"],
};

export const verificationMessage = "大众点评要求完成安全验证。请在浏览器中完成验证后重试。";
export class VerificationRequiredError extends Error {}
