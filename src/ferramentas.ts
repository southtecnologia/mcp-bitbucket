import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ClienteBitbucket, seg } from "./cliente.js";
import {
  type BranchApi,
  type CommitApi,
  type Pagina,
  type PassoApi,
  type PipelineApi,
  type PullRequestApi,
  emAndamento,
  escolherPasso,
  mapearBranch,
  mapearCommit,
  mapearPassos,
  mapearPipeline,
  mapearPullRequest,
  statusDe,
  textoPipelines,
  textoStatus,
  ultimasLinhas,
} from "./mapeamento.js";

export interface Opcoes {
  workspacePadrao?: string;
  /** Intervalo entre consultas de aguardar_pipeline (ms). */
  intervaloEsperaMs?: number;
  dormir?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

const ANOTACOES = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

const dormirPadrao = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("cancelado"));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new Error("cancelado"));
    }, { once: true });
  });

const texto = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
const erro = (e: unknown) => ({ isError: true, content: [{ type: "text" as const, text: (e as Error).message ?? String(e) }] });

/** Envolve o handler para devolver erros como resultado da ferramenta (isError), não como exceção de protocolo. */
function seguro<A>(fn: (args: A, extra: Extra) => Promise<string>) {
  return async (args: A, extra: Extra) => {
    try {
      return texto(await fn(args, extra));
    } catch (e) {
      return erro(e);
    }
  };
}

interface Extra {
  signal?: AbortSignal;
  _meta?: { progressToken?: string | number };
  sendNotification?: (n: { method: "notifications/progress"; params: { progressToken: string | number; progress: number; total?: number; message?: string } }) => Promise<void>;
}

