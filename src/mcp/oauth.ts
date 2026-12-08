/**
 * OAuth do MCP. O OAuthProvider (KV OAUTH_KV) cuida de /oauth/token, /oauth/registrar, /.well-known/* e
 * confere o token de /mcp; a autorização (/oauth/autorizar) é nossa e exige a sessão do UAE. Sem sessão,
 * guarda a volta no cookie __Host-amb_volta e manda para /entrar; depois do login, `/` chama
 * voltaDepoisDoLogin e o médico volta para a página de consentimento.
 *
 * O consentimento usa beginConsent/approveConsent do provider: o formulário carrega um handle de uso
 * único preso a este navegador por cookie __Host-, além da conferência de mesma origem.
 *
 * Registro dinâmico de cliente: só aceita voltar para o Claude (https em claude.ai ou claude.com) ou
 * para um programa neste computador (http em localhost ou 127.0.0.1). Só os e-mails de
 * AMBIANCE_EMAILS autorizam e usam o /mcp.
 */
import OAuthProvider, { AuthorizationError, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "agents/mcp/server";
import { emailPermitido, mesmaOrigem, sessao } from "../auth";
import type { Env } from "../env";
import { URL_AMBIANCE } from "./cartao";
import { criarServidorMcp } from "./servidor";

export const ROTA_MCP = "/mcp";
export const CAMINHO_AUTORIZAR = "/oauth/autorizar";
export const CAMINHO_TOKEN = "/oauth/token";
export const CAMINHO_REGISTRO = "/oauth/registrar";
/** Recurso protegido (RFC 9728): o token vale só para /mcp neste domínio. */
export const RECURSO_MCP = `${URL_AMBIANCE}${ROTA_MCP}`;

/** __Host-: só Secure, Path=/ e sem Domain; o navegador não aceita outro jeito. */
const COOKIE_VOLTA = "__Host-amb_volta";
const VOLTA_MAX = 3000;
/** Concessão do MCP vale 30 dias; depois, conectar de novo. */
export const REFRESH_TTL_S = 30 * 24 * 60 * 60;

// ---------- registro de cliente ----------

const HOSTS_CLAUDE = new Set(["claude.ai", "claude.com"]);
const HOSTS_LOCAIS = new Set(["localhost", "127.0.0.1"]);

/** Endereço de volta aceito: https no Claude, ou http neste computador. */
export function redirecionamentoAceito(uri: unknown): boolean {
  if (typeof uri !== "string" || uri.length > 2000) return false;
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.username || u.password || u.hash) return false;
  if (u.protocol === "https:") return HOSTS_CLAUDE.has(u.hostname);
  if (u.protocol === "http:") return HOSTS_LOCAIS.has(u.hostname);
  return false;
}

/** clientRegistrationCallback do provider: recusa quem não volta para o Claude ou para localhost. */
export function conferirRegistro(o: { clientMetadata: Record<string, unknown> }): { code: string; description: string; status: number } | undefined {
  const uris = o.clientMetadata.redirect_uris;
  if (Array.isArray(uris) && uris.length > 0 && uris.every(redirecionamentoAceito)) return undefined;
  return {
    code: "invalid_redirect_uri",
    description: "redirect_uris must be https on claude.ai or claude.com, or http on localhost or 127.0.0.1",
    status: 400,
  };
}

// ---------- volta depois do login ----------

/** Só a própria página de autorização, neste domínio. */
function voltaValida(v: string): boolean {
  if (v.length > VOLTA_MAX || !v.startsWith(CAMINHO_AUTORIZAR)) return false;
  const resto = v.slice(CAMINHO_AUTORIZAR.length);
  if (resto !== "" && !resto.startsWith("?")) return false;
  if (/[\\\u0000-\u001f\u007f]/.test(v)) return false;
  try {
    const u = new URL(v, "https://volta.invalid");
    return u.origin === "https://volta.invalid" && u.pathname === CAMINHO_AUTORIZAR;
  } catch {
    return false;
  }
}

