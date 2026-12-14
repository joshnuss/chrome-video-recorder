#!/usr/bin/env node
import { createServer as createHttpServer } from 'node:http';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { cancelAll } from './jobs.js';
import { startMediaServer } from './media.js';
import { createServer } from './server.js';

// Never leave Chrome or FFmpeg running after the client goes away.
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => { cancelAll(); setTimeout(() => process.exit(0), 500).unref(); });
}

if (process.argv.includes('--http')) {
  // For browser-based test hosts such as the MCP Apps basic-host. Jobs outlive each stateless request.
  const port = Number(process.env.PORT ?? 3001);
  createHttpServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Expose-Headers', '*');
    if (req.method === 'OPTIONS') return void res.writeHead(204).end();
    if (!req.url?.startsWith('/mcp')) return void res.writeHead(404).end();
    let body: unknown;
    if (req.method === 'POST') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    }
    const server = createServer();
    const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => { void transport.close(); void server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }).listen(port, () => console.error(`chrome-video-recorder MCP server on http://localhost:${port}/mcp`));
} else {
  const media = await startMediaServer().catch(() => undefined);
  const server = createServer(media);
  server.server.onclose = () => { media?.close(); cancelAll(); setTimeout(() => process.exit(0), 500).unref(); };
  await server.connect(new StdioServerTransport());
}