export function registrarFerramentas(server: McpServer, cliente: ClienteBitbucket, opcoes: Opcoes = {}) {
  const intervalo = opcoes.intervaloEsperaMs ?? 20_000;
  const dormir = opcoes.dormir ?? dormirPadrao;

  const wsCampo = z.string().min(1).optional().describe("Workspace do Bitbucket (ex.: southti). Padrão: BITBUCKET_WORKSPACE.");
  const repoCampo = z.string().min(1).describe('Slug do repositório (ex.: tarastreado-parceiro). Aceita também "workspace/repo".');

  function alvo(workspace: string | undefined, repo: string): { ws: string; repo: string; base: string; nome: string } {
    let ws = workspace;
    let r = repo.trim();
    if (r.includes("/")) [ws, r] = r.split("/", 2) as [string, string];
    ws ||= opcoes.workspacePadrao;
    if (!ws) throw new Error("Informe o workspace (parâmetro workspace) ou defina BITBUCKET_WORKSPACE.");
    return { ws, repo: r, base: `/repositories/${seg(ws)}/${seg(r)}`, nome: `${ws}/${r}` };
  }

  async function buscarPipeline(base: string, numero: number): Promise<PipelineApi> {
    // O endpoint aceita o número da build no lugar do UUID.
    return cliente.json<PipelineApi>(`${base}/pipelines/${seg(numero)}`, "read:pipeline:bitbucket");
  }

  async function buscarPassos(base: string, uuid: string): Promise<PassoApi[]> {
    const pg = await cliente.json<Pagina<PassoApi>>(`${base}/pipelines/${seg(uuid)}/steps/`, "read:pipeline:bitbucket", { pagelen: 100 });
    return pg.values ?? [];
  }

  const urlPipeline = (ws: string, repo: string, n: number) => `https://bitbucket.org/${ws}/${repo}/pipelines/results/${n}`;

  // ---------------------------------------------------------------------------
  server.registerTool(
    "listar_pipelines",
    {
      title: "Listar pipelines",
      description:
        "Lista as pipelines do repositório, mais recentes primeiro: número, status (pending / in progress / successful / failed / halted / stopped / paused), branch, commit curto, quem disparou, início e duração.",
      inputSchema: {
        workspace: wsCampo,
        repo: repoCampo,
        branch: z.string().min(1).optional().describe("Filtra pela branch/tag (ex.: main, master, dev)."),
        limite: z.number().int().min(1).max(100).optional().describe("Quantidade (1–100, padrão 10)."),
      },
      annotations: { title: "Listar pipelines", ...ANOTACOES },
    },
    seguro(async ({ workspace, repo, branch, limite }) => {
      const a = alvo(workspace, repo);
      const pg = await cliente.json<Pagina<PipelineApi>>(`${a.base}/pipelines/`, "read:pipeline:bitbucket", {
        sort: "-created_on",
        pagelen: limite ?? 10,
        "target.ref_name": branch,
      });
      return textoPipelines((pg.values ?? []).map((p) => mapearPipeline(p)), a.nome);
    }),
  );

  // ---------------------------------------------------------------------------
  server.registerTool(
    "status_pipeline",
    {
      title: "Status de uma pipeline",
      description: "Estado e resultado de uma pipeline (pelo número) e a lista de passos com estado e duração.",
      inputSchema: {
        workspace: wsCampo,
        repo: repoCampo,
        numero: z.number().int().min(1).describe("Número da pipeline (build number, ex.: 123)."),
      },
      annotations: { title: "Status de uma pipeline", ...ANOTACOES },
    },
    seguro(async ({ workspace, repo, numero }) => {
      const a = alvo(workspace, repo);
      const p = await buscarPipeline(a.base, numero);
      const passos = await buscarPassos(a.base, p.uuid);
      return textoStatus(mapearPipeline(p), mapearPassos(passos), a.nome, urlPipeline(a.ws, a.repo, p.build_number));
    }),
  );

  // ---------------------------------------------------------------------------
  server.registerTool(
    "log_do_passo",
    {
      title: "Log de um passo",
      description:
        "Últimas N linhas do log de um passo da pipeline (para ver o erro de um deploy). O passo pode ser o índice (1, 2…), o nome ou o UUID.",
      inputSchema: {
        workspace: wsCampo,
        repo: repoCampo,
        numero: z.number().int().min(1).describe("Número da pipeline."),
        passo: z.union([z.string().min(1), z.number().int().min(1)]).describe("Índice (1-based), nome ou UUID do passo."),
        linhas: z.number().int().min(1).max(5000).optional().describe("Quantas linhas do fim (padrão 200, máx. 5000)."),
      },
      annotations: { title: "Log de um passo", ...ANOTACOES },
    },
    seguro(async ({ workspace, repo, numero, passo, linhas }) => {
      const a = alvo(workspace, repo);
      const p = await buscarPipeline(a.base, numero);
      const passos = await buscarPassos(a.base, p.uuid);
      const s = escolherPasso(passos, passo);
      const n = linhas ?? 200;
      let log: string;
      try {
        log = await cliente.texto(`${a.base}/pipelines/${seg(p.uuid)}/steps/${seg(s.uuid)}/log`, "read:pipeline:bitbucket");
      } catch (e) {
        if ((e as { status?: number }).status === 404) {
          return `Passo "${s.name}" (${statusDe(s.state)}) ainda não tem log disponível.`;
        }
        throw e;
      }
      const { linhas: trecho, total } = ultimasLinhas(log, n);
      const cab = `Log do passo "${s.name}" (${statusDe(s.state)}) da pipeline #${p.build_number} de ${a.nome} — últimas ${Math.min(n, total)} de ${total} linhas:`;
      return `${cab}\n${trecho || "(log vazio)"}`;
    }),
  );

  // ---------------------------------------------------------------------------
  server.registerTool(
    "aguardar_pipeline",
    {
      title: "Aguardar pipeline",
      description:
        "Consulta a pipeline a cada ~20 s até ela sair de pending/in progress (ou até o timeout) e devolve o estado final com os passos. Paused/halted encerram a espera (precisam de ação humana).",
      inputSchema: {
        workspace: wsCampo,
        repo: repoCampo,
        numero: z.number().int().min(1).describe("Número da pipeline."),
        timeout_s: z.number().int().min(10).max(3600).optional().describe("Tempo máximo de espera em segundos (padrão 900, máx. 3600)."),
      },
      annotations: { title: "Aguardar pipeline", ...ANOTACOES },
    },
    seguro(async ({ workspace, repo, numero, timeout_s }, extra) => {
      const a = alvo(workspace, repo);
      const limiteMs = (timeout_s ?? 900) * 1000;
      const inicio = Date.now();
      const token = extra?._meta?.progressToken;
      let p = await buscarPipeline(a.base, numero);
      let consultas = 1;
      while (emAndamento(statusDe(p.state)) && Date.now() - inicio + intervalo <= limiteMs) {
        if (token !== undefined && extra.sendNotification) {
          await extra
            .sendNotification({
              method: "notifications/progress",
              params: { progressToken: token, progress: consultas, message: `#${numero}: ${statusDe(p.state)}` },
            })
            .catch(() => {});
        }
        await dormir(intervalo, extra?.signal);
        p = await buscarPipeline(a.base, numero);
        consultas++;
      }
      const passos = await buscarPassos(a.base, p.uuid);
      const st = statusDe(p.state);
      const decorrido = Math.round((Date.now() - inicio) / 1000);
      const aviso = emAndamento(st)
        ? `Timeout de ${timeout_s ?? 900}s atingido; a pipeline continua ${st}.`
        : `Pipeline terminou a espera com status ${st}`;
      return `${aviso} (${consultas} consultas, ${decorrido}s)\n${textoStatus(mapearPipeline(p), mapearPassos(passos), a.nome, urlPipeline(a.ws, a.repo, p.build_number))}`;
    }),
  );

  // ---------------------------------------------------------------------------
  server.registerTool(
    "listar_branches",
    {
      title: "Listar branches",
      description: "Lista branches do repositório (as com commit mais recente primeiro), com último commit, autor e data.",
      inputSchema: {
        workspace: wsCampo,
        repo: repoCampo,
        filtro: z.string().min(1).optional().describe("Parte do nome da branch (ex.: feature/)."),
        limite: z.number().int().min(1).max(100).optional().describe("Quantidade (1–100, padrão 30)."),
      },
      annotations: { title: "Listar branches", ...ANOTACOES },
    },
    seguro(async ({ workspace, repo, filtro, limite }) => {
      const a = alvo(workspace, repo);
      const pg = await cliente.json<Pagina<BranchApi>>(`${a.base}/refs/branches`, "read:repository:bitbucket", {
        sort: "-target.date",
        pagelen: limite ?? 30,
        q: filtro ? `name ~ "${filtro.replace(/["\\]/g, "")}"` : undefined,
      });
      const lista = (pg.values ?? []).map((b) => mapearBranch(b));
      if (!lista.length) return `Nenhuma branch encontrada em ${a.nome}${filtro ? ` com "${filtro}"` : ""}.`;
      return `Branches de ${a.nome}:\n` + lista.map((b) => `${b.nome} | ${b.commit} | ${b.data} | ${b.autor} | ${b.mensagem}`).join("\n");
    }),
  );

  // ---------------------------------------------------------------------------
  server.registerTool(
    "commits",
    {
      title: "Commits de uma branch",
      description: "Últimos commits de uma branch: hash curto, data, autor e primeira linha da mensagem.",
      inputSchema: {
        workspace: wsCampo,
        repo: repoCampo,
        branch: z.string().min(1).describe("Branch, tag ou hash."),
        limite: z.number().int().min(1).max(100).optional().describe("Quantidade (1–100, padrão 15)."),
      },
      annotations: { title: "Commits de uma branch", ...ANOTACOES },
    },
    seguro(async ({ workspace, repo, branch, limite }) => {
      const a = alvo(workspace, repo);
      const n = limite ?? 15;
      const pg = await cliente.json<Pagina<CommitApi>>(`${a.base}/commits/${seg(branch)}`, "read:repository:bitbucket", { pagelen: n });
      const lista = (pg.values ?? []).slice(0, n).map((c) => mapearCommit(c));
      if (!lista.length) return `Nenhum commit em ${a.nome}@${branch}.`;
      return `Commits de ${a.nome}@${branch}:\n` + lista.map((c) => `${c.commit} | ${c.data} | ${c.autor} | ${c.mensagem}`).join("\n");
    }),
  );

  // ---------------------------------------------------------------------------
  server.registerTool(
    "pull_requests",
    {
      title: "Pull requests",
      description: "Lista pull requests do repositório (atualizados mais recentemente primeiro).",
      inputSchema: {
        workspace: wsCampo,
        repo: repoCampo,
        estado: z.enum(["OPEN", "MERGED", "DECLINED", "SUPERSEDED", "TODOS"]).optional().describe("Estado (padrão OPEN)."),
        limite: z.number().int().min(1).max(50).optional().describe("Quantidade (1–50, padrão 20)."),
      },
      annotations: { title: "Pull requests", ...ANOTACOES },
    },
    seguro(async ({ workspace, repo, estado, limite }) => {
      const a = alvo(workspace, repo);
      const est = estado ?? "OPEN";
      const pg = await cliente.json<Pagina<PullRequestApi>>(`${a.base}/pullrequests`, "read:pullrequest:bitbucket", {
        state: est === "TODOS" ? ["OPEN", "MERGED", "DECLINED", "SUPERSEDED"] : est,
        sort: "-updated_on",
        pagelen: limite ?? 20,
      });
      const lista = (pg.values ?? []).map((p) => mapearPullRequest(p));
      if (!lista.length) return `Nenhum pull request ${est === "TODOS" ? "" : est.toLowerCase() + " "}em ${a.nome}.`;
      return (
        `Pull requests de ${a.nome} (${est.toLowerCase()}):\n` +
        lista
          .map((p) => `#${p.id} | ${p.estado} | ${p.titulo} | ${p.origem} → ${p.destino} | ${p.autor} | atualizado ${p.atualizado} | ${p.comentarios} coment. | ${p.link}`)
          .join("\n")
      );
    }),
  );
}

export const NOMES_FERRAMENTAS = [
  "listar_pipelines",
  "status_pipeline",
  "log_do_passo",
  "aguardar_pipeline",
  "listar_branches",
  "commits",
  "pull_requests",
] as const;
