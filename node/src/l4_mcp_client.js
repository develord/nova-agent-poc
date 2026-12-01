// Couche 4 – Client MCP côté agent : lance le serveur, découvre ses outils,
// les convertit au format de l'API Claude, et exécute les appels en y injectant
// le jeton de l'utilisateur.
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const HIDDEN_PARAMS = ['auth_token']; // le modèle ne doit jamais voir ni remplir ces paramètres
const SERVER_FILE = fileURLToPath(new URL('./l4_mcp_server.js', import.meta.url));

export class MCPTools {
  tools = [];

  async connect() {
    this.client = new Client({ name: 'nova-agent', version: '1.0.0' });
    await this.client.connect(new StdioClientTransport({ command: process.execPath, args: [SERVER_FILE], stderr: 'inherit' }));
    const { tools } = await this.client.listTools();
    this.tools = tools.map((t) => {
      const schema = structuredClone(t.inputSchema);
      delete schema.$schema;
      for (const p of HIDDEN_PARAMS) {
        delete schema.properties?.[p];
        schema.required = (schema.required ?? []).filter((r) => r !== p);
      }
      return { name: t.name, description: t.description ?? '', input_schema: schema };
    });
    return this;
  }

  async close() { await this.client?.close(); }

  async call(name, args, authToken) {
    const clean = Object.fromEntries(Object.entries(args).filter(([k]) => !HIDDEN_PARAMS.includes(k))); // pas de jeton forgé
    const res = await this.client.callTool({ name, arguments: { ...clean, auth_token: authToken } });
    const text = (res.content ?? []).map((c) => c.text ?? '').join('');
    let data;
    try { data = JSON.parse(text); } catch { data = { raw: text }; }
    if (res.isError && !data.error) data = { error: text };
    return data;
  }
}

/** Ouvre une connexion MCP, exécute fn, ferme proprement. */
export async function withMCP(fn) {
  const mcp = await new MCPTools().connect();
  try { return await fn(mcp); } finally { await mcp.close(); }
}
