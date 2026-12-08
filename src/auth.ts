/**
 * Login igual ao do dr-ambiance: o UAE é dono das páginas /entrar e da sessão (cookie uae_ambiance,
 * 12 h). O UAE reconhece a página pelo host (HOST_AMBIANCE = ambiance.exemplo.org), então o login só
 * funciona com este worker no domínio ambiance.exemplo.org.
 */
import type { Env } from "./env";
import { uae } from "./servicos";

export function rotaDoUae(request: Request): boolean {
  const p = new URL(request.url).pathname;
  return p === "/entrar" || p.startsWith("/entrar/") || (p === "/sair" && request.method === "POST");
}

export async function sessao(env: Env, request: Request): Promise<{ email: string } | null> {
  try {
    return await uae(env).sessaoAmbiance(request.headers.get("Cookie"));
  } catch (e) {
    console.error(JSON.stringify({ evento: "uae_sessao_falhou", erro: e instanceof Error ? e.message : String(e) }));
    return null;
  }
}

/**
 * E-mail que pode usar o Ambiance do profissional (var AMBIANCE_EMAILS, separada por vírgula).
 * Lista vazia ou ausente: ninguém entra.
 */
export function emailPermitido(env: Pick<Env, "AMBIANCE_EMAILS">, email: unknown): boolean {
  if (typeof email !== "string") return false;
  const e = email.trim().toLowerCase();
  if (!e) return false;
  const lista = (env.AMBIANCE_EMAILS ?? "")
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);
  return lista.includes(e);
}

export function paginaDoUae(env: Env, request: Request): Promise<Response> {
  return uae(env).fetch(request);
}

/**
 * Pedido que muda algo só vale da própria origem: Origin igual, ou sem Origin com
 * Sec-Fetch-Site same-origin (navegadores antigos não mandam nenhum dos dois em GET).
 */
export function mesmaOrigem(request: Request): boolean {
  const m = request.method.toUpperCase();
  if (m === "GET" || m === "HEAD" || m === "OPTIONS") return true;
  const origem = request.headers.get("Origin");
  if (origem) return origem === new URL(request.url).origin;
  const site = request.headers.get("Sec-Fetch-Site");
  return site === "same-origin";
}
