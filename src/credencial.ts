import { execFile } from "node:child_process";
import { userInfo } from "node:os";

export const SERVICO_KEYCHAIN = "bitbucket-api-token";

export interface Credencial {
  email: string;
  token: string;
}

/** Lê o token do Keychain do macOS. Devolve undefined se não houver (ou se não for macOS). */
export function lerTokenDoKeychain(conta = process.env.USER ?? userInfo().username): Promise<string | undefined> {
  if (process.platform !== "darwin") return Promise.resolve(undefined);
  return new Promise((resolve) => {
    execFile(
      "/usr/bin/security",
      ["find-generic-password", "-a", conta, "-s", SERVICO_KEYCHAIN, "-w"],
      { timeout: 15_000 },
      (erro, stdout) => {
        // Nunca repassar stdout/stderr: podem conter o segredo.
        if (erro) return resolve(undefined);
        const token = stdout.trim();
        resolve(token || undefined);
      },
    );
  });
}

export type LeitorToken = () => Promise<string | undefined>;

/**
 * Monta a credencial (Basic auth e-mail:token).
 * Ordem: Keychain (serviço "bitbucket-api-token") → variável BITBUCKET_TOKEN.
 * E-mail da conta Atlassian em BITBUCKET_EMAIL.
 */
export async function obterCredencial(
  env: NodeJS.ProcessEnv = process.env,
  lerKeychain: LeitorToken = () => lerTokenDoKeychain(),
): Promise<Credencial> {
  const email = env.BITBUCKET_EMAIL?.trim();
  if (!email) {
    throw new Error(
      "BITBUCKET_EMAIL não definido. Informe o e-mail da conta Atlassian dona do token (variável de ambiente no registro do MCP).",
    );
  }
  const token = (await lerKeychain()) ?? env.BITBUCKET_TOKEN?.trim();
  if (!token) {
    throw new Error(
      `Token do Bitbucket não encontrado. Grave no Keychain com: security add-generic-password -a "$USER" -s ${SERVICO_KEYCHAIN} -w  (ou defina BITBUCKET_TOKEN).`,
    );
  }
  return { email, token };
}
