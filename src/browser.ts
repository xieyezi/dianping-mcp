import { existsSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { chromium, errors, type BrowserContext, type Page } from "playwright-core";
import type { Config } from "./config.js";
import { markers, verificationMessage, VerificationRequiredError } from "./page-state.js";
import type { SessionStatus } from "./types.js";

const SESSION_CHECK_URL = "https://www.dianping.com/search/keyword/1/0_%E7%81%AB%E9%94%85";

export class BrowserUnavailableError extends Error {}
export class LoginRequiredError extends Error {}
export { VerificationRequiredError };

function browserCandidates(): string[] {
  if (platform() === "darwin") {
    return [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
    ];
  }

  if (platform() === "win32") {
    const localAppData = process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local");
    const programFiles = process.env.PROGRAMFILES || "C:\\Program Files";
    return [
      join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
      join(localAppData, "Google", "Chrome", "Application", "chrome.exe"),
      join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
    ];
  }

  return [
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/microsoft-edge",
  ];
}

export function findBrowserExecutable(configuredPath?: string): string {
  if (configuredPath) {
    if (!existsSync(configuredPath)) {
      throw new BrowserUnavailableError(`DP_BROWSER_EXECUTABLE_PATH 指向的文件不存在：${configuredPath}`);
    }
    return configuredPath;
  }

  const detected = browserCandidates().find(existsSync);
  if (!detected) {
    throw new BrowserUnavailableError("未找到 Chrome、Edge 或 Chromium。请安装浏览器，或设置 DP_BROWSER_EXECUTABLE_PATH");
  }
  return detected;
}

const messages = {
  login_required: "大众点评会话尚未登录或已失效。请运行登录命令后重试。",
  verification_required: verificationMessage,
  ready: "浏览器会话可以访问大众点评。",
  unavailable: "未能确认大众点评页面已就绪，请检查网络或页面状态。",
};

type PageSignal = { state: SessionStatus["state"]; shop?: Record<string, unknown>; pendingShop?: boolean };
type WaitOptions = { isShop: boolean; waitForShop?: boolean; waitForReviews?: boolean };

// Playwright runs this function in the page, so it can only use its arguments and DOM globals.
function pageState({ isShop, waitForShop, waitForReviews, markers: m }: WaitOptions & { markers: typeof markers }): PageSignal | false {
  const heading = document.querySelector("h1")?.textContent?.trim() ?? "";
  const hasPrompt = m.verificationPrompt.test(document.body?.firstChild?.nodeValue ?? "")
    || Array.from(document.querySelectorAll(m.notice)).some((node) =>
      m.verificationPrompt.test(node.textContent ?? "") && !node.closest(m.reviewQuote) && !node.querySelector(m.reviewQuote));
  if (location.hostname === "verify.meituan.com" || location.pathname.includes("spiderindefence")
      || m.verificationTitle.test(document.title) || m.verificationTitle.test(heading)
      || document.querySelector(m.verificationSelector) || hasPrompt) {
    return { state: "verification_required" };
  }
  if (["login.dianping.com", "mlogin.dianping.com", "account.dianping.com"].includes(location.hostname)) {
    return { state: "login_required" };
  }
  const fallback: PageSignal = { state: "ready" };
  if (isShop) {
    const missingReviews = waitForReviews && !Array.from(document.querySelectorAll(m.reviewContent))
      .some((body) => {
        const text = body.textContent?.trim();
        return text && !m.placeholder.test(text);
      });
    type ShopResponse = { statusCode?: number; data?: Record<string, unknown> };
    const cache = (window as Window & { __xhrCache__?: Record<string, ShopResponse> }).__xhrCache__;
    for (const key of Object.keys(cache ?? {})) {
      if (!m.shopCacheKey.test(key)) continue;
      const response = cache?.[key];
      if (response?.statusCode != null && response.statusCode !== 200) continue;
      const shop = response?.data;
      const name = typeof shop?.name === "string" ? shop.name.trim() : "";
      // In-memory updates are not preserved by page.content().
      if (name && !m.placeholder.test(name)) {
        if (missingReviews && !/^0(?:条)?$/.test(String(shop?.voteTotal))) return false;
        return { state: "ready", shop };
      }
      if (shop && typeof shop === "object" && !Array.isArray(shop) && Object.keys(shop).length) fallback.shop ??= shop;
    }
    if (waitForShop || missingReviews) return false;
    // A script can announce a deferred cache before the object exists.
    if (cache || Array.from(document.scripts).some((script) => script.textContent?.includes("__xhrCache__"))) {
      fallback.pendingShop = true;
    }
    const name = document.querySelector(".shop-name")?.textContent?.trim();
    const desktopName = document.querySelector(m.desktopShop)?.querySelector(m.desktopName)?.textContent?.trim();
    if ([desktopName, name, heading].some((value) => value && !m.placeholder.test(value))) return fallback;
  } else {
    for (const element of document.querySelectorAll(m.emptyResults)) {
      if (m.emptyMessage.test(element.textContent?.replace(/\s+/g, "") ?? "")) {
        return { state: "ready" };
      }
    }
    for (const item of document.querySelectorAll(m.searchItems)) {
      const name = item.querySelector(m.searchName)?.textContent?.trim();
      if (name && !m.placeholder.test(name) && item.querySelector(m.searchLink)?.getAttribute("href")) {
        return { state: "ready" };
      }
    }
  }
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    const pending: unknown[] = [];
    try {
      pending.push(JSON.parse(script.textContent ?? ""));
    } catch {
      continue;
    }
    while (pending.length) {
      const entry = pending.pop();
      if (Array.isArray(entry)) {
        pending.push(...entry);
        continue;
      }
      if (!entry || typeof entry !== "object") continue;
      const item = entry as Record<string, unknown>;
      const type = item["@type"];
      const name = typeof item.name === "string" ? item.name.trim() : "";
      if (name && !m.placeholder.test(name) && (isShop || (typeof item.url === "string" && item.url.trim()))
          && (Array.isArray(type) ? type : [type]).some((value) => m.businessTypes.includes(value))) {
        return fallback;
      }
      pending.push(item["@graph"], item.itemListElement, item.item);
    }
  }
  return false;
}

