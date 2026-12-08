/**
 * Funções puras que transformam respostas da API do Bitbucket em dados enxutos.
 * Sem rede: testadas com fixtures em test/fixtures.
 */

// ---- Tipos (parciais) da API -------------------------------------------------

export interface Pagina<T> {
  values: T[];
  next?: string;
  page?: number;
  pagelen?: number;
  size?: number;
}

interface Estado {
  name?: string; // PENDING | IN_PROGRESS | COMPLETED | PAUSED | HALTED ...
  type?: string;
  result?: { name?: string }; // SUCCESSFUL | FAILED | ERROR | STOPPED | EXPIRED
  stage?: { name?: string }; // RUNNING | PAUSED | HALTED | PENDING ...
}

export interface PipelineApi {
  uuid: string;
  build_number: number;
  state?: Estado;
  creator?: { display_name?: string; nickname?: string };
  trigger?: { name?: string };
  target?: {
    ref_type?: string;
    ref_name?: string;
    commit?: { hash?: string };
    selector?: { type?: string; pattern?: string };
    source?: string;
    destination?: string;
  };
  created_on?: string;
  completed_on?: string;
  duration_in_seconds?: number;
  build_seconds_used?: number;
}

export interface PassoApi {
  uuid: string;
  name?: string;
  state?: Estado;
  started_on?: string;
  completed_on?: string;
  duration_in_seconds?: number;
  image?: { name?: string };
}

export interface BranchApi {
  name: string;
  target?: { hash?: string; date?: string; message?: string; author?: AutorApi };
}

interface AutorApi {
  raw?: string;
  user?: { display_name?: string };
}

export interface CommitApi {
  hash: string;
  date?: string;
  message?: string;
  author?: AutorApi;
}

export interface PullRequestApi {
  id: number;
  title?: string;
  state?: string;
  author?: { display_name?: string };
  source?: { branch?: { name?: string } };
  destination?: { branch?: { name?: string } };
  created_on?: string;
  updated_on?: string;
  comment_count?: number;
  links?: { html?: { href?: string } };
}

// ---- Formatação --------------------------------------------------------------

export const FUSO_PADRAO = process.env.BITBUCKET_TZ || "America/Sao_Paulo";

export function formatarData(iso: string | undefined, fuso = FUSO_PADRAO): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  // "08/12/2026 14:03:05"
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: fuso,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  })
    .format(d)
    .replace(",", "");
}

export function formatarDuracao(segundos: number | undefined): string {
  if (segundos === undefined || segundos === null || Number.isNaN(segundos)) return "-";
  const s = Math.max(0, Math.round(segundos));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h) return `${h}h${String(m).padStart(2, "0")}m`;
  if (m) return `${m}m${String(r).padStart(2, "0")}s`;
  return `${r}s`;
}

const curto = (hash?: string) => (hash ? hash.slice(0, 7) : "-");
const primeiraLinha = (msg?: string) => (msg ?? "").split("\n")[0].trim();
const nomeAutor = (a?: AutorApi) => a?.user?.display_name ?? a?.raw?.replace(/\s*<[^>]*>$/, "") ?? "-";

// ---- Status ------------------------------------------------------------------

export type Status =
  | "pending"
  | "in progress"
  | "paused"
  | "halted"
  | "successful"
  | "failed"
  | "stopped"
  | "expired"
  | "not run"
  | "desconhecido";

/** Normaliza o objeto `state` de pipeline ou passo num status único e legível. */
export function statusDe(estado: Estado | undefined): Status {
  const nome = (estado?.name ?? "").toUpperCase();
  const resultado = (estado?.result?.name ?? "").toUpperCase();
  const etapa = (estado?.stage?.name ?? "").toUpperCase();

  if (nome === "COMPLETED") {
    switch (resultado) {
      case "SUCCESSFUL":
        return "successful";
      case "FAILED":
      case "ERROR":
        return "failed";
      case "STOPPED":
        return "stopped";
      case "EXPIRED":
        return "expired";
      case "NOT_RUN":
        return "not run";
      default:
        return "desconhecido";
    }
  }
  if (nome === "PAUSED" || etapa === "PAUSED") return "paused";
  if (nome === "HALTED" || etapa === "HALTED") return "halted";
  if (nome === "IN_PROGRESS" || nome === "RUNNING") return etapa === "PENDING" ? "pending" : "in progress";
  if (nome === "PENDING" || nome === "PARSING" || nome === "READY") return "pending";
  if (nome === "NOT_RUN") return "not run";
  return "desconhecido";
}

