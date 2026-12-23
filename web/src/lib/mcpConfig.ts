// Client configuration snippets for the server's MCP endpoint (/mcp), shown
// on the API tokens page (see docs/mcp.md). The token stays a variable:
// a literal token in a config file ends up in backups and screenshots.

/** The MCP endpoint of the server at origin, e.g. https://goload.example/mcp. */
export function mcpUrl(origin: string): string {
  return origin.replace(/\/+$/, '') + '/mcp';
}

/** mcp.json entry for Kiro and Cursor (url + headers). */
export function mcpJsonConfig(origin: string): string {
  const cfg = {
    mcpServers: {
      goload: {
        url: mcpUrl(origin),
        headers: { Authorization: 'Bearer ${GOLOAD_TOKEN}' },
      },
    },
  };
  return JSON.stringify(cfg, null, 2);
}

/** Claude Code command adding the endpoint as an HTTP MCP server. */
export function claudeCodeCommand(origin: string): string {
  return `claude mcp add --transport http goload ${mcpUrl(origin)} --header "Authorization: Bearer $GOLOAD_TOKEN"`;
}

/** Shell line that puts the token into GOLOAD_TOKEN (the secret itself is pasted by the user). */
export const TOKEN_EXPORT_LINE = 'export GOLOAD_TOKEN="glt_..."';