export class BrowserSession {
  private contextPromise?: Promise<BrowserContext>;

  constructor(private readonly config: Config) {}

  private async context(): Promise<BrowserContext> {
    if (!this.contextPromise) {
      this.contextPromise = chromium.launchPersistentContext(this.config.profileDirectory, {
        executablePath: findBrowserExecutable(this.config.browserExecutablePath),
        headless: this.config.headless,
        locale: "zh-CN",
        viewport: { width: 1440, height: 960 },
        args: ["--lang=zh-CN"],
      }).catch((error: unknown) => {
        this.contextPromise = undefined;
        const message = error instanceof Error ? error.message : String(error);
        throw new BrowserUnavailableError(`无法启动浏览器：${message}`);
      });
    }
    return this.contextPromise;
  }

  async newPage(): Promise<Page> {
    const context = await this.context();
    const page = await context.newPage();
    page.setDefaultNavigationTimeout(this.config.navigationTimeoutMs);
    page.setDefaultTimeout(this.config.navigationTimeoutMs);
    return page;
  }

  private async waitForState(page: Page, options: WaitOptions, timeout: number): Promise<PageSignal> {
    const args = { ...options, markers };
    const handle = await page.waitForFunction(pageState, args, { polling: 100, timeout }).catch((error: unknown) => {
      if (!(error instanceof errors.TimeoutError)) throw error;
      return undefined;
    });
    if (!handle) {
      // Optional data can be missing. Recheck redirects before accepting a fallback.
      return (await page.evaluate(pageState, { isShop: options.isShop, markers })) || { state: "unavailable" };
    }
    try {
      return (await handle.jsonValue()) || { state: "unavailable" };
    } finally {
      await handle.dispose();
    }
  }

  private async open(page: Page, url: string, reviewLimit = 0): Promise<SessionStatus & PageSignal> {
    const response = await page.goto(url, { waitUntil: "domcontentloaded" });
    const isShop = new URL(url).pathname.startsWith("/shop/");
    if (response && response.status() >= 400) {
      // An error page can contain a perfectly ordinary-looking h1.
      const gate = await page.evaluate(pageState, { isShop, markers });
      if (gate && (gate.state === "login_required" || gate.state === "verification_required")) {
        return { state: gate.state, message: messages[gate.state] };
      }
      throw new Error(`大众点评页面返回 HTTP ${response.status()}。`);
    }
    const configured = this.config.navigationTimeoutMs || 5_000;
    const timeout = isShop ? configured : Math.min(configured, 5_000);
    let signal = await this.waitForState(page, { isShop }, timeout);
    // Reviews and a pending XHR can arrive after the heading. Give them one shared deadline.
    const waitForReviews = reviewLimit > 0;
    if (isShop && signal.state === "ready" && (signal.pendingShop || waitForReviews)) {
      const options = { isShop, waitForShop: signal.pendingShop, waitForReviews };
      signal = await this.waitForState(page, options, Math.min(timeout, 1_500));
    }
    const current = new URL(page.url());
    return { ...signal, message: messages[signal.state], currentUrl: current.origin + current.pathname };
  }

  async navigate(page: Page, url: string, reviewLimit = 0): Promise<PageSignal["shop"]> {
    const status = await this.open(page, url, reviewLimit);
    if (status.state === "unavailable") {
      throw new Error(status.message);
    }
    if (status.state === "login_required") {
      throw new LoginRequiredError(status.message);
    }
    if (status.state === "verification_required") {
      throw new VerificationRequiredError(status.message);
    }
    return status.shop;
  }

  async checkStatus(): Promise<SessionStatus> {
    let page: Page | undefined;
    try {
      page = await this.newPage();
      return await this.open(page, SESSION_CHECK_URL);
    } catch (error) {
      return {
        state: "unavailable",
        message: error instanceof Error ? error.message : String(error),
      };
    } finally {
      await page?.close().catch(() => undefined);
    }
  }

  async close(): Promise<void> {
    if (!this.contextPromise) {
      return;
    }
    const context = await this.contextPromise.catch(() => undefined);
    this.contextPromise = undefined;
    await context?.close();
  }
}
