/**
 * s-ambiance (ambiance.exemplo.org, depois do sim): a interface única do Ambiance.
 *
 * Públicas: /health, prévia do link e ícones, /entrar/settlerui.css; /entrar* e POST /sair vão ao UAE.
 * MCP: /mcp com OAuth (mcp/oauth.ts); /oauth/* e /.well-known/* são do OAuthProvider.
 * O resto pede a sessão do UAE: páginas sem sessão vão para /entrar (303); /api responde 401.
 * AmbianceRPC: o mesmo app dentro do dr-doctor (base /area/ambiance) e métodos para o DoctorAgent.
 * AmbiancePacienteRPC: só as rotas do paciente, para o dr-clientes (entrada separada da do médico).
 * Só os e-mails de AMBIANCE_EMAILS usam o lado do médico (login direto e AmbianceRPC.medico).
 */
import { WorkerEntrypoint } from "cloudflare:workers";
import { tratarA2A } from "./a2a";
import { ambi } from "./agentes/acesso";
import { validarComando, type ResultadoComando } from "./agentes/comandos";
import { rotearApi } from "./api/rotas";
import type { Contexto } from "./api/tipos";
import { emailPermitido, mesmaOrigem, paginaDoUae, rotaDoUae, sessao } from "./auth";
import type { AcaoTela, LinhaGravacao } from "./contratos";
import type { Env } from "./env";
import { comOAuth, voltaDepoisDoLogin } from "./mcp/oauth";
import * as nucleo from "./nucleo/consultas";
import { rotearPaciente } from "./paciente/rotas";
import { arquivoPrevia } from "./previa";

export { AmbiAgent } from "./agentes/ambi-agent";
export { SalaAgent } from "./agentes/sala-agent";

const BASE_RE = /^(\/[a-z0-9-]+)+$/;
const ID_RE = /^[A-Za-z0-9_-]{6,80}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,139}$/;
const LINK_DOCTOR = "/area/ambiance/consulta/";

/** Endereços da tela (SPA): todos servem o mesmo index.html. */
function ehTela(caminho: string): boolean {
  return caminho === "/" || caminho === "/inicio" || caminho === "/consultas" || /^\/consulta\/[A-Za-z0-9_-]{6,80}$/.test(caminho);
}

function cabecalhos(h: Headers, ctx: Contexto): void {
  h.set("X-Frame-Options", ctx.quadro);
  // Sem script-src/connect-src: o SDK da sala fala com vários domínios.
  h.set("Content-Security-Policy", `frame-ancestors ${ctx.quadro === "DENY" ? "'none'" : "'self'"}; object-src 'none'; base-uri 'self'`);
  h.set("Strict-Transport-Security", "max-age=31536000");
  h.set("X-Content-Type-Options", "nosniff");
  h.set("Referrer-Policy", "same-origin");
  h.set("Permissions-Policy", "microphone=(self), camera=(self), display-capture=(self), picture-in-picture=(self)");
}

