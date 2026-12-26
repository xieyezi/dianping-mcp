import { load, type CheerioAPI } from "cheerio";
import { markers, verificationMessage, VerificationRequiredError } from "./page-state.js";
import type { PlaceDetails, Review, SearchResult } from "./types.js";

const DIANPING_ORIGIN = "https://www.dianping.com";

function clean(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value !== "string") return undefined;
  return value.replace(/\s+/g, " ").trim() || undefined;
}

function shopName(value: unknown): string | undefined {
  const name = typeof value === "string" ? clean(value) : undefined;
  return name && !markers.placeholder.test(name) ? name : undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function absoluteUrl(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }

  try {
    return new URL(value, DIANPING_ORIGIN).toString();
  } catch {
    return undefined;
  }
}

export function shopIdFromUrl(url: string): string | undefined {
  try {
    const match = new URL(url, DIANPING_ORIGIN).pathname.match(/^\/shop\/([A-Za-z0-9_-]+)/);
    return match?.[1];
  } catch {
    return undefined;
  }
}

function parseScores(values: unknown[]): Record<string, string> | undefined {
  const scores: Record<string, string> = {};
  for (const value of values) {
    const match = clean(value)?.match(/^([^：:]+)[：:]\s*(.+)$/);
    if (match) {
      scores[match[1].trim()] = match[2].trim();
    }
  }
  return Object.keys(scores).length > 0 ? scores : undefined;
}

function jsonLdObjects($: CheerioAPI): Record<string, unknown>[] {
  const objects: Record<string, unknown>[] = [];

  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!value || typeof value !== "object") {
      return;
    }

    const object = value as Record<string, unknown>;
    objects.push(object);
    if (object["@graph"]) {
      visit(object["@graph"]);
    }
    if (object.itemListElement) {
      visit(object.itemListElement);
    }
    if (object.item) {
      visit(object.item);
    }
  };

  $('script[type="application/ld+json"]').each((_, element) => {
    try {
      visit(JSON.parse($(element).text()) as unknown);
    } catch {
      // Ignore malformed metadata and continue with visible page content.
    }
  });

  return objects;
}

function schemaType(object: Record<string, unknown>): string[] {
  const value = object["@type"];
  return Array.isArray(value) ? value.map(String) : value ? [String(value)] : [];
}

function isBusinessSchema(object: Record<string, unknown>): boolean {
  return schemaType(object).some((type) => markers.businessTypes.includes(type));
}

function schemaAddress(value: unknown): string | undefined {
  if (typeof value === "string") {
    return clean(value);
  }
  if (!value || typeof value !== "object") {
    return undefined;
  }

  const address = value as Record<string, unknown>;
  return clean(
    [address.addressRegion, address.addressLocality, address.streetAddress]
      .filter((part): part is string => typeof part === "string")
      .join(" "),
  );
}

function resultsFromJsonLd($: CheerioAPI): SearchResult[] {
  const results: SearchResult[] = [];
  for (const object of jsonLdObjects($)) {
    if (!isBusinessSchema(object)) {
      continue;
    }

    const name = shopName(object.name);
    const url = absoluteUrl(typeof object.url === "string" ? object.url : undefined);
    if (!name || !url) {
      continue;
    }

    const aggregate = record(object.aggregateRating);
    const image = Array.isArray(object.image) ? object.image[0] : object.image;
    results.push({
      id: shopIdFromUrl(url),
      name,
      url,
      imageUrl: absoluteUrl(typeof image === "string" ? image : undefined),
      address: schemaAddress(object.address),
      rating: aggregate?.ratingValue ? String(aggregate.ratingValue) : undefined,
      reviewCount: aggregate?.reviewCount ? String(aggregate.reviewCount) : undefined,
    });
  }
  return results;
}

