// Rotas do paciente, dentro do dr-clientes (AmbianceRPC.paciente). Ver AGENTS.md, "Paciente".
// Só estas respondem; nada do médico passa por aqui. Tudo sai de ctx.userId, conferido pelo dr-clientes.
import { mesmaOrigem } from "../auth";
import type { Env } from "../env";
import { gravarAoEntrar } from "../nucleo/consultas";
import { Falha, respostaDeErro } from "../nucleo/falha";
import { arquivoPrevia } from "../previa";
import { agenda, clientes } from "../servicos";
import { lerAcesso, respostaDaSala, semConsulta, verificando } from "./acesso";
import { agendaAcesso, type AcessoSala } from "./agenda-acesso";
import { clientesEntrada } from "./clientes-entrada";
import type { RespostaEntrar, RespostaSala } from "./tipos";

export interface ContextoPaciente {
  /** user_id do paciente no cadastro (dr-clientes), conferido por quem chama. */
  userId: string;
  /** Prefixo dos endereços dentro do dr-clientes. */
  base: string;
}

const ID_RE = /^[A-Za-z0-9_-]{6,80}$/;
const ESTATICOS = new Set(["/paciente.js", "/paciente.js.map", "/paciente.css"]);
const FILETE_RE = /^\/ds\/filete\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*$/;
const SEM_ENTRADA = "Não deu para abrir a sua entrada. Tente de novo.";

function log(evento: string, e?: unknown): void {
  // Sem dado pessoal: só o nome do evento e a mensagem técnica do erro.
  console.error(JSON.stringify({ evento, ...(e === undefined ? {} : { erro: e instanceof Error ? e.message : String(e) }) }));
}