/** Ainda em andamento? (pending / in progress). `paused`/`halted` aguardam ação humana, então contam como parados. */
export const emAndamento = (s: Status) => s === "pending" || s === "in progress";

// ---- Mapeamentos -------------------------------------------------------------

export interface PipelineResumo {
  numero: number;
  status: Status;
  branch: string;
  commit: string;
  disparadoPor: string;
  gatilho: string;
  inicio: string;
  duracao: string;
  uuid: string;
}

function refDe(p: PipelineApi): string {
  const t = p.target;
  if (!t) return "-";
  if (t.ref_name) return t.ref_name;
  if (t.source && t.destination) return `${t.source} → ${t.destination}`;
  if (t.selector?.pattern) return t.selector.pattern;
  return "-";
}

function duracaoPipeline(p: PipelineApi, agora: Date): number | undefined {
  if (p.duration_in_seconds !== undefined) return p.duration_in_seconds;
  if (p.created_on) {
    const fim = p.completed_on ? new Date(p.completed_on) : agora;
    return (fim.getTime() - new Date(p.created_on).getTime()) / 1000;
  }
  return undefined;
}

export function mapearPipeline(p: PipelineApi, fuso = FUSO_PADRAO, agora = new Date()): PipelineResumo {
  return {
    numero: p.build_number,
    status: statusDe(p.state),
    branch: refDe(p),
    commit: curto(p.target?.commit?.hash),
    disparadoPor: p.creator?.display_name ?? p.creator?.nickname ?? (p.trigger?.name === "SCHEDULE" ? "agendamento" : "-"),
    gatilho: (p.trigger?.name ?? "-").toLowerCase(),
    inicio: formatarData(p.created_on, fuso),
    duracao: formatarDuracao(duracaoPipeline(p, agora)),
    uuid: p.uuid,
  };
}

export interface PassoResumo {
  indice: number;
  nome: string;
  status: Status;
  inicio: string;
  duracao: string;
  uuid: string;
}

export function mapearPassos(passos: PassoApi[], fuso = FUSO_PADRAO, agora = new Date()): PassoResumo[] {
  return passos.map((s, i) => {
    let dur = s.duration_in_seconds;
    if (dur === undefined && s.started_on) {
      const fim = s.completed_on ? new Date(s.completed_on) : agora;
      dur = (fim.getTime() - new Date(s.started_on).getTime()) / 1000;
    }
    return {
      indice: i + 1,
      nome: s.name ?? `passo ${i + 1}`,
      status: statusDe(s.state),
      inicio: formatarData(s.started_on, fuso),
      duracao: formatarDuracao(dur),
      uuid: s.uuid,
    };
  });
}

/**
 * Escolhe um passo por índice (1-based), UUID ou nome (exato, depois parcial, sem diferenciar maiúsculas).
 */
