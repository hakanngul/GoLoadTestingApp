// Tests for the MCP client snippets on the API tokens page (src/lib/mcpConfig.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claudeCodeCommand, mcpJsonConfig, mcpUrl } from '../src/lib/mcpConfig.ts';

test('the endpoint is origin + /mcp, without a double slash', () => {
  assert.equal(mcpUrl('https://goload.example.com'), 'https://goload.example.com/mcp');
  assert.equal(mcpUrl('http://localhost:8080/'), 'http://localhost:8080/mcp');
});

test('the JSON config matches the documented shape and keeps the token a variable', () => {
  assert.deepEqual(JSON.parse(mcpJsonConfig('https://goload.example.com')), {
    mcpServers: {
      goload: {
        url: 'https://goload.example.com/mcp',
        headers: { Authorization: 'Bearer ${GOLOAD_TOKEN}' },
      },
    },
  });
});

test('the Claude Code command uses the HTTP transport and the env token', () => {
  assert.equal(
    claudeCodeCommand('https://x.example'),
    'claude mcp add --transport http goload https://x.example/mcp --header "Authorization: Bearer $GOLOAD_TOKEN"',
  );
});
