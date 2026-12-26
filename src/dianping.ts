import type { Config } from "./config.js";
import { buildSearchUrl, resolveCity } from "./cities.js";
import { BrowserSession } from "./browser.js";
import { parsePlaceDetails, parseSearchResults, shopIdFromUrl } from "./parser.js";
import type { PlaceDetails, SearchResponse, SessionStatus } from "./types.js";

interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}

function normalizeShopUrl(value: string): string {
  const trimmed = value.trim();
  if (/^[A-Za-z0-9_-]+$/.test(trimmed)) {
    return `https://www.dianping.com/shop/${trimmed}`;
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error("店铺参数必须是大众点评店铺 ID 或完整店铺 URL");
  }

  if (url.protocol !== "https:" || !/(^|\.)dianping\.com$/i.test(url.hostname) || !shopIdFromUrl(url.toString())) {
    throw new Error("只允许访问 https://*.dianping.com/shop/<店铺ID> 形式的店铺地址");
  }
  return `https://www.dianping.com/shop/${shopIdFromUrl(url.toString())}`;
}

export class DianpingClient {
  private readonly browser: BrowserSession;
  private readonly cache = new Map<string, CacheEntry<unknown>>();
  private throttleChain: Promise<void> = Promise.resolve();
  private nextRequestAt = 0;

  constructor(private readonly config: Config) {
    this.browser = new BrowserSession(config);
  }

  private async throttle(): Promise<void> {
    const wait = this.throttleChain.then(async () => {
      const delay = Math.max(0, this.nextRequestAt - Date.now());
      if (delay > 0) {
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      this.nextRequestAt = Date.now() + this.config.minimumIntervalMs;
    });
    this.throttleChain = wait.catch(() => undefined);
    await wait;
  }

  private cached<T>(key: string): T | undefined {
    const entry = this.cache.get(key);
    if (!entry) {
      return undefined;
    }
    if (entry.expiresAt <= Date.now()) {
      this.cache.delete(key);
      return undefined;
    }
    return entry.value as T;
  }

  private remember<T>(key: string, value: T): T {
    this.cache.set(key, { expiresAt: Date.now() + this.config.cacheTtlMs, value });
    return value;
  }

  async search(keyword: string, cityValue: string, page: number, limit: number): Promise<SearchResponse> {
    const city = resolveCity(cityValue);
    const sourceUrl = buildSearchUrl(city.id, keyword, page);
    const cacheKey = `search:${sourceUrl}:${limit}`;
    const hit = this.cached<SearchResponse>(cacheKey);
    if (hit) {
      return hit;
    }

    await this.throttle();
    const browserPage = await this.browser.newPage();
    try {
      await this.browser.navigate(browserPage, sourceUrl);
      const results = parseSearchResults(await browserPage.content(), limit);
      if (results.length === 0) {
        throw new Error("未解析到搜索结果。可能确实没有结果，也可能是大众点评页面结构已经变化");
      }
      return this.remember(cacheKey, {
        keyword,
        city,
        page,
        count: results.length,
        results,
        sourceUrl,
        fetchedAt: new Date().toISOString(),
      });
    } finally {
      await browserPage.close().catch(() => undefined);
    }
  }

  async details(shopIdOrUrl: string, reviewLimit: number): Promise<PlaceDetails> {
    const sourceUrl = normalizeShopUrl(shopIdOrUrl);
    const cacheKey = `details:${sourceUrl}:${reviewLimit}`;
    const hit = this.cached<PlaceDetails>(cacheKey);
    if (hit) {
      return hit;
    }

    await this.throttle();
    const browserPage = await this.browser.newPage();
    try {
      const shop = await this.browser.navigate(browserPage, sourceUrl, reviewLimit);
      const details = parsePlaceDetails(await browserPage.content(), sourceUrl, reviewLimit, shop);
      return this.remember(cacheKey, details);
    } finally {
      await browserPage.close().catch(() => undefined);
    }
  }

  status(): Promise<SessionStatus> {
    return this.browser.checkStatus();
  }

  close(): Promise<void> {
    return this.browser.close();
  }
}

export { normalizeShopUrl };
