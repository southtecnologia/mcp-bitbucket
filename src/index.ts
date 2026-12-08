#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ClienteBitbucket } from "./cliente.js";
import { obterCredencial } from "./credencial.js";
import { registrarFerramentas } from "./ferramentas.js";

const server = new McpServer(
  { name: "mcp-bitbucket", version: "0.1.0" },
  {
    instructions:
      "Acesso SOMENTE LEITURA ao Bitbucket Cloud: pipelines (status, passos, logs), branches, commits e pull requests. Não dispara, para nem aprova nada. Em southti: push em main/master = produção, dev = homologação.",
  },
);

// A credencial só é lida na primeira chamada: o servidor sobe e lista ferramentas mesmo sem token.
const cliente = new ClienteBitbucket(() => obterCredencial());
registrarFerramentas(server, cliente, { workspacePadrao: process.env.BITBUCKET_WORKSPACE?.trim() || undefined });

await server.connect(new StdioServerTransport());