async function tela(env: Env, request: Request, ctx: Contexto): Promise<Response> {
  const url = new URL(request.url);
  const r = await env.ASSETS.fetch(new Request(new URL("/index.html", url.origin), { method: "GET" }));
  if (!r.ok) return new Response("A tela não carregou.", { status: 500 });
  const profissional = JSON.stringify({ tratamento: env.PROFISSIONAL_TRATAMENTO, iniciais: env.PROFISSIONAL_INICIAIS })
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;");
  const html = (await r.text()).replaceAll("__BASE__", `${ctx.base}/`).replaceAll("__PROFISSIONAL__", profissional);
  const h = new Headers({ "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  cabecalhos(h, ctx);
  return new Response(html, { headers: h });
}

/** Tudo depois do login. `caminho` já vem sem a base. */
async function rotear(request: Request, env: Env, ctx: Contexto, caminho: string): Promise<Response> {
  if (!mesmaOrigem(request)) return Response.json({ erro: "Pedido de outra origem." }, { status: 403 });
  if (caminho.startsWith("/api/")) {
    const r = await rotearApi(request, env, ctx, caminho);
    const h = new Headers(r.headers);
    cabecalhos(h, ctx);
    if (!h.has("cache-control")) h.set("cache-control", "no-store");
    return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
  }
  const icone = arquivoPrevia(caminho, request.method);
  if (icone) return icone;
  if ((request.method === "GET" || request.method === "HEAD") && ehTela(caminho)) return tela(env, request, ctx);
  if (request.method !== "GET" && request.method !== "HEAD") return new Response("Não encontrado.", { status: 404 });
  const url = new URL(request.url);
  const r = await env.ASSETS.fetch(new Request(new URL(caminho, url.origin), { method: request.method, headers: request.headers }));
  const h = new Headers(r.headers);
  cabecalhos(h, ctx);
  return new Response(r.body, { status: r.status, headers: h });
}

const principal: ExportedHandler<Env> = {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const p = url.pathname;
    const leitura = request.method === "GET" || request.method === "HEAD";

    const previa = arquivoPrevia(p, request.method);
    if (previa) return previa;
    if (p === "/health") return Response.json({ ok: true, servico: "s-ambiance" });
    if (p === "/entrar/settlerui.css" && leitura) return env.ASSETS.fetch(request);
    if (rotaDoUae(request)) return paginaDoUae(env, request);

    const s = await sessao(env, request);
    if (!s) {
      if (leitura && !p.startsWith("/api/")) {
        return new Response(null, { status: 303, headers: { location: "/entrar", "cache-control": "no-store" } });
      }
      return Response.json({ erro: "Sem sessão. Entre de novo." }, { status: 401, headers: { "cache-control": "no-store" } });
    }
    if (!emailPermitido(env, s.email)) {
      console.error(JSON.stringify({ evento: "login_email_fora_da_lista" }));
      if (leitura && !p.startsWith("/api/")) {
        return new Response("Esta conta não tem acesso ao Ambiance. Entre com a conta do consultório.", {
          status: 403,
          headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
        });
      }
      return Response.json({ erro: "Esta conta não tem acesso ao Ambiance." }, { status: 403, headers: { "cache-control": "no-store" } });
    }

    // Login feito no meio de uma autorização do MCP: volta para ela.
    if (p === "/" && leitura) {
      const volta = voltaDepoisDoLogin(request);
      if (volta) return volta;
    }
    return rotear(request, env, { email: s.email, base: "", quadro: "DENY" }, p);
  },
};

export default comOAuth(principal);

/** Entrada para o dr-doctor: o Ambiance dentro da área do médico e métodos para o DoctorAgent. */
export class AmbianceRPC extends WorkerEntrypoint<Env> {
  /** Mesmas rotas, sob `base` (ex.: /area/ambiance). A sessão do médico já foi conferida no dr-doctor. */
  async medico(request: Request, email: string, base: string): Promise<Response> {
    if (typeof email !== "string" || !email.trim()) throw new Error("medico: e-mail obrigatório");
    if (!emailPermitido(this.env, email)) throw new Error("medico: e-mail sem acesso ao Ambiance");
    if (typeof base !== "string" || !BASE_RE.test(base)) throw new Error("medico: prefixo inválido");
    const p = new URL(request.url).pathname;
    if (p !== base && !p.startsWith(base + "/")) return new Response("Não encontrado.", { status: 404 });
    const caminho = p.slice(base.length) || "/";
    return rotear(request, this.env, { email: email.trim(), base, quadro: "SAMEORIGIN" }, caminho);
  }

  async salasAbertas(): Promise<{ id: string; nome: string; desde: string; link: string }[]> {
    const h = await nucleo.hoje(this.env);
    return h.consultas
      .filter((c) => c.fase === "aberta" || c.fase === "gravando" || c.fase === "sala")
      .map((c) => ({ id: c.id, nome: c.pacienteNome || "Sala", desde: c.inicio, link: LINK_DOCTOR + encodeURIComponent(c.id) }));
  }

  /** Liberar pelo paciente (o antigo "abrir sala"): passa pelo agente do Ambiance, como os botões. */
  async abrirSala(a: { userId: string }): Promise<{ consultaId: string; link: string }> {
    const userId = a?.userId;
    if (typeof userId !== "string" || !ID_RE.test(userId)) throw new Error("abrirSala: userId inválido");
    const r = await this.liberarConsulta({ userId });
    if (!r.ok || !r.consulta) throw new Error(r.texto);
    return { consultaId: r.consulta.id, link: LINK_DOCTOR + encodeURIComponent(r.consulta.id) };
  }

  /**
   * DoctorAgent → agente do Ambiance: libera a consulta (o paciente entra; a gravação começa quando a
   * primeira pessoa entra). consultaId e/ou paciente (pacienteId = pasta, ou userId). Nunca lança por
   * regra de negócio: { ok: false, texto } diz o que houve.
   */
  async liberarConsulta(a: { consultaId?: string; pacienteId?: string; userId?: string }): Promise<ResultadoComando & { link?: string }> {
    const c = validarComando({ acao: "liberar", ...(a ?? {}) });
    if (!c) return { ok: false, texto: "Diga qual consulta ou qual paciente liberar.", status: 400 };
    const r = await (await ambi(this.env)).comando(c, "doctor");
    return r.ok && r.consulta ? { ...r, link: LINK_DOCTOR + encodeURIComponent(r.consulta.id) } : r;
  }

  /** DoctorAgent → agente do Ambiance: encerra (para a gravação, fecha a sala, manda o áudio ao WTM). */
  async encerrarConsulta(a: { consultaId: string }): Promise<ResultadoComando> {
    const c = validarComando({ acao: "encerrar", consultaId: a?.consultaId });
    if (!c) return { ok: false, texto: "Diga qual consulta encerrar.", status: 400 };
    return (await ambi(this.env)).comando(c, "doctor");
  }

  /** A2A (JSON-RPC 2.0) do agente do Ambiance: /a2a e /a2a/.well-known/agent-card.json. */
  async a2a(request: Request): Promise<Response> {
    return tratarA2A(request, this.env, new URL(request.url).pathname);
  }

  async gravacoes(a: { slug?: string; limite?: number } = {}): Promise<LinhaGravacao[]> {
    const slug = a?.slug;
    if (slug !== undefined && (typeof slug !== "string" || !SLUG_RE.test(slug))) throw new Error("gravacoes: slug inválido");
    const limite = a?.limite;
    if (limite !== undefined && (typeof limite !== "number" || !Number.isInteger(limite) || limite < 1 || limite > 60)) {
      throw new Error("gravacoes: limite entre 1 e 60");
    }
    return nucleo.gravacoes(this.env, { ...(slug ? { slug } : {}), limite: limite ?? 20 });
  }

  /** O DoctorAgent fala com o AmbiAgent (o mesmo profissional). */
  async perguntar(texto: string): Promise<{ texto: string; acoes: AcaoTela[] }> {
    if (typeof texto !== "string" || !texto.trim() || texto.length > 4000) throw new Error("perguntar: texto entre 1 e 4000 caracteres");
    return (await ambi(this.env)).perguntar(texto.trim(), "doctor");
  }
}

/**
 * Entrada do paciente, para o dr-clientes (a sessão dele já foi conferida lá). Separada da do
 * médico: este binding não alcança nenhuma rota nem método do médico. Só as rotas do paciente
 * respondem, sob `base`.
 */
export class AmbiancePacienteRPC extends WorkerEntrypoint<Env> {
  async paciente(request: Request, userId: string, base: string): Promise<Response> {
    if (typeof userId !== "string" || !ID_RE.test(userId)) throw new Error("paciente: userId inválido");
    if (typeof base !== "string" || !BASE_RE.test(base)) throw new Error("paciente: prefixo inválido");
    if (!mesmaOrigem(request)) return Response.json({ erro: "Pedido de outra origem." }, { status: 403 });
    const p = new URL(request.url).pathname;
    if (p !== base && !p.startsWith(base + "/")) return new Response("Não encontrado.", { status: 404 });
    const r = await rotearPaciente(request, this.env, { userId, base }, p.slice(base.length) || "/");
    const h = new Headers(r.headers);
    cabecalhos(h, { email: "", base, quadro: "SAMEORIGIN" });
    if (!h.has("cache-control")) h.set("cache-control", "no-store");
    return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
  }
}
