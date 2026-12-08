# mcp-bitbucket

Servidor MCP local (stdio) **somente leitura** para o Bitbucket Cloud. Serve para acompanhar pipelines e
deploys dos repositórios `southti/*` direto do Claude Code, sem precisar abrir o navegador.

- Só faz `GET` na API `https://api.bitbucket.org/2.0`. Não existe código para disparar ou parar pipeline,
  fazer merge, aprovar ou comentar. Disparar deploy continua sendo com você.
- Pequeno e auditável: 4 arquivos em `src/`, duas dependências (`@modelcontextprotocol/sdk`, `zod`).
- O token é lido do Keychain do macOS. Ele nunca é logado nem devolvido nas respostas.

Lembrete do fluxo na southti: push em `main`/`master` = **produção**; push em `dev` = **homologação**.

## Ferramentas

| Ferramenta | O que faz |
|---|---|
| `listar_pipelines(workspace?, repo, branch?, limite?)` | Pipelines mais recentes primeiro: número, status, branch, commit curto, quem disparou, início e duração. |
| `status_pipeline(workspace?, repo, numero)` | Estado e resultado da pipeline, com a lista de passos (estado e duração) e o link. |
| `log_do_passo(workspace?, repo, numero, passo, linhas?)` | Últimas N linhas (padrão 200) do log de um passo. `passo` = índice (1, 2…), nome (ou parte dele) ou UUID. |
| `aguardar_pipeline(workspace?, repo, numero, timeout_s?)` | Consulta a cada ~20 s até sair de pending/in progress (padrão 900 s, máx. 3600 s) e devolve o estado final. `paused`/`halted` encerram a espera porque dependem de ação humana. |
| `listar_branches(workspace?, repo, filtro?, limite?)` | Branches com o commit mais recente primeiro. |
| `commits(workspace?, repo, branch, limite?)` | Últimos commits de uma branch. |
| `pull_requests(workspace?, repo, estado?, limite?)` | PRs por estado: `OPEN` (padrão), `MERGED`, `DECLINED`, `SUPERSEDED` ou `TODOS`. |

Status possíveis: `pending`, `in progress`, `paused`, `halted`, `successful`, `failed`, `stopped`, `expired`
e, para passos, `not run`.

`workspace` é opcional quando `BITBUCKET_WORKSPACE` está definido. `repo` também aceita `workspace/repo`.

## Configuração

### 1. Criar o token de API (só leitura)

1. Entre em <https://id.atlassian.com/manage-profile/security/api-tokens>.
2. Clique em **Create API token with scopes**.
3. Dê um nome (ex.: `mcp-bitbucket-leitura`) e uma **validade curta**. Recomendo 30 a 90 dias e renovar
   quando vencer.
4. Em app, escolha **Bitbucket**.
5. Marque **apenas** estes escopos:
   - `read:repository:bitbucket`: branches e commits
   - `read:pipeline:bitbucket`: pipelines, passos e logs
   - `read:pullrequest:bitbucket`: pull requests
6. Crie e copie o token. Ele só é mostrado uma vez.

Não marque nenhum escopo `write:` ou `admin:`. O servidor não precisa deles.

### 2. Gravar o token no Keychain

No Terminal, rode o comando abaixo. Ele pede o token de forma interativa, então o valor não fica no
histórico do shell:

```bash
security add-generic-password -a "$USER" -s bitbucket-api-token -w
```

Para trocar o token depois (por exemplo, quando ele vencer), apague o antigo e grave de novo:

```bash
security delete-generic-password -a "$USER" -s bitbucket-api-token
```

Na primeira leitura, o macOS pode perguntar se o `security` pode acessar o item. Escolha **Permitir sempre**.

Alternativa sem Keychain: definir `BITBUCKET_TOKEN` no ambiente. Se o Keychain tiver o item, ele tem prioridade.

### 3. Instalar e compilar

```bash
cd ~/Projetos/mcp-bitbucket && npm install && npm run build
```

