import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { limit, maxPageSize } from "./xiaohongshu/entity/pagination.js";

const defaultProfileDir = fileURLToPath(new URL("../.xiaohongshu-profile", import.meta.url));
const defaultConfigPath = fileURLToPath(new URL("../config.json", import.meta.url));

const maxPagesSchema = z.number().int().positive();
const timerDurationSchema = z.number().int().positive().max(2_147_483_647);
const taskTimeoutSecondsSchema = z.number().min(0.001).max(2_147_483.647);
const portSchema = z.number().int().min(1).max(65535);
const transportSchema = z.enum(["http", "stdio"]);
const apiKeySchema = z.string().regex(/^[A-Za-z0-9._~+/-]+=*$/, "must be a non-empty Bearer token");
const fileConfigSchema = z.strictObject({
  server: z.strictObject({
    transport: transportSchema.optional(),
    host: z.string().trim().min(1).optional(),
    port: portSchema.optional(),
    apiKey: apiKeySchema.optional(),
  }).optional(),
  browser: z.strictObject({
    headed: z.boolean().optional(),
    profileDir: z.string().trim().min(1).optional(),
  }).optional(),
  login: z.strictObject({
    timeoutMs: timerDurationSchema.optional(),
  }).optional(),
  note: z.strictObject({
    commentLimit: limit.optional(),
  }).optional(),
  pageCache: z.strictObject({
    maxPages: maxPagesSchema.optional(),
    idleTtlMs: timerDurationSchema.optional(),
    taskTimeoutSeconds: taskTimeoutSecondsSchema.optional(),
  }).optional(),
});

function readConfigFile(path: string, optional: boolean) {
  let source: string;
  try {
    source = readFileSync(path, "utf8");
  } catch (error) {
    if (optional && (error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`无法读取配置文件 ${path}：${(error as Error).message}`, { cause: error });
  }
  let data: unknown;
  try {
    data = JSON.parse(source);
  } catch (error) {
    throw new Error(`配置文件 ${path} 必须是合法的 JSON`, { cause: error });
  }
  const result = fileConfigSchema.safeParse(data);
  if (!result.success) {
    const issues = result.error.issues.map(issue => `${issue.path.join(".") || "(根对象)"}: ${issue.message}`);
    throw new Error(`配置文件 ${path} 无效：${issues.join("，")}`);
  }
  return result.data;
}

export function loadConfig(env: NodeJS.ProcessEnv): AppConfig {
  const path = env.XIAOHONGSHU_CONFIG ? resolve(env.XIAOHONGSHU_CONFIG) : defaultConfigPath;
  const file = readConfigFile(path, !env.XIAOHONGSHU_CONFIG);
  const commentLimit = limit.safeParse(Number(env.XIAOHONGSHU_NOTE_COMMENT_LIMIT ?? file.note?.commentLimit ?? 5));
  if (!commentLimit.success) {
    throw new Error(`XIAOHONGSHU_NOTE_COMMENT_LIMIT must be an integer between 1 and ${maxPageSize}`);
  }
  const pageIdleTtlMs = Number(env.XIAOHONGSHU_PAGE_IDLE_TTL_MS ?? file.pageCache?.idleTtlMs ?? 300_000);
  if (!timerDurationSchema.safeParse(pageIdleTtlMs).success) {
    throw new Error("XIAOHONGSHU_PAGE_IDLE_TTL_MS must be a positive timer duration");
  }
  const maxPages = Number(env.XIAOHONGSHU_MAX_PAGES ?? file.pageCache?.maxPages ?? 6);
  if (!maxPagesSchema.safeParse(maxPages).success) {
    throw new Error("XIAOHONGSHU_MAX_PAGES must be a positive integer");
  }
  const taskTimeoutSeconds = Number(env.XIAOHONGSHU_BROWSER_TASK_TIMEOUT_SECONDS ?? file.pageCache?.taskTimeoutSeconds ?? 45);
  if (!taskTimeoutSecondsSchema.safeParse(taskTimeoutSeconds).success) {
    throw new Error("XIAOHONGSHU_BROWSER_TASK_TIMEOUT_SECONDS must be between 0.001 and 2147483.647 seconds");
  }
  const configuredProfile = file.browser?.profileDir;
  const profileDir = env.XIAOHONGSHU_PROFILE ? resolve(env.XIAOHONGSHU_PROFILE)
    : configuredProfile ? resolve(dirname(path), configuredProfile) : defaultProfileDir;
  const port = Number(env.XIAOHONGSHU_HTTP_PORT ?? file.server?.port ?? 3001);
  if (!portSchema.safeParse(port).success) {
    throw new Error("XIAOHONGSHU_HTTP_PORT must be an integer between 1 and 65535");
  }
  const transport = transportSchema.safeParse(env.XIAOHONGSHU_TRANSPORT ?? file.server?.transport ?? "http");
  if (!transport.success) {
    throw new Error('XIAOHONGSHU_TRANSPORT must be "http" or "stdio"');
  }
  const apiKey = env.XIAOHONGSHU_API_KEY ?? file.server?.apiKey;
  if (apiKey !== undefined && !apiKeySchema.safeParse(apiKey).success) {
    throw new Error("XIAOHONGSHU_API_KEY must be a non-empty Bearer token");
  }
  const loginTimeoutMs = Number(env.XIAOHONGSHU_LOGIN_TIMEOUT_MS ?? file.login?.timeoutMs ?? 60_000);
  if (!timerDurationSchema.safeParse(loginTimeoutMs).success) {
    throw new Error("XIAOHONGSHU_LOGIN_TIMEOUT_MS must be an integer between 1 and 2147483647");
  }
  return Object.freeze({
    server: Object.freeze({
      transport: transport.data,
      host: env.XIAOHONGSHU_HTTP_HOST ?? file.server?.host ?? "127.0.0.1",
      port,
      ...(apiKey === undefined ? {} : { apiKey }),
    }),
    browser: Object.freeze({
      profileDir,
      storageStatePath: join(profileDir, "storage-state.json"),
      headed: env.XIAOHONGSHU_HEADED === undefined ? file.browser?.headed ?? false : env.XIAOHONGSHU_HEADED === "1",
      responseTimeoutMs: 8_000,
    }),
    login: Object.freeze({ timeoutMs: loginTimeoutMs }),
    note: Object.freeze({ commentLimit: commentLimit.data }),
    pageCache: Object.freeze({ idleTtlMs: pageIdleTtlMs, maxPages, taskTimeoutSeconds }),
  });
}

export interface AppConfig {
  readonly server: {
    readonly transport: "http" | "stdio";
    readonly host: string;
    readonly port: number;
    readonly apiKey?: string;
  };
  readonly browser: {
    readonly profileDir: string;
    readonly storageStatePath: string;
    readonly headed: boolean;
    readonly responseTimeoutMs: number;
  };
  readonly login: {
    readonly timeoutMs: number;
  };
  readonly note: {
    readonly commentLimit: number;
  };
  readonly pageCache: {
    readonly idleTtlMs: number;
    readonly maxPages: number;
    readonly taskTimeoutSeconds: number;
  };
}

let config: AppConfig | undefined;

export function getConfig(): AppConfig {
  return config ??= loadConfig(process.env);
}