function lerCookie(request: Request, nome: string): string | null {
  const c = request.headers.get("Cookie");
  if (!c) return null;
  for (const parte of c.split(";")) {
    const i = parte.indexOf("=");
    if (i < 0) continue;
    if (parte.slice(0, i).trim() === nome) return parte.slice(i + 1).trim();
  }
  return null;
}

function cookieVolta(valor: string, maxAge: number): string {
  // Sem Domain: __Host- exige.
  return `${COOKIE_VOLTA}=${valor}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAge}`;
}

/** Depois do login do UAE no meio de uma autorização do MCP: redireciona de volta (cookie __Host-amb_volta). */
export function voltaDepoisDoLogin(request: Request): Response | null {
  const bruto = lerCookie(request, COOKIE_VOLTA);
  if (!bruto) return null;
  let v: string;
  try {
    v = decodeURIComponent(bruto);
  } catch {
    return null;
  }
  if (!voltaValida(v)) return null;
  const h = new Headers({ location: v, "cache-control": "no-store" });
  h.append("Set-Cookie", cookieVolta("", 0));
  return new Response(null, { status: 303, headers: h });
}

function paraOLogin(url: URL): Response {
  const h = new Headers({ location: "/entrar", "cache-control": "no-store" });
  const volta = url.pathname + url.search;
  if (voltaValida(volta)) h.append("Set-Cookie", cookieVolta(encodeURIComponent(volta), 600));
  return new Response(null, { status: 303, headers: h });
}

// ---------- páginas ----------

const LOGO =
  '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">' +
  '<path d="M3 10v4M6 7v10M9 9v6M12 11v2"/><path d="M15 8h6M15 12h6M15 16h4"/></svg>';

const ESTILO = `
:root{--acento:oklch(50% 0.17 15);--acento-cursor:#8f1c34;--acento-toque:#751429;--acento-suave:#fceeee;--acento-linha:#e8b5b8;
--branco:#fff;--tinta:#0a0a0a;--tinta-apagada:#52525b;--linha:#e4e4e7;--fundo:#f5f5f4;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--acento:oklch(72% 0.14 15);--acento-cursor:oklch(78% 0.12 15);--acento-toque:oklch(66% 0.15 15);
--acento-suave:#3b1219;--acento-linha:#7a2635;--branco:#18181b;--tinta:#fafafa;--tinta-apagada:#a1a1aa;--linha:#3f3f46;--fundo:#09090b;color-scheme:dark}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px 16px;background:var(--fundo);color:var(--tinta);
font:400 15px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{width:100%;max-width:440px;background:var(--branco);border:1px solid var(--linha);border-radius:20px;overflow:hidden}
.topo{display:flex;align-items:center;gap:8px;padding:12px 18px;border-bottom:1px solid var(--linha)}
.topo svg{color:var(--acento)}
.marca{font-size:18px;font-weight:300;letter-spacing:-0.03em}
.corpo{padding:22px 22px 20px;display:grid;gap:14px}
h1{margin:0;font-size:19px;line-height:1.3;font-weight:600}
p{margin:0}
.apoio{font-size:13px;color:var(--tinta-apagada)}
.aviso{font-size:13px;padding:10px 12px;border-radius:12px;background:var(--acento-suave);border:1px solid var(--acento-linha)}
.botoes{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;margin-top:6px}
button,a.botao{height:40px;padding:0 16px;border:0;border-radius:12px;font:500 14px/1 inherit;font-family:inherit;cursor:pointer;
display:inline-flex;align-items:center;text-decoration:none}
.principal{background:var(--acento);color:#fff}
.principal:hover{background:var(--acento-cursor)}
.principal:active{background:var(--acento-toque)}
.contorno{background:var(--branco);color:var(--tinta);box-shadow:inset 0 0 0 1px var(--linha)}
button:focus-visible,a.botao:focus-visible{outline:2px solid var(--acento);outline-offset:2px}
`;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);
}