### 4. Registrar no Claude Code (escopo de usuário)

Troque o e-mail pelo da **sua conta Atlassian**, a mesma que criou o token:

```bash
claude mcp add bitbucket --scope user -e BITBUCKET_EMAIL=seu.email@empresa.com.br -e BITBUCKET_WORKSPACE=southti -- node /Users/thiagorodrigues/Projetos/mcp-bitbucket/dist/src/index.js
```

Confira com `claude mcp list` (deve aparecer `bitbucket … ✓ Connected`). O token **não** vai no comando:
o servidor busca no Keychain na primeira chamada.

Variáveis de ambiente:

| Variável | Obrigatória | Uso |
|---|---|---|
| `BITBUCKET_EMAIL` | sim | E-mail da conta Atlassian (Basic auth `e-mail:token`). |
| `BITBUCKET_WORKSPACE` | não | Workspace padrão (ex.: `southti`). |
| `BITBUCKET_TOKEN` | não | Fallback se o token não estiver no Keychain. |
| `BITBUCKET_TZ` | não | Fuso das datas (padrão `America/Sao_Paulo`). |

## Exemplos de uso (no Claude Code)

- "Quais as últimas pipelines do tarastreado-parceiro na main?" → `listar_pipelines(repo: "tarastreado-parceiro", branch: "main")`
- "A pipeline 312 do tarastreadoapi passou?" → `status_pipeline(repo: "tarastreadoapi", numero: 312)`
- "Por que o deploy da 312 falhou?" → `log_do_passo(repo: "tarastreadoapi", numero: 312, passo: "deploy", linhas: 150)`
- "Me avisa quando a 313 terminar" → `aguardar_pipeline(repo: "tarastreadoapi", numero: 313, timeout_s: 1200)`
- "O que entrou na dev desde ontem?" → `commits(repo: "tarastreado-parceiro", branch: "dev", limite: 20)`
- "Tem PR aberto para a dev?" → `pull_requests(repo: "tarastreado-parceiro")`

Exemplo de saída de `listar_pipelines`:

```
Pipelines de southti/tarastreado-parceiro (mais recentes primeiro):
# | status | branch | commit | disparado por | início | duração
#105 | in progress | main | 9f8e7d6 | Fulano Dev (push) | início 08/12/2026 14:00:00 | 2m05s
#104 | failed | dev | 1234567 | Ciclana Ops (manual) | início 08/12/2026 12:10:00 | 4m05s
```

## Erros comuns

- **401**: token inválido ou expirado, ou `BITBUCKET_EMAIL` não é o e-mail da conta que criou o token.
- **403**: falta o escopo citado na mensagem (ex.: `read:pipeline:bitbucket`), ou a conta não tem acesso ao repositório.
- **"Token do Bitbucket não encontrado"**: grave no Keychain (passo 2) ou defina `BITBUCKET_TOKEN`.

## Desenvolvimento

```bash
npm test
```

O comando compila e roda os testes com `node --test`, sem rede:

- `test/mapeamento.test.ts`: mapeamento das respostas da API a partir de fixtures (`test/fixtures/`).
- `test/ferramentas.test.ts`: cada ferramenta via cliente MCP em memória com `fetch` falso. Confere as URLs
  e os filtros, o Basic auth, as mensagens de 401/403, que o token não vaza e que só há `GET`.
- `test/servidor.test.ts`: sobe `dist/src/index.js` via stdio, faz o handshake e lista as ferramentas.

Para inspecionar manualmente:

```bash
npx @modelcontextprotocol/inspector node dist/src/index.js
```

Estrutura:

```
src/index.ts        entrada stdio
src/ferramentas.ts  definição das 7 ferramentas
src/cliente.ts      cliente HTTP (só GET) e mensagens de erro
src/credencial.ts   Keychain / BITBUCKET_TOKEN / BITBUCKET_EMAIL
src/mapeamento.ts   funções puras de mapeamento e formatação
```
