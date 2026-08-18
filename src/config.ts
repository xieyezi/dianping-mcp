import { homedir } from "node:os";
import { resolve } from "node:path";

export interface Config {
  browserExecutablePath?: string;
  cacheTtlMs: number;
  defaultCity: string;
  headless: boolean;
  minimumIntervalMs: number;
  navigationTimeoutMs: number;
  profileDirectory: string;
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) {
    return fallback;
  }

  return !["0", "false", "no", "off"].includes(value.toLowerCase());
}

function parsePositiveInteger(value: string | undefined, fallback: number): number {
  if (value === undefined) {
    return fallback;
  }

  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  return {
    browserExecutablePath: process.env.DP_BROWSER_EXECUTABLE_PATH || undefined,
    cacheTtlMs: parsePositiveInteger(process.env.DP_CACHE_TTL_MS, 300_000),
    defaultCity: process.env.DP_CITY?.trim() || "上海",
    headless: parseBoolean(process.env.DP_HEADLESS, true),
    minimumIntervalMs: parsePositiveInteger(process.env.DP_MIN_INTERVAL_MS, 1_500),
    navigationTimeoutMs: parsePositiveInteger(process.env.DP_NAVIGATION_TIMEOUT_MS, 25_000),
    profileDirectory: resolve(process.env.DP_PROFILE_DIR || resolve(homedir(), ".dianping-mcp", "browser-profile")),
    ...overrides,
  };
}
