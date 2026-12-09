#!/usr/bin/env node
/**
 * MCP server for consumer agents (Claude Desktop, Claude Code, ...).
 *
 * It holds only an agent token scoped to one spending mandate. It never sees
 * card numbers or bank credentials, and cannot pay by itself: every purchase
 * is approved by the user paying a single-use Omise link.
 *
 *   AGENT_LINKS_API_URL=http://localhost:3100 AGENT_LINKS_AGENT_TOKEN=alk_... npm run mcp:agent-links
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { config as loadEnv } from 'dotenv';
import { AgentLinksApiClient } from './api-client.js';
import { createAgentWalletMcpServer } from './tools.js';

loadEnv();

const baseUrl = process.env.AGENT_LINKS_API_URL ?? 'http://localhost:3100';
const agentToken = process.env.AGENT_LINKS_AGENT_TOKEN;
if (!agentToken) {
  console.error('AGENT_LINKS_AGENT_TOKEN is required (create a mandate to get one).');
  process.exit(1);
}

const server = createAgentWalletMcpServer(new AgentLinksApiClient({ baseUrl, agentToken }));
await server.connect(new StdioServerTransport());
console.error(`Omise Agent Links+ MCP server running on stdio (API: ${baseUrl})`);
