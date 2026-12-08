import type { Credencial } from "./credencial.js";

export const API_BASE = "https://api.bitbucket.org/2.0";

/** Escopo exigido por cada grupo de endpoints, para mensagens de erro claras. */
export type Escopo = "read:repository:bitbucket" | "read:pipeline:bitbucket" | "read:pullrequest:bitbucket";

export class ErroBitbucket extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "ErroBitbucket";
  }
}

type Fetch = typeof fetch;
export type Parametros = Record<string, string | number | undefined | Array<string | number>>;

/**
 * Cliente HTTP mínimo e SOMENTE LEITURA: o único verbo usado é GET.
 * Não há método para POST/PUT/DELETE de propósito.
 */
export class ClienteBitbucket {
  private credencial?: Promise<Credencial>;

  constructor(
    private readonly obterCredencial: () => Promise<Credencial>,
    private readonly fetchImpl: Fetch = fetch,
    private readonly base = API_BASE,
  ) {}

  private async cabecalhoAuth(): Promise<string> {
    // Cacheia só em caso de sucesso; se falhar, tenta de novo na próxima chamada.
    this.credencial ??= this.obterCredencial().catch((e) => {
      this.credencial = undefined;
      throw e;
    });
    const { email, token } = await this.credencial;
    return "Basic " + Buffer.from(`${email}:${token}`).toString("base64");
  }

  private url(caminho: string, params?: Parametros): string {
    const u = new URL(this.base + caminho);
    for (const [k, v] of Object.entries(params ?? {})) {
      for (const item of Array.isArray(v) ? v : [v]) {
        if (item !== undefined && item !== "") u.searchParams.append(k, String(item));
      }
    }
    return u.toString();
  }

  private async requisitar(caminho: string, escopo: Escopo, params?: Parametros, accept = "application/json"): Promise<Response> {
    const auth = await this.cabecalhoAuth();
    let resp: Response;
    try {
      resp = await this.fetchImpl(this.url(caminho, params), {
        method: "GET",
        // fetch remove Authorization em redirect para outro domínio (o log vai para storage assinado).
        headers: { Authorization: auth, Accept: accept },
        redirect: "follow",
        signal: AbortSignal.timeout(60_000),
      });
    } catch (e) {
      throw new ErroBitbucket(`Falha de rede ao consultar o Bitbucket: ${(e as Error).message}`);
    }
    if (!resp.ok) throw await this.erroHttp(resp, escopo, caminho);
    return resp;
  }

  private async erroHttp(resp: Response, escopo: Escopo, caminho: string): Promise<ErroBitbucket> {
    let detalhe = "";
    try {
      const corpo = (await resp.json()) as { error?: { message?: string; detail?: string } };
      detalhe = [corpo.error?.message, corpo.error?.detail].filter(Boolean).join(" — ");
    } catch {
      /* corpo não-JSON */
    }
    const sufixo = detalhe ? ` (${detalhe})` : "";
    switch (resp.status) {
      case 401:
        return new ErroBitbucket(
          `401: token inválido ou expirado, ou BITBUCKET_EMAIL não é o e-mail da conta dona do token${sufixo}.`,
          401,
        );
      case 403:
        return new ErroBitbucket(`403: token sem o escopo ${escopo} ou sem acesso a este repositório${sufixo}.`, 403);
      case 404:
        return new ErroBitbucket(`404: não encontrado (${caminho}). Confira workspace, repositório, número ou passo${sufixo}.`, 404);
      case 429:
        return new ErroBitbucket(`429: limite de requisições do Bitbucket atingido; tente de novo em alguns minutos.`, 429);
      default:
        return new ErroBitbucket(`HTTP ${resp.status} ao consultar ${caminho}${sufixo}.`, resp.status);
    }
  }

  async json<T>(caminho: string, escopo: Escopo, params?: Parametros): Promise<T> {
    const resp = await this.requisitar(caminho, escopo, params);
    return (await resp.json()) as T;
  }

  async texto(caminho: string, escopo: Escopo): Promise<string> {
    const resp = await this.requisitar(caminho, escopo, undefined, "application/octet-stream, text/plain, */*");
    return await resp.text();
  }
}

/** Codifica um segmento de caminho (workspace, repo, branch, uuid com chaves). */
export const seg = (s: string | number) => encodeURIComponent(String(s));
