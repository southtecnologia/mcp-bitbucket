import { test } from "node:test";
import assert from "node:assert/strict";
import {
  type BranchApi,
  type CommitApi,
  type Pagina,
  type PassoApi,
  type PipelineApi,
  type PullRequestApi,
  emAndamento,
  escolherPasso,
  formatarData,
  formatarDuracao,
  mapearBranch,
  mapearCommit,
  mapearPassos,
  mapearPipeline,
  mapearPullRequest,
  statusDe,
  textoPipelines,
  ultimasLinhas,
} from "../src/mapeamento.js";
import { fixture, fixtureJson } from "./util.js";

const FUSO = "America/Sao_Paulo";
const AGORA = new Date("2026-12-08T17:02:05.000Z");

test("statusDe cobre todos os estados da API", () => {
  assert.equal(statusDe({ name: "PENDING" }), "pending");
  assert.equal(statusDe({ name: "IN_PROGRESS", stage: { name: "RUNNING" } }), "in progress");
  assert.equal(statusDe({ name: "IN_PROGRESS", stage: { name: "PENDING" } }), "pending");
  assert.equal(statusDe({ name: "IN_PROGRESS", stage: { name: "PAUSED" } }), "paused");
  assert.equal(statusDe({ name: "IN_PROGRESS", stage: { name: "HALTED" } }), "halted");
  assert.equal(statusDe({ name: "HALTED" }), "halted");
  assert.equal(statusDe({ name: "COMPLETED", result: { name: "SUCCESSFUL" } }), "successful");
  assert.equal(statusDe({ name: "COMPLETED", result: { name: "FAILED" } }), "failed");
  assert.equal(statusDe({ name: "COMPLETED", result: { name: "ERROR" } }), "failed");
  assert.equal(statusDe({ name: "COMPLETED", result: { name: "STOPPED" } }), "stopped");
  assert.equal(statusDe({ name: "COMPLETED", result: { name: "EXPIRED" } }), "expired");
  assert.equal(statusDe({ name: "COMPLETED", result: { name: "NOT_RUN" } }), "not run");
  assert.equal(statusDe(undefined), "desconhecido");
  assert.ok(emAndamento("pending") && emAndamento("in progress"));
  assert.ok(!emAndamento("paused") && !emAndamento("failed"));
});

test("formatarDuracao e formatarData", () => {
  assert.equal(formatarDuracao(undefined), "-");
  assert.equal(formatarDuracao(42), "42s");
  assert.equal(formatarDuracao(245), "4m05s");
  assert.equal(formatarDuracao(3750), "1h02m");
  assert.equal(formatarData("2026-12-08T15:10:00.000Z", FUSO), "08/12/2026 12:10:00");
  assert.equal(formatarData(undefined, FUSO), "-");
});

test("mapearPipeline: lista em ordem, com branch, commit curto, criador e duração", () => {
  const pg = fixtureJson<Pagina<PipelineApi>>("pipelines.json");
  const r = pg.values.map((p) => mapearPipeline(p, FUSO, AGORA));

  assert.deepEqual(r[0], {
    numero: 105,
    status: "in progress",
    branch: "main",
    commit: "9f8e7d6",
    disparadoPor: "Fulano Dev",
    gatilho: "push",
    inicio: "08/12/2026 14:00:00",
    duracao: "2m05s", // em andamento: calculada até "agora"
    uuid: "{a1b2c3d4-0000-0000-0000-000000000105}",
  });
  assert.equal(r[1].status, "failed");
  assert.equal(r[1].duracao, "4m05s");
  assert.equal(r[1].gatilho, "manual");
  assert.equal(r[2].disparadoPor, "agendamento");
  assert.equal(r[2].status, "successful");
  assert.equal(r[3].branch, "feature/x → dev");
  assert.equal(r[3].status, "paused");

  const txt = textoPipelines(r, "southti/exemplo");
  assert.match(txt, /^Pipelines de southti\/exemplo/);
  assert.match(txt, /#104 \| failed \| dev \| 1234567 \| Ciclana Ops \(manual\)/);
  assert.equal(textoPipelines([], "x/y"), "Nenhuma pipeline encontrada em x/y.");
});

test("mapearPassos calcula duração quando a API não manda", () => {
  const passos = fixtureJson<Pagina<PassoApi>>("passos_104.json").values;
  const r = mapearPassos(passos, FUSO, AGORA);
  assert.deepEqual(
    r.map((s) => [s.indice, s.nome, s.status, s.duracao]),
    [
      [1, "Build e testes", "successful", "2m00s"],
      [2, "Deploy homologação", "failed", "1m45s"],
      [3, "Notificar", "not run", "-"],
    ],
  );
});

test("escolherPasso por índice, nome, parte do nome e UUID", () => {
  const passos = fixtureJson<Pagina<PassoApi>>("passos_104.json").values;
  assert.equal(escolherPasso(passos, 2).name, "Deploy homologação");
  assert.equal(escolherPasso(passos, "2").name, "Deploy homologação");
  assert.equal(escolherPasso(passos, "deploy").name, "Deploy homologação");
  assert.equal(escolherPasso(passos, "NOTIFICAR").name, "Notificar");
  assert.equal(escolherPasso(passos, "5e1a0000-0000-0000-0000-000000000001").name, "Build e testes");
  assert.equal(escolherPasso(passos, "{5e1a0000-0000-0000-0000-000000000003}").name, "Notificar");
  assert.throws(() => escolherPasso(passos, "inexistente"), /não encontrado.*1\. Build e testes/);
  assert.throws(() => escolherPasso(passos, "e"), /ambíguo/);
});

test("ultimasLinhas remove ANSI, CRLF e conta linhas", () => {
  const log = fixture("log_passo.txt");
  const { linhas, total } = ultimasLinhas(log, 2);
  assert.equal(total, 5);
  assert.equal(linhas, "linha 4\nERRO: deploy falhou: conexão recusada");
  assert.equal(ultimasLinhas(log, 100).linhas.split("\n")[0], "+ npm ci");
  assert.deepEqual(ultimasLinhas("", 10), { linhas: "", total: 0 });
});

test("mapearBranch, mapearCommit e mapearPullRequest", () => {
  const [dev, main] = fixtureJson<Pagina<BranchApi>>("branches.json").values.map((b) => mapearBranch(b, FUSO));
  assert.deepEqual(dev, { nome: "dev", commit: "1234567", data: "08/12/2026 12:00:00", autor: "Ciclana Ops", mensagem: "Corrige filtro de status" });
  assert.equal(main.autor, "Bot Sem Conta"); // sem conta vinculada: usa o "raw" sem o e-mail

  const [c1, c2] = fixtureJson<Pagina<CommitApi>>("commits.json").values.map((c) => mapearCommit(c, FUSO));
  assert.equal(c1.mensagem, "Merge dev");
  assert.equal(c2.autor, "Ciclana Ops");

  const [pr] = fixtureJson<Pagina<PullRequestApi>>("pullrequests.json").values.map((p) => mapearPullRequest(p, FUSO));
  assert.deepEqual(pr, {
    id: 42,
    titulo: "Filtro por status na API",
    estado: "open",
    autor: "Fulano Dev",
    origem: "feature/filtro-status",
    destino: "dev",
    criado: "05/12/2026 07:00:00",
    atualizado: "08/12/2026 11:30:00",
    comentarios: 3,
    link: "https://bitbucket.org/southti/exemplo/pull-requests/42",
  });
});