export function parseSearchResults(html: string, limit: number): SearchResult[] {
  const $ = load(html);
  const results: SearchResult[] = [];

  $(markers.searchItems).each((_, element) => {
    if (results.length >= limit) {
      return false;
    }

    const item = $(element);
    const name = shopName(item.find(markers.searchName).first().text());
    const url = absoluteUrl(item.find(markers.searchLink).first().attr("href"));
    if (!name || !url) {
      return;
    }

    const tagContainer = item.find(".tag-addr a span");
    const tagLinks = (tagContainer.length > 0 ? tagContainer : item.find(".tag-addr a"))
      .toArray().map((node) => clean($(node).text())).filter(Boolean);
    const scoreValues = item.find(".comment-list span").toArray().map((node) => $(node).text());
    const image = item.find(".pic img, img").first();
    results.push({
      id: shopIdFromUrl(url),
      name,
      url,
      imageUrl: absoluteUrl(image.attr("data-src") || image.attr("src")),
      category: tagLinks[0],
      region: tagLinks[1],
      address: clean(item.find(".tag-addr .addr, .addr").first().text()),
      rating: clean(item.find(".comment .sml-rank-stars, [class*='rank-stars']").first().attr("title")),
      reviewCount: clean(item.find(".review-num, [class*='review-num']").first().text()),
      averagePrice: clean(item.find(".mean-price, [class*='mean-price']").first().text()),
      scores: parseScores(scoreValues),
    });
  });

  // Recommendation metadata can remain on a page that explicitly reports no matches.
  if (!results.length && $(markers.emptyResults).toArray().some((node) =>
    markers.emptyMessage.test($(node).text().replace(/\s+/g, "")))) return [];

  const combined = [...results, ...resultsFromJsonLd($)];
  const deduplicated = new Map<string, SearchResult>();
  for (const result of combined) {
    const key = result.id || result.url;
    if (!deduplicated.has(key)) {
      deduplicated.set(key, result);
    }
  }
  return [...deduplicated.values()].slice(0, limit);
}

function findBusinessSchema($: CheerioAPI): Record<string, unknown> | undefined {
  const businesses = jsonLdObjects($).filter(isBusinessSchema);
  return businesses.find((item) => shopName(item.name)) ?? businesses[0];
}

function parseReviews($: CheerioAPI, limit: number): Review[] {
  const reviews: Review[] = [];
  const seen = new Set<object>();
  $(markers.reviewContent).each((_, element) => {
    if (reviews.length >= limit) {
      return false;
    }

    const body = $(element);
    const item = body.closest(markers.reviewItems);
    const key = item[0] ?? element;
    const content = clean(body.text());
    if (!content || markers.placeholder.test(content) || seen.has(key) || body.parents(markers.reviewBody).length) return;
    seen.add(key);
    reviews.push({
      author: clean(item.find(".name, .dper-info a, [itemprop='author']").first().text()),
      rating: clean(item.find("[class*='rank-stars'], [itemprop='reviewRating']").first().attr("title")),
      publishedAt: clean(item.find(".time, [itemprop='datePublished']").first().text()),
      content,
    });
  });
  return reviews;
}

