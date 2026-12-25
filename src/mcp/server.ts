import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import manifest from "../../package.json" with { type: "json" };
import type { McpProvider } from "./provider.js";

export function createMcpServer(providers: readonly McpProvider[]): McpServer {
  const tools = providers.flatMap(provider => provider.getTools());
  const names = new Set<string>();
  for (const tool of tools) {
    if (names.has(tool.name)) throw new Error(`Duplicate MCP tool name: ${tool.name}`);
    names.add(tool.name);
  }
  const server = new McpServer({ name: manifest.name, title: "小红书 MCP", version: manifest.version });
  for (const tool of tools) tool.register(server);
  return server;
}
