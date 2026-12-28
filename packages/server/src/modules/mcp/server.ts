import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerMcpResources } from './resources.js';
import { registerMcpTools } from './tools.js';
import type { McpAuthContext, McpServices } from './types.js';

export function createMcpServer(authContext: McpAuthContext, services?: McpServices): McpServer {
  const server = new McpServer({
    name: 'my-context',
    version: '0.1.0',
  });

  server.registerTool(
    'whoami',
    {
      description: 'Return the authenticated agent identity and scopes bound by the server.',
    },
    async () => ({
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            agentId: authContext.agentId,
            scopes: authContext.scopes,
            status: 'ok',
          }),
        },
      ],
    }),
  );

  if (services) {
    registerMcpResources(server, authContext, services);
    registerMcpTools(server, authContext, services);
  }

  return server;
}
