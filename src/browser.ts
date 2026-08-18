import { existsSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import type { Config } from "./config.js";
import type { SessionStatus } from "./types.js";

const SESSION_CHECK_URL = "https://www.dianping.com/search/keyword/1/0_%E7%81%AB%E9%94%85";

export class BrowserUnavailableError extends Error {}
export class LoginRequiredError extends Error {}
export class VerificationRequiredError extends Error {}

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

function pageStatus(url: string, title: string, bodyText: string): SessionStatus {
  if (url.includes("verify.meituan.com") || title.includes("验证中心") || bodyText.includes("完成验证")) {
    return {
      state: "verification_required",
      message: "大众点评要求完成安全验证。请运行登录命令，在浏览器中完成验证后重试。",
      currentUrl: url,
    };
  }

  if (url.includes("login.dianping.com") || url.includes("mlogin.dianping.com")) {
    return {
      state: "login_required",
      message: "大众点评会话尚未登录或已失效。请运行登录命令后重试。",
      currentUrl: url,
    };
  }

  return {
    state: "ready",
    message: "浏览器会话可以访问大众点评。",
    currentUrl: url,
  };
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

  async navigate(page: Page, url: string): Promise<void> {
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => undefined);
    await page.waitForSelector("#shop-all-list li, .shop-name, h1", { timeout: 5_000 }).catch(() => undefined);
    const status = await this.statusForPage(page);
    if (status.state === "login_required") {
      throw new LoginRequiredError(status.message);
    }
    if (status.state === "verification_required") {
      throw new VerificationRequiredError(status.message);
    }
  }

  async checkStatus(): Promise<SessionStatus> {
    let page: Page | undefined;
    try {
      page = await this.newPage();
      await page.goto(SESSION_CHECK_URL, { waitUntil: "domcontentloaded" });
      return await this.statusForPage(page);
    } catch (error) {
      return {
        state: "unavailable",
        message: error instanceof Error ? error.message : String(error),
      };
    } finally {
      await page?.close().catch(() => undefined);
    }
  }

  private async statusForPage(page: Page): Promise<SessionStatus> {
    const [title, bodyText] = await Promise.all([
      page.title().catch(() => ""),
      page.locator("body").innerText({ timeout: 2_000 }).catch(() => ""),
    ]);
    return pageStatus(page.url(), title, bodyText.slice(0, 5_000));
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
