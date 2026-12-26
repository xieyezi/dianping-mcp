import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { BrowserUnavailableError, LoginRequiredError, VerificationRequiredError } from "./browser.js";
import type { Config } from "./config.js";
import { DianpingClient } from "./dianping.js";

function jsonContent(value: unknown): { type: "text"; text: string }[] {
  return [{ type: "text", text: JSON.stringify(value, null, 2) }];
}

function toolError(error: unknown) {
  let message = error instanceof Error ? error.message : String(error);
  if (error instanceof LoginRequiredError || error instanceof VerificationRequiredError) {
    message += " 开发模式运行 `npm run login`；安装为 npm 包后运行 `dianping-mcp-login`。";
  } else if (error instanceof BrowserUnavailableError) {
    message += " 可通过 DP_BROWSER_EXECUTABLE_PATH 指定浏览器可执行文件。";
  }

  return {
    isError: true as const,
    content: [{ type: "text" as const, text: message }],
  };
}

export function createServer(client: DianpingClient, config: Config): McpServer {
  const server = new McpServer(
    { name: "dianping-mcp-server", version: "0.1.0" },
    {
      instructions: "搜索大众点评商户及读取店铺详情。搜索前需用 dianping-mcp-login 建立本地登录会话。仅用于个人、低频检索。",
    },
  );

  server.registerTool(
    "search_places",
    {
      title: "搜索大众点评商户",
      description: "按城市和关键词搜索大众点评上的餐厅、景点、酒店或其他本地商户。",
      inputSchema: {
        keyword: z.string().trim().min(1).max(80).describe("搜索词，例如：静安寺 火锅"),
        city: z.string().trim().min(1).default(config.defaultCity).describe("城市中文名、拼音或大众点评城市 ID"),
        page: z.number().int().min(1).max(10).default(1).describe("结果页码"),
        limit: z.number().int().min(1).max(20).default(10).describe("最多返回的商户数"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ keyword, city, page, limit }) => {
      try {
        const result = await client.search(keyword, city, page, limit);
        return {
          content: jsonContent(result),
          structuredContent: JSON.parse(JSON.stringify(result)) as Record<string, unknown>,
        };
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "get_place_details",
    {
      title: "读取大众点评店铺详情",
      description: "按店铺 ID 或 URL 读取地址、电话、营业时间、评分和页面可读的评论。reviewCount 为评价总数，reviews 仅包含读到的正文。",
      inputSchema: {
        shop: z.string().trim().min(1).max(500).describe("大众点评店铺 ID 或 /shop/ 店铺 URL"),
        reviewLimit: z.number().int().min(0).max(10).default(5).describe("最多返回的评论数。只查店铺信息时传 0，正文不可用时留意 reviewNotice"),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ shop, reviewLimit }) => {
      try {
        const result = await client.details(shop, reviewLimit);
        return {
          content: jsonContent(result),
          structuredContent: JSON.parse(JSON.stringify(result)) as Record<string, unknown>,
        };
      } catch (error) {
        return toolError(error);
      }
    },
  );

  server.registerTool(
    "check_session",
    {
      title: "检查大众点评会话",
      description: "检查本地浏览器、登录状态及是否需要完成安全验证。",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async () => {
      const result = await client.status();
      return {
        content: jsonContent(result),
        structuredContent: JSON.parse(JSON.stringify(result)) as Record<string, unknown>,
        isError: result.state !== "ready",
      };
    },
  );

  return server;
}
