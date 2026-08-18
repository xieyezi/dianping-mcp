#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config.js";
import { DianpingClient } from "./dianping.js";
import { createServer } from "./server.js";

const config = loadConfig();
const client = new DianpingClient(config);
const server = createServer(client, config);
const transport = new StdioServerTransport();

let shuttingDown = false;
async function shutdown(): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  await client.close().catch(() => undefined);
  await server.close().catch(() => undefined);
}

process.once("SIGINT", () => void shutdown().finally(() => process.exit(0)));
process.once("SIGTERM", () => void shutdown().finally(() => process.exit(0)));

await server.connect(transport);