export function escolherPasso(passos: PassoApi[], ref: string | number): PassoApi {
  const r = String(ref).trim();
  if (/^\d+$/.test(r)) {
    const i = Number(r);
    if (i >= 1 && i <= passos.length) return passos[i - 1];
  }
  const semChaves = r.replace(/[{}]/g, "").toLowerCase();
  const porUuid = passos.find((s) => s.uuid.replace(/[{}]/g, "").toLowerCase() === semChaves);
  if (porUuid) return porUuid;
  const baixo = r.toLowerCase();
  const exato = passos.filter((s) => (s.name ?? "").toLowerCase() === baixo);
  if (exato.length === 1) return exato[0];
  const parcial = passos.filter((s) => (s.name ?? "").toLowerCase().includes(baixo));
  if (parcial.length === 1) return parcial[0];
  const nomes = passos.map((s, i) => `${i + 1}. ${s.name ?? "(sem nome)"}`).join("; ");
  if (parcial.length > 1) throw new Error(`Passo "${r}" é ambíguo. Passos: ${nomes}`);
  throw new Error(`Passo "${r}" não encontrado. Passos: ${nomes || "(nenhum)"}`);
}

/** Últimas N linhas de um log, sem sequências ANSI e sem a quebra final. */
export function ultimasLinhas(log: string, n: number): { linhas: string; total: number } {
  const limpo = log.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  const todas = limpo === "" ? [] : limpo.split("\n");
  return { linhas: todas.slice(-n).join("\n"), total: todas.length };
}

export interface BranchResumo {
  nome: string;
  commit: string;
  data: string;
  autor: string;
  mensagem: string;
}

export function mapearBranch(b: BranchApi, fuso = FUSO_PADRAO): BranchResumo {
  return {
    nome: b.name,
    commit: curto(b.target?.hash),
    data: formatarData(b.target?.date, fuso),
    autor: nomeAutor(b.target?.author),
    mensagem: primeiraLinha(b.target?.message),
  };
}

export interface CommitResumo {
  commit: string;
  data: string;
  autor: string;
  mensagem: string;
}

export function mapearCommit(c: CommitApi, fuso = FUSO_PADRAO): CommitResumo {
  return { commit: curto(c.hash), data: formatarData(c.date, fuso), autor: nomeAutor(c.author), mensagem: primeiraLinha(c.message) };
}

export interface PullRequestResumo {
  id: number;
  titulo: string;
  estado: string;
  autor: string;
  origem: string;
  destino: string;
  criado: string;
  atualizado: string;
  comentarios: number;
  link: string;
}

export function mapearPullRequest(pr: PullRequestApi, fuso = FUSO_PADRAO): PullRequestResumo {
  return {
    id: pr.id,
    titulo: pr.title ?? "",
    estado: (pr.state ?? "-").toLowerCase(),
    autor: pr.author?.display_name ?? "-",
    origem: pr.source?.branch?.name ?? "-",
    destino: pr.destination?.branch?.name ?? "-",
    criado: formatarData(pr.created_on, fuso),
    atualizado: formatarData(pr.updated_on, fuso),
    comentarios: pr.comment_count ?? 0,
    link: pr.links?.html?.href ?? "",
  };
}

// ---- Texto para o modelo -----------------------------------------------------

export function textoPipelines(lista: PipelineResumo[], repo: string): string {
  if (!lista.length) return `Nenhuma pipeline encontrada em ${repo}.`;
  const linhas = lista.map(
    (p) =>
      `#${p.numero} | ${p.status} | ${p.branch} | ${p.commit} | ${p.disparadoPor} (${p.gatilho}) | início ${p.inicio} | ${p.duracao}`,
  );
  return `Pipelines de ${repo} (mais recentes primeiro):\n# | status | branch | commit | disparado por | início | duração\n${linhas.join("\n")}`;
}

export function textoStatus(p: PipelineResumo, passos: PassoResumo[], repo: string, url?: string): string {
  const cab = [
    `Pipeline #${p.numero} de ${repo}: ${p.status}`,
    `branch ${p.branch} | commit ${p.commit} | disparado por ${p.disparadoPor} (${p.gatilho})`,
    `início ${p.inicio} | duração ${p.duracao}`,
  ];
  if (url) cab.push(url);
  const corpo = passos.length
    ? passos.map((s) => `  ${s.indice}. ${s.nome} — ${s.status} — ${s.duracao} (início ${s.inicio})`).join("\n")
    : "  (sem passos)";
  return `${cab.join("\n")}\nPassos:\n${corpo}`;
}