function pagina(titulo: string, corpo: string, status: number, extra?: Headers): Response {
  const html =
    `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<meta name="robots" content="noindex"><title>${esc(titulo)}</title><style>${ESTILO}</style></head><body><main>` +
    `<div class="topo">${LOGO}<span class="marca">Ambiance</span></div><div class="corpo">${corpo}</div></main></body></html>`;
  const h = new Headers(extra);
  h.set("content-type", "text/html; charset=utf-8");
  h.set("cache-control", "no-store");
  // Sem form-action: o navegador aplicaria a regra ao redirecionamento de volta para o Claude.
  h.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; frame-ancestors 'none'");
  h.set("X-Frame-Options", "DENY");
  h.set("X-Content-Type-Options", "nosniff");
  h.set("Referrer-Policy", "no-referrer");
  return new Response(html, { status, headers: h });
}

function paginaErro(texto: string, status: number): Response {
  return pagina("Conectar ao Ambiance", `<h1>Não deu para conectar</h1><p>${esc(texto)}</p>`, status);
}

function paginaConsentimento(a: { handle: string; cliente: string; destino: string; local: boolean; email: string }): string {
  const quem = a.cliente === "Claude" ? "o Claude" : a.cliente;
  const local = a.local
    ? `<p class="aviso">Este pedido volta para um programa neste computador (${esc(a.destino)}). Só permita se foi você que pediu.</p>`
    : "";
  return (
    `<h1>Permitir que ${esc(quem)} acesse suas consultas do Ambiance</h1>` +
    `<p>Vai poder ver as consultas de hoje, o andamento depois de encerrar e os documentos prontos, e perguntar ao assistente do Ambiance. ` +
    `Gravar, entrar na sala e encerrar continuam só no Ambiance.</p>` +
    local +
    `<p class="apoio">Conta: ${esc(a.email)}. Depois, você volta para ${esc(a.destino)}.</p>` +
    `<form method="post" action="${CAMINHO_AUTORIZAR}"><input type="hidden" name="handle" value="${esc(a.handle)}">` +
    `<div class="botoes"><button class="contorno" type="submit" name="decisao" value="recusar">Recusar</button>` +
    `<button class="principal" type="submit" name="decisao" value="permitir">Permitir acesso</button></div></form>`
  );
}

/** Erro do pedido de autorização: volta ao cliente quando o provider diz para onde; senão, página. */
function erroDaAutorizacao(e: unknown): Response {
  if (e instanceof AuthorizationError && e.redirectTo) {
    return new Response(null, { status: 303, headers: { location: e.redirectTo, "cache-control": "no-store" } });
  }
  console.error(JSON.stringify({ evento: "oauth_autorizar_falhou", erro: e instanceof Error ? `${e.name}: ${e.message}` : String(e) }));
  if (e instanceof AuthorizationError) {
    return paginaErro("O pedido de conexão não vale mais. Volte ao Claude e conecte o Ambiance de novo.", 400);
  }
  return paginaErro("Algo não funcionou. Volte ao Claude e tente conectar de novo.", 500);
}

// ---------- autorização ----------

