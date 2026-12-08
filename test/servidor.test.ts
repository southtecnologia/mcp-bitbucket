import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { NOMES_FERRAMENTAS } from "../src/ferramentas.js";
import { RAIZ } from "./util.js";

test("servidor sobe via stdio, faz o handshake e lista as ferramentas (sem rede, sem token)", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(RAIZ, "dist", "src", "index.js")],
    // Ambiente mínimo: sem BITBUCKET_EMAIL, para garantir que nada vai à rede.
    env: { PATH: process.env.PATH ?? "", BITBUCKET_WORKSPACE: "southti" },
    stderr: "pipe",
  });
  const client = new Client({ name: "teste-stdio", version: "0" });
  await client.connect(transport);
  try {
    assert.equal(client.getServerVersion()?.name, "mcp-bitbucket");
    assert.match(client.getInstructions() ?? "", /SOMENTE LEITURA/);

    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), [...NOMES_FERRAMENTAS].sort());

    const r = (await client.callTool({ name: "listar_pipelines", arguments: { repo: "x" } })) as { isError?: boolean; content: { text: string }[] };
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /BITBUCKET_EMAIL não definido/);
  } finally {
    await client.close();
  }
});
