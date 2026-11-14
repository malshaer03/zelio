import type { CodexClient } from "./codex-client.js";

interface CodexConfig {
  config?: {
    mcp_servers?: Record<string, unknown>;
    plugins?: Record<string, unknown>;
  };
}

/** Resolve layered config, then disable unrelated tool sources for one thread. */
export async function codexPlannerConfig(
  client: CodexClient,
  cwd: string,
  options: { noTools?: boolean; webSearch?: boolean } = {},
) {
  const noTools = options.noTools ?? false;
  const loaded = (await client.request("config/read", {
    cwd,
    includeLayers: false,
  })) as CodexConfig;
  const mcpServers = Object.fromEntries(
    Object.keys(loaded.config?.mcp_servers ?? {}).map((name) => [name, { enabled: false }]),
  );
  const plugins = Object.fromEntries(
    Object.keys(loaded.config?.plugins ?? {})
      .filter((name) => name !== "_default")
      .map((name) => [name, { enabled: false }]),
  );

  return {
    web_search: noTools || options.webSearch === false ? "disabled" : "live",
    project_doc_max_bytes: 0,
    skills: { include_instructions: false, bundled: { enabled: false } },
    features: {
      apps: false,
      hooks: false,
      multi_agent: false,
      ...(noTools ? { shell_tool: false, view_image: false } : {}),
    },
    mcp_servers: mcpServers,
    plugins: { _default: { enabled: false }, ...plugins },
  };
}