async function autorizar(request: Request, env: Env): Promise<Response> {
  const oauth: OAuthHelpers | undefined = env.OAUTH_PROVIDER;
  if (!oauth) return paginaErro("Algo não funcionou. Tente de novo em instantes.", 500);
  const url = new URL(request.url);
  const metodo = request.method.toUpperCase();

  if (metodo === "GET" || metodo === "HEAD") {
    const s = await sessao(env, request);
    if (!s) return paraOLogin(url);
    if (!emailPermitido(env, s.email)) return paginaErro("Esta conta não tem acesso ao Ambiance.", 403);
    try {
      const pedido = await oauth.parseAuthRequest(request);
      const d = await oauth.describeConsent(pedido);
      const { handle, headers } = await oauth.beginConsent(pedido);
      const corpo = paginaConsentimento({ handle, cliente: d.clientName, destino: d.redirectHost, local: d.redirectIsLoopback, email: s.email });
      return pagina("Conectar ao Ambiance", corpo, 200, headers);
    } catch (e) {
      return erroDaAutorizacao(e);
    }
  }

  if (metodo === "POST") {
    if (!mesmaOrigem(request)) return paginaErro("Pedido de outra origem.", 403);
    const s = await sessao(env, request);
    if (!s) return paginaErro("Sua sessão acabou. Entre no Ambiance e conecte de novo pelo Claude.", 401);
    if (!emailPermitido(env, s.email)) return paginaErro("Esta conta não tem acesso ao Ambiance.", 403);
    let handle = "";
    let decisao = "";
    try {
      const f = await request.formData();
      const h = f.get("handle");
      const d = f.get("decisao");
      handle = typeof h === "string" ? h : "";
      decisao = typeof d === "string" ? d : "";
    } catch {
      return paginaErro("O pedido de conexão não vale mais. Volte ao Claude e conecte o Ambiance de novo.", 400);
    }
    if (!handle || (decisao !== "permitir" && decisao !== "recusar")) {
      return paginaErro("O pedido de conexão não vale mais. Volte ao Claude e conecte o Ambiance de novo.", 400);
    }
    try {
      if (decisao === "recusar") {
        const negado = await oauth.denyConsent(request, handle);
        const h = new Headers(negado.headers);
        h.set("location", negado.redirectTo);
        return new Response(null, { status: 303, headers: h });
      }
      const aprovado = await oauth.approveConsent(request, handle);
      const { redirectTo } = await oauth.completeAuthorization({
        request: aprovado.request,
        userId: s.email,
        metadata: { email: s.email },
        scope: aprovado.request.scope,
        props: { email: s.email },
      });
      const h = new Headers(aprovado.headers);
      h.set("location", redirectTo);
      h.set("cache-control", "no-store");
      return new Response(null, { status: 303, headers: h });
    } catch (e) {
      return erroDaAutorizacao(e);
    }
  }

  return new Response("Método não permitido.", { status: 405, headers: { allow: "GET, HEAD, POST" } });
}

// ---------- montagem ----------

function emailDe(props: unknown): string | null {
  if (typeof props !== "object" || props === null) return null;
  const e = (props as { email?: unknown }).email;
  return typeof e === "string" && e.trim() ? e.trim() : null;
}

/** /mcp com token válido: um servidor sem estado, novo a cada pedido, com o e-mail de quem autorizou. */
const api = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const email = emailDe(ctx.props);
    if (!email) return Response.json({ erro: "Sem autorização. Conecte o Ambiance de novo." }, { status: 401 });
    // Conta tirada da lista depois de autorizar: o token deixa de valer.
    if (!emailPermitido(env, email)) return Response.json({ erro: "Esta conta não tem acesso ao Ambiance." }, { status: 403 });
    const handler = createMcpHandler(() => criarServidorMcp(env, email), {
      route: ROTA_MCP,
      onerror: (e) => console.error(JSON.stringify({ evento: "mcp_erro", erro: `${e.name}: ${e.message}` })),
    });
    return handler(request, env, ctx);
  },
};

export function comOAuth(principal: ExportedHandler<Env>): ExportedHandler<Env> {
  const fetchPrincipal = principal.fetch;
  if (!fetchPrincipal) throw new Error("comOAuth: o handler principal precisa de fetch");
  const padrao: ExportedHandler<Env> = {
    fetch(request, env, ctx) {
      if (new URL(request.url).pathname === CAMINHO_AUTORIZAR) return autorizar(request, env);
      return fetchPrincipal.call(principal, request, env, ctx);
    },
  };
  const provider = new OAuthProvider<Env>({
    apiRoute: ROTA_MCP,
    apiHandler: api,
    defaultHandler: padrao,
    authorizeEndpoint: CAMINHO_AUTORIZAR,
    tokenEndpoint: CAMINHO_TOKEN,
    clientRegistrationEndpoint: CAMINHO_REGISTRO,
    clientRegistrationCallback: conferirRegistro,
    refreshTokenTTL: REFRESH_TTL_S,
    resourceMetadata: { resource: RECURSO_MCP, resource_name: "Ambiance" },
  });
  return {
    fetch: (request, env, ctx) => provider.fetch(request, env, ctx),
  };
}