// Only decode the assigned JSON object. A script may contain other statements.
function readCache(script: string): Record<string, unknown> | undefined {
  const assignment = /(?:^|;)\s*window\s*\.\s*__xhrCache__\s*=\s*(?=\{)/m.exec(script);
  if (!assignment) return undefined;
  const start = assignment.index + assignment[0].length;
  let depth = 0;
  let quoted = false;
  for (let i = start; i < script.length; i++) {
    const char = script[i];
    if (quoted && char === "\\") {
      i++;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (!quoted && char === "{") {
      depth++;
    } else if (!quoted && char === "}" && --depth === 0) {
      try {
        return record(JSON.parse(script.slice(start, i + 1)));
      } catch {
        return undefined;
      }
    }
  }
}

function cachedShopBin($: CheerioAPI): Record<string, unknown> | undefined {
  let partial: Record<string, unknown> | undefined;
  for (const element of $("script").toArray()) {
    const script = $(element).text();
    if (!script.includes("__xhrCache__")) continue;
    for (const [key, value] of Object.entries(readCache(script) ?? {})) {
      if (!markers.shopCacheKey.test(key)) continue;
      const response = record(value);
      if (response?.statusCode != null && response.statusCode !== 200) continue;
      const data = record(response?.data);
      if (!data) continue;
      if (shopName(data.name)) return data;
      if (!partial && Object.keys(data).length) partial = data;
    }
  }
  return partial;
}

function businessHours(shop: Record<string, unknown>): string | undefined {
  const hours = clean(record(shop.bizStatusTime)?.bizTime);
  if (hours) return hours;

  const extras = record(shop.shopExtraInfo)?.shopExtraInfos;
  if (!Array.isArray(extras)) return undefined;
  for (const entry of extras) {
    const info = record(entry);
    const label = clean(info?.title ?? info?.name ?? info?.label ?? info?.key);
    if (label && /^营业时间[：:]?$/.test(label)) return clean(info?.value);
  }
}

function overallRating(value: unknown): string | undefined {
  // scoreText can also be a list of sub-scores, e.g. "口味:4.5 环境:4.6".
  const match = clean(value)?.match(/^(?:综合评分[：:]?\s*)?(\d(?:\.\d+)?)\s*分?$/);
  return match && Number(match[1]) <= 5 ? match[1] : undefined;
}

export function parsePlaceDetails(
  html: string, sourceUrl: string, reviewLimit: number, liveShop?: Record<string, unknown>,
): PlaceDetails {
  const $ = load(html);

  const shop = liveShop ?? cachedShopBin($) ?? {};
  const schema = findBusinessSchema($);
  const heading = $("h1").first().text().trim();
  const desktop = $(markers.desktopShop).first();
  const desktopText = (selector: string) => {
    const value = clean(desktop.find(selector).first().text());
    return value && !markers.placeholder.test(value) ? value : undefined;
  };
  // The desktop heading includes the branch, while shop.bin may only name the chain.
  const name = desktopText(markers.desktopName) ?? shopName(shop.name) ?? shopName(schema?.name)
    ?? shopName($(".shop-name").first().text()) ?? shopName(heading);
  const first = $("body").contents().first();
  const hasPrompt = (first[0]?.type === "text" && markers.verificationPrompt.test(first.text()))
    || $(markers.notice).toArray().some((node) => {
      const notice = $(node);
      return markers.verificationPrompt.test(notice.text())
        && !notice.closest(markers.reviewQuote).length && !notice.find(markers.reviewQuote).length;
    });
  // Ignore unrelated verification links in scripts and reviews.
  const redirect = !name && /\blocation\s*(?:\.\s*(?:href\s*=|(?:assign|replace)\s*\()|=)\s*["'](?:https?:)?\/\/verify\.meituan\.com(?:\/|["'])/i.test(html);
  if (markers.verificationTitle.test($("title").text()) || markers.verificationTitle.test(heading)
      || hasPrompt || $(markers.verificationSelector).length || redirect) {
    throw new VerificationRequiredError(verificationMessage);
  }
  if (!name) {
    throw new Error("页面中未找到店铺信息，点评页面结构可能已经变化");
  }

  const aggregate = record(schema?.aggregateRating);
  const schemaImage = Array.isArray(schema?.image) ? schema.image[0] : schema?.image;
  const phones = Array.isArray(shop.phoneNos) ? shop.phoneNos.map(clean).filter(Boolean).join(" / ") : undefined;
  const price = clean(shop.avgPrice);
  const scoreValues = $(".comment_score .item, .brief-info .item").toArray().map((node) => $(node).text());
  const desktopScores = desktopText(".scoreText");
  if (desktopScores) scoreValues.push(...desktopScores.split(/\s+(?=[^\s:：]+[:：])/));
  if (Array.isArray(shop.scoreTextList)) scoreValues.push(...shop.scoreTextList);
  const scores = parseScores(scoreValues);
  const rating = overallRating(desktopText(".component-star .star-score"))
    ?? overallRating(shop.scoreText) ?? overallRating(scores?.综合评分) ?? overallRating(aggregate?.ratingValue)
    ?? clean($("[class*='rank-stars']").filter((_, el) => !$(el).closest(markers.reviewArea).length).first().attr("title"));

  return {
    id: shopIdFromUrl(sourceUrl),
    name,
    url: sourceUrl,
    imageUrl: absoluteUrl(clean(shop.defaultPic)) ?? absoluteUrl(clean(schemaImage))
      ?? absoluteUrl($(".photos-container img, .shop-img img").first().attr("src")),
    category: clean(shop.categoryName) ?? desktopText(".category") ?? clean($(".breadcrumb a").last().text()),
    address: clean(shop.address) ?? desktopText(".addressText") ?? schemaAddress(schema?.address)
      ?? clean($(".expand-info.address .item, .shop-addr, [itemprop='street-address']").first().text()),
    phone: clean(phones) ?? clean(schema?.telephone)
      ?? clean($(".expand-info.tel .item, .shopinfor .tel, [itemprop='telephone']").first().text()),
    openingHours: businessHours(shop) ?? desktopText(".biz-time")
      ?? clean($(".business-info .info-name:contains('营业时间')").parent().text())
      ?? clean($("[itemprop='openingHours']").first().text()),
    rating,
    reviewCount: clean(shop.voteTotal) ?? desktopText(".reviews") ?? clean(aggregate?.reviewCount)
      ?? clean($("#reviewCount, .review-count").first().text()),
    averagePrice: clean(shop.priceText) ?? desktopText(".price")
      ?? (price ? `¥${price}/人` : clean($("#avgPriceTitle, .average").first().text())),
    scores,
    reviews: parseReviews($, reviewLimit),
    fetchedAt: new Date().toISOString(),
  };
}
