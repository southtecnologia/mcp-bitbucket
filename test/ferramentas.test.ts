import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ClienteBitbucket } from "../src/cliente.js";
import { obterCredencial } from "../src/credencial.js";
import { NOMES_FERRAMENTAS, registrarFerramentas } from "../src/ferramentas.js";
import { fixture } from "./util.js";

const TOKEN = "TOKEN-SECRETO-DE-TESTE";
const EMAIL = "dev@example.com";

interface Chamada {
  url: URL;
  method: string;
  headers: Record<string, string>;
}

type Rota = (url: URL) => Response | undefined;

function fetchFalso(rotas: Rota[]) {
  const chamadas: Chamada[] = [];
  const fn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    chamadas.push({ url, method: init?.method ?? "GET", headers: { ...(init?.headers as Record<string, string>) } });
    for (const r of rotas) {
      const resp = r(url);
      if (resp) return resp;
    }
    return new Response(JSON.stringify({ error: { message: "Not found" } }), { status: 404 });
  }) as typeof fetch;
  return { fn, chamadas };
}

const json = (corpo: unknown, status = 200) => new Response(typeof corpo === "string" ? corpo : JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });

const rotasPadrao: Rota[] = [
  (u) => (u.pathname.endsWith("/pipelines/") ? json(fixture("pipelines.json")) : undefined),
  (u) => (/\/pipelines\/104$/.test(u.pathname) ? json(fixture("pipeline_104.json")) : undefined),
  (u) => (/\/steps\/$/.test(u.pathname) ? json(fixture("passos_104.json")) : undefined),
  (u) => (/\/steps\/[^/]+\/log$/.test(u.pathname) ? new Response(fixture("log_passo.txt"), { status: 200 }) : undefined),
  (u) => (u.pathname.endsWith("/refs/branches") ? json(fixture("branches.json")) : undefined),
  (u) => (u.pathname.includes("/commits/") ? json(fixture("commits.json")) : undefined),
  (u) => (u.pathname.endsWith("/pullrequests") ? json(fixture("pullrequests.json")) : undefined),
];

async function montar(rotas: Rota[] = rotasPadrao, env: NodeJS.ProcessEnv = { BITBUCKET_EMAIL: EMAIL }, dormir?: (ms: number) => Promise<void>) {
  const { fn, chamadas } = fetchFalso(rotas);
  const cliente = new ClienteBitbucket(() => obterCredencial(env, async () => TOKEN), fn);
  const server = new McpServer({ name: "teste", version: "0" });
  registrarFerramentas(server, cliente, { workspacePadrao: "southti", intervaloEsperaMs: 5, dormir: dormir ?? (async () => {}) });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "teste-cliente", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const chamar = async (name: string, args: Record<string, unknown>) => {
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { type: string; text: string }[] };
    return { erro: !!r.isError, texto: r.content.map((c) => c.text).join("\n") };
  };
  return { client, chamar, chamadas };
}

test("lista exatamente as 7 ferramentas, todas marcadas como somente leitura", async () => {
  const { client } = await montar();
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [...NOMES_FERRAMENTAS].sort());
  for (const t of tools) {
    assert.equal(t.annotations?.readOnlyHint, true, t.name);
    assert.equal(t.annotations?.destructiveHint, false, t.name);
  }
});

