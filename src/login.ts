#!/usr/bin/env node
import { loadConfig } from "./config.js";
import { BrowserSession } from "./browser.js";

const config = loadConfig({ headless: false });
const browser = new BrowserSession(config);
const page = await browser.newPage();

console.error(`登录资料目录：${config.profileDirectory}`);
console.error("请在打开的浏览器中登录大众点评并完成可能出现的安全验证。完成后回到终端按 Ctrl+C。\n");

try {
  await page.goto("https://www.dianping.com/", { waitUntil: "domcontentloaded" });
} catch (error) {
  console.error(`首页暂时无法自动打开：${error instanceof Error ? error.message : String(error)}`);
  console.error("浏览器仍会保持打开；请手动访问 https://www.dianping.com/ 完成登录。\n");
}

await new Promise<void>((resolve) => {
  process.once("SIGINT", resolve);
  process.once("SIGTERM", resolve);
});

await browser.close();