const medicoDe = (env: Env) => env.PROFISSIONAL_TRATAMENTO || "o médico";
const naoEncontrado = () => new Response("Não encontrado.", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
const metodoErrado = (permitidos: string) =>
  Response.json({ erro: "Pedido inválido." }, { status: 405, headers: { allow: permitidos, "cache-control": "no-store" } });

/** `caminho` já vem sem a base. Só rotas do paciente; nada do médico responde aqui. */
export async function rotearPaciente(request: Request, env: Env, ctx: ContextoPaciente, caminho: string): Promise<Response> {
  const m = request.method.toUpperCase();
  const leitura = m === "GET" || m === "HEAD";
  try {
    if (caminho === "/api/sala") {
      if (m !== "GET") return metodoErrado("GET");
      return Response.json(await situacao(env, ctx), { headers: { "cache-control": "no-store" } });
    }
    if (caminho === "/api/entrar") {
      if (m !== "POST") return metodoErrado("POST");
      if (!mesmaOrigem(request)) return Response.json({ erro: "Pedido de outra origem." }, { status: 403 });
      return Response.json(await entrar(env, ctx), { headers: { "cache-control": "no-store" } });
    }
    if (caminho === "/api/na-sala") {
      if (m !== "POST") return metodoErrado("POST");
      if (!mesmaOrigem(request)) return Response.json({ erro: "Pedido de outra origem." }, { status: 403 });
      return Response.json(await naSala(request, env, ctx), { headers: { "cache-control": "no-store" } });
    }
    if (caminho === "/") {
      if (!leitura) return metodoErrado("GET, HEAD");
      return await pagina(request, env, ctx);
    }
    if (caminho === "/icone.svg" || ESTATICOS.has(caminho) || FILETE_RE.test(caminho)) {
      if (!leitura) return metodoErrado("GET, HEAD");
      if (caminho.split("/").some((s) => s === "." || s === "..")) return naoEncontrado();
      return await estatico(request, env, caminho);
    }
    return naoEncontrado();
  } catch (e) {
    return respostaDeErro(e);
  }
}

// ---------- Página e estáticos ----------

/** Busca no ASSETS e segue um redirecionamento interno (o ASSETS tira o ".html" do endereço). */
async function doAssets(env: Env, request: Request, caminho: string): Promise<Response> {
  const origem = new URL(request.url).origin;
  const h = new Headers();
  for (const k of ["if-none-match", "if-modified-since", "range", "accept-encoding"]) {
    const v = request.headers.get(k);
    if (v) h.set(k, v);
  }
  const metodo = request.method.toUpperCase() === "HEAD" ? "HEAD" : "GET";
  let r = await env.ASSETS.fetch(new Request(new URL(caminho, origem), { method: metodo, headers: h }));
  const destino = r.headers.get("location");
  if (r.status >= 300 && r.status < 400 && r.status !== 304 && destino) {
    const u = new URL(destino, origem);
    if (u.origin !== origem) return naoEncontrado();
    r = await env.ASSETS.fetch(new Request(u, { method: metodo, headers: h }));
  }
  return r;
}

async function pagina(request: Request, env: Env, ctx: ContextoPaciente): Promise<Response> {
  const r = await doAssets(env, request, "/paciente.html");
  if (!r.ok) {
    log("paciente_pagina_sem_html", `status ${r.status}`);
    return new Response("A página não carregou. Tente de novo.", { status: 500, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  const attr = (s: string) => s.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
  const profissional = attr(JSON.stringify({ tratamento: env.PROFISSIONAL_TRATAMENTO, iniciais: env.PROFISSIONAL_INICIAIS }));
  const html = (await r.text()).replaceAll("__BASE__", attr(`${ctx.base}/`)).replaceAll("__PROFISSIONAL__", profissional);
  const headers = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" };
  return new Response(request.method.toUpperCase() === "HEAD" ? null : html, { headers });
}

async function estatico(request: Request, env: Env, caminho: string): Promise<Response> {
  if (caminho === "/icone.svg") {
    const previa = arquivoPrevia("/icone.svg", request.method.toUpperCase());
    if (previa) return previa;
  }
  const r = await doAssets(env, request, caminho);
  if (r.status === 404) return naoEncontrado();
  return r;
}

// ---------- Sala ----------

async function salaFixa(env: Env, userId: string): Promise<string | null> {
  const sala = await clientes(env).room(userId);
  const id = sala?.meetingId;
  if (!id) return null;
  if (typeof id !== "string" || !ID_RE.test(id)) {
    log("paciente_sala_invalida");
    return null;
  }
  return id;
}

async function acessoDa(env: Env, meetingId: string): Promise<AcessoSala | null> {
  try {
    return lerAcesso(await agendaAcesso(env).meetingAccess(meetingId));
  } catch (e) {
    log("paciente_acesso_falhou", e);
    return null;
  }
}

async function situacao(env: Env, ctx: ContextoPaciente): Promise<RespostaSala> {
  const medico = medicoDe(env);
  let meetingId: string | null;
  try {
    meetingId = await salaFixa(env, ctx.userId);
  } catch (e) {
    log("paciente_sala_falhou", e);
    return verificando(medico);
  }
  if (!meetingId) return semConsulta(medico);
  return respostaDaSala(await acessoDa(env, meetingId), { medico, fuso: env.TIMEZONE || "America/Sao_Paulo" });
}

async function entrar(env: Env, ctx: ContextoPaciente): Promise<RespostaEntrar> {
  const medico = medicoDe(env);
  let meetingId: string | null;
  try {
    meetingId = await salaFixa(env, ctx.userId);
  } catch (e) {
    log("paciente_sala_falhou", e);
    const sala = verificando(medico);
    throw new Falha(503, sala.mensagem, sala.estado, { sala });
  }
  if (!meetingId) {
    const sala = semConsulta(medico);
    throw new Falha(409, sala.mensagem, sala.estado, { sala });
  }

  // Confere de novo: entre a tela e o clique a situação pode ter mudado.
  const acesso = await acessoDa(env, meetingId);
  const sala = respostaDaSala(acesso, { medico, fuso: env.TIMEZONE || "America/Sao_Paulo" });
  if (sala.estado !== "pode_entrar" || !acesso) {
    throw new Falha(sala.estado === "verificando" ? 503 : 409, sala.mensagem, sala.estado, { sala });
  }

  let entrada: { token?: unknown; userId?: unknown } | null;
  try {
    entrada = await clientesEntrada(env).joinToken(meetingId);
  } catch (e) {
    log("paciente_entrada_falhou", e);
    throw new Falha(502, SEM_ENTRADA, "sem_entrada");
  }
  if (!entrada || typeof entrada.token !== "string" || !entrada.token) {
    log("paciente_entrada_vazia");
    throw new Falha(502, SEM_ENTRADA, "sem_entrada");
  }
  // O participante fixo é do próprio paciente (custom id = user_id). Sem userId, ou de outro, não entrega.
  if (entrada.userId !== ctx.userId) {
    log("paciente_entrada_de_outro");
    throw new Falha(502, SEM_ENTRADA, "sem_entrada");
  }

  // O dr-agenda guarda só a primeira entrada; falha aqui não impede a consulta.
  const consulta = acesso.appointment_id;
  if (consulta) {
    try {
      await agenda(env).registrarSessao(consulta, { patientJoinedAt: new Date().toISOString() });
    } catch (e) {
      log("paciente_registro_entrada_falhou", e);
    }
  }
  return { meetingId, authToken: entrada.token };
}

/**
 * O paciente entrou na sala: se a consulta dele está liberada, a gravação começa (ou segue, se o médico
 * já entrou). Só a sala fixa do próprio paciente; falha não tira ninguém da sala.
 */
async function naSala(request: Request, env: Env, ctx: ContextoPaciente): Promise<{ gravando: boolean }> {
  let corpo: unknown;
  try {
    corpo = await request.json();
  } catch {
    throw new Falha(400, "Pedido inválido.");
  }
  const rtkSessionId = (corpo as { rtkSessionId?: unknown } | null)?.rtkSessionId;
  if (typeof rtkSessionId !== "string" || !ID_RE.test(rtkSessionId)) throw new Falha(400, "Sessão da sala inválida.");
  const meetingId = await salaFixa(env, ctx.userId);
  if (!meetingId) return { gravando: false };
  const consulta = (await acessoDa(env, meetingId))?.appointment_id;
  if (!consulta) return { gravando: false };
  try {
    return await gravarAoEntrar(env, consulta, rtkSessionId);
  } catch (e) {
    log("paciente_gravacao_falhou", e);
    return { gravando: false };
  }
}