test("listar_pipelines usa workspace padrão, filtros e Basic auth e-mail:token", async () => {
  const { chamar, chamadas } = await montar();
  const r = await chamar("listar_pipelines", { repo: "tarastreado-parceiro", branch: "main", limite: 5 });
  assert.equal(r.erro, false, r.texto);
  assert.match(r.texto, /Pipelines de southti\/tarastreado-parceiro/);
  assert.match(r.texto, /#105 \| in progress \| main \| 9f8e7d6/);

  const c = chamadas[0];
  assert.equal(c.url.pathname, "/2.0/repositories/southti/tarastreado-parceiro/pipelines/");
  assert.equal(c.url.searchParams.get("sort"), "-created_on");
  assert.equal(c.url.searchParams.get("pagelen"), "5");
  assert.equal(c.url.searchParams.get("target.ref_name"), "main");
  assert.equal(c.headers.Authorization, "Basic " + Buffer.from(`${EMAIL}:${TOKEN}`).toString("base64"));
});

test("aceita repo no formato workspace/repo", async () => {
  const { chamar, chamadas } = await montar();
  await chamar("listar_pipelines", { repo: "outro/repo-x" });
  assert.equal(chamadas[0].url.pathname, "/2.0/repositories/outro/repo-x/pipelines/");
});

test("status_pipeline traz estado, passos e link", async () => {
  const { chamar, chamadas } = await montar();
  const r = await chamar("status_pipeline", { repo: "exemplo", numero: 104 });
  assert.equal(r.erro, false, r.texto);
  assert.match(r.texto, /Pipeline #104 de southti\/exemplo: failed/);
  assert.match(r.texto, /2\. Deploy homologação — failed — 1m45s/);
  assert.match(r.texto, /https:\/\/bitbucket.org\/southti\/exemplo\/pipelines\/results\/104/);
  // UUID com chaves vai codificado no caminho
  assert.equal(chamadas[1].url.pathname, "/2.0/repositories/southti/exemplo/pipelines/%7Ba1b2c3d4-0000-0000-0000-000000000104%7D/steps/");
});

test("log_do_passo devolve as últimas linhas do passo escolhido por nome", async () => {
  const { chamar, chamadas } = await montar();
  const r = await chamar("log_do_passo", { repo: "exemplo", numero: 104, passo: "deploy", linhas: 2 });
  assert.equal(r.erro, false, r.texto);
  assert.match(r.texto, /Log do passo "Deploy homologação" \(failed\).*últimas 2 de 5 linhas/);
  assert.ok(r.texto.endsWith("linha 4\nERRO: deploy falhou: conexão recusada"));
  assert.match(chamadas.at(-1)!.url.pathname, /steps\/%7B5e1a0000-0000-0000-0000-000000000002%7D\/log$/);
});

test("log_do_passo sem log ainda (404) responde sem erro", async () => {
  const { chamar } = await montar(rotasPadrao.filter((_, i) => i !== 3));
  const r = await chamar("log_do_passo", { repo: "exemplo", numero: 104, passo: 3 });
  assert.equal(r.erro, false);
  assert.match(r.texto, /"Notificar" \(not run\) ainda não tem log/);
});

test("aguardar_pipeline consulta até sair de in progress", async () => {
  const estados = [
    { name: "PENDING" },
    { name: "IN_PROGRESS", stage: { name: "RUNNING" } },
    { name: "COMPLETED", result: { name: "SUCCESSFUL" } },
  ];
  let i = 0;
  const base = JSON.parse(fixture("pipeline_104.json"));
  const rotas: Rota[] = [
    (u) => (/\/pipelines\/104$/.test(u.pathname) ? json({ ...base, state: estados[Math.min(i++, estados.length - 1)] }) : undefined),
    ...rotasPadrao,
  ];
  let dormidas = 0;
  const { chamar } = await montar(rotas, undefined, async () => {
    dormidas++;
  });
  const r = await chamar("aguardar_pipeline", { repo: "exemplo", numero: 104, timeout_s: 60 });
  assert.equal(r.erro, false, r.texto);
  assert.match(r.texto, /terminou a espera com status successful \(3 consultas/);
  assert.equal(dormidas, 2);
});

test("aguardar_pipeline respeita o timeout", async () => {
  const base = JSON.parse(fixture("pipeline_104.json"));
  const rotas: Rota[] = [
    (u) => (/\/pipelines\/104$/.test(u.pathname) ? json({ ...base, state: { name: "IN_PROGRESS", stage: { name: "RUNNING" } } }) : undefined),
    ...rotasPadrao,
  ];
  // "dormir" real e curto (5 ms) com timeout mínimo de 10 s seria lento; simula o relógio avançando.
  const agoraReal = Date.now;
  let deslocamento = 0;
  Date.now = () => agoraReal() + deslocamento;
  try {
    const { chamar } = await montar(rotas, undefined, async () => {
      deslocamento += 6_000;
    });
    const r = await chamar("aguardar_pipeline", { repo: "exemplo", numero: 104, timeout_s: 10 });
    assert.equal(r.erro, false, r.texto);
    assert.match(r.texto, /Timeout de 10s atingido; a pipeline continua in progress/);
  } finally {
    Date.now = agoraReal;
  }
});

test("listar_branches, commits e pull_requests montam as consultas certas", async () => {
  const { chamar, chamadas } = await montar();
  const b = await chamar("listar_branches", { repo: "exemplo", filtro: 'feat"ure' });
  assert.match(b.texto, /dev \| 1234567 \| .* \| Ciclana Ops \| Corrige filtro de status/);
  assert.equal(chamadas[0].url.searchParams.get("q"), 'name ~ "feature"');

  const c = await chamar("commits", { repo: "exemplo", branch: "release/1.2", limite: 1 });
  assert.match(c.texto, /Commits de southti\/exemplo@release\/1.2:\n9f8e7d6/);
  assert.equal(c.texto.split("\n").length, 2); // cabeçalho + 1 commit
  assert.equal(chamadas[1].url.pathname, "/2.0/repositories/southti/exemplo/commits/release%2F1.2");

  const p = await chamar("pull_requests", { repo: "exemplo", estado: "TODOS" });
  assert.match(p.texto, /#42 \| open \| Filtro por status na API \| feature\/filtro-status → dev/);
  assert.deepEqual(chamadas[2].url.searchParams.getAll("state"), ["OPEN", "MERGED", "DECLINED", "SUPERSEDED"]);
});

test("só faz GET: nenhuma ferramenta usa outro método HTTP", async () => {
  const { chamar, chamadas } = await montar();
  await chamar("listar_pipelines", { repo: "exemplo" });
  await chamar("status_pipeline", { repo: "exemplo", numero: 104 });
  await chamar("log_do_passo", { repo: "exemplo", numero: 104, passo: 1 });
  await chamar("listar_branches", { repo: "exemplo" });
  await chamar("commits", { repo: "exemplo", branch: "main" });
  await chamar("pull_requests", { repo: "exemplo" });
  assert.ok(chamadas.length >= 8);
  assert.deepEqual([...new Set(chamadas.map((c) => c.method))], ["GET"]);
});

test("401 e 403 viram mensagens claras e nunca expõem o token", async () => {
  const r401 = await (await montar([() => json({ type: "error", error: { message: "Unauthorized" } }, 401)])).chamar("listar_pipelines", { repo: "x" });
  assert.equal(r401.erro, true);
  assert.match(r401.texto, /401: token inválido ou expirado/);

  const r403 = await (await montar([() => json({ error: { message: "Forbidden" } }, 403)])).chamar("pull_requests", { repo: "x" });
  assert.equal(r403.erro, true);
  assert.match(r403.texto, /403: token sem o escopo read:pullrequest:bitbucket/);

  const r403p = await (await montar([() => json({}, 403)])).chamar("status_pipeline", { repo: "x", numero: 1 });
  assert.match(r403p.texto, /sem o escopo read:pipeline:bitbucket/);

  for (const t of [r401.texto, r403.texto, r403p.texto]) {
    assert.ok(!t.includes(TOKEN));
    assert.ok(!t.includes(Buffer.from(`${EMAIL}:${TOKEN}`).toString("base64")));
  }
});

test("sem e-mail ou sem token: erro explicando o que configurar", async () => {
  const semEmail = await (await montar(rotasPadrao, {})).chamar("listar_pipelines", { repo: "x" });
  assert.equal(semEmail.erro, true);
  assert.match(semEmail.texto, /BITBUCKET_EMAIL não definido/);

  const { fn } = fetchFalso(rotasPadrao);
  const cliente = new ClienteBitbucket(() => obterCredencial({ BITBUCKET_EMAIL: EMAIL }, async () => undefined), fn);
  await assert.rejects(cliente.json("/x", "read:repository:bitbucket"), /security add-generic-password -a "\$USER" -s bitbucket-api-token -w/);

  // fallback para BITBUCKET_TOKEN quando o Keychain não tem
  const cred = await obterCredencial({ BITBUCKET_EMAIL: EMAIL, BITBUCKET_TOKEN: "do-env" }, async () => undefined);
  assert.equal(cred.token, "do-env");
  // Keychain tem prioridade
  const cred2 = await obterCredencial({ BITBUCKET_EMAIL: EMAIL, BITBUCKET_TOKEN: "do-env" }, async () => "do-keychain");
  assert.equal(cred2.token, "do-keychain");
});

test("sem workspace padrão nem parâmetro: erro claro", async () => {
  const { fn } = fetchFalso(rotasPadrao);
  const cliente = new ClienteBitbucket(() => obterCredencial({ BITBUCKET_EMAIL: EMAIL }, async () => TOKEN), fn);
  const server = new McpServer({ name: "t", version: "0" });
  registrarFerramentas(server, cliente, {});
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "c", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const r = (await client.callTool({ name: "listar_pipelines", arguments: { repo: "x" } })) as { isError?: boolean; content: { text: string }[] };
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /BITBUCKET_WORKSPACE/);
});
