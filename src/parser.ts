import { load, type CheerioAPI } from "cheerio";
import type { PlaceDetails, Review, SearchResult } from "./types.js";

const DIANPING_ORIGIN = "https://www.dianping.com";

function clean(value: string | undefined): string | undefined {
  const normalized = value?.replace(/\s+/g, " ").trim();
  return normalized || undefined;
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

function parseScores(values: string[]): Record<string, string> | undefined {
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
    const types = schemaType(object);
    if (!types.some((type) => ["LocalBusiness", "Restaurant", "Store", "FoodEstablishment"].includes(type))) {
      continue;
    }

    const name = clean(typeof object.name === "string" ? object.name : undefined);
    const url = absoluteUrl(typeof object.url === "string" ? object.url : undefined);
    if (!name || !url) {
      continue;
    }

    const aggregate = object.aggregateRating && typeof object.aggregateRating === "object"
      ? object.aggregateRating as Record<string, unknown>
      : undefined;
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

  $("#shop-all-list li, .shop-list li").each((_, element) => {
    if (results.length >= limit) {
      return false;
    }

    const item = $(element);
    const name = clean(item.find(".tit h4, h4, [data-testid='shop-name']").first().text());
    const url = absoluteUrl(item.find(".tit a, a[data-click-name='shop_title_click'], a[href*='/shop/']").first().attr("href"));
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
  return jsonLdObjects($).find((object) => schemaType(object).some((type) =>
    ["LocalBusiness", "Restaurant", "Store", "FoodEstablishment"].includes(type),
  ));
}

function parseReviews($: CheerioAPI, limit: number): Review[] {
  const reviews: Review[] = [];
  $(".reviews-items > ul > li, .reviews-items > li, .review-list > ul > li, [itemprop='review']").each((_, element) => {
    if (reviews.length >= limit) {
      return false;
    }

    const item = $(element);
    const content = clean(item.find(".review-words, .main-review .review-words, [itemprop='reviewBody']").first().text());
    if (!content) {
      return;
    }
    reviews.push({
      author: clean(item.find(".name, .dper-info a, [itemprop='author']").first().text()),
      rating: clean(item.find("[class*='rank-stars'], [itemprop='reviewRating']").first().attr("title")),
      publishedAt: clean(item.find(".time, [itemprop='datePublished']").first().text()),
      content,
    });
  });
  return reviews;
}

export function parsePlaceDetails(html: string, sourceUrl: string, reviewLimit: number): PlaceDetails {
  const $ = load(html);
  const schema = findBusinessSchema($);
  const aggregate = schema?.aggregateRating && typeof schema.aggregateRating === "object"
    ? schema.aggregateRating as Record<string, unknown>
    : undefined;
  const schemaImage = Array.isArray(schema?.image) ? schema.image[0] : schema?.image;
  const scoreValues = $(".comment_score .item, .brief-info .item").toArray().map((node) => $(node).text());
  const name = clean(typeof schema?.name === "string" ? schema.name : undefined)
    || clean($("h1.shop-name, h1").first().text());

  if (!name) {
    throw new Error("页面中未找到店铺信息，点评页面结构可能已经变化");
  }

  return {
    id: shopIdFromUrl(sourceUrl),
    name,
    url: sourceUrl,
    imageUrl: absoluteUrl(typeof schemaImage === "string" ? schemaImage : $(".photos-container img, .shop-img img").first().attr("src")),
    category: clean($(".breadcrumb a").last().text()),
    address: schemaAddress(schema?.address) || clean($(".expand-info.address .item, .shop-addr, [itemprop='street-address']").first().text()),
    phone: clean(typeof schema?.telephone === "string" ? schema.telephone : undefined)
      || clean($(".expand-info.tel .item, .shopinfor .tel, [itemprop='telephone']").first().text()),
    openingHours: clean($(".business-info .info-name:contains('营业时间')").parent().text())
      || clean($("[itemprop='openingHours']").first().text()),
    rating: aggregate?.ratingValue ? String(aggregate.ratingValue) : clean($("[class*='rank-stars']").first().attr("title")),
    reviewCount: aggregate?.reviewCount ? String(aggregate.reviewCount) : clean($("#reviewCount, .review-count").first().text()),
    averagePrice: clean($("#avgPriceTitle, .average").first().text()),
    scores: parseScores(scoreValues),
    reviews: parseReviews($, reviewLimit),
    fetchedAt: new Date().toISOString(),
  };
}
