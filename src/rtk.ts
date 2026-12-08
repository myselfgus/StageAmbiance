/**
 * Cliente da API REST do RealtimeKit (app da sala do consultório).
 *
 * Base: https://api.cloudflare.com/client/v4/accounts/{CLOUDFLARE_ACCOUNT_ID}/realtime/kit/{RTK_APP_ID}
 * Autenticação: de preferência Authorization: Bearer com o segredo CLOUDFLARE_API_TOKEN (o ideal é um
 * token só com permissão do Realtime); sem ele, X-Auth-Email / X-Auth-Key (CLOUDFLARE_API_EMAIL /
 * CLOUDFLARE_API_KEY), como o dr-teleconsulta. Endpoints conferidos na referência da API (rest-api/meetings.md, presets.md,
 * active-session.md, sessions.md da skill cloudflare-realtimekit, snapshot 06/12/2026).
 *
 * Erros viram Error com o status e uma mensagem curta da API. Nunca põe segredo nem token na mensagem.
 */
import type { Env } from "./env";

const API = "https://api.cloudflare.com/client/v4/accounts";
const TEMPO_MS = 10_000;
const CACHE_PRESET_MS = 10 * 60_000;

/** Erro da API do RealtimeKit (status 0 = sem resposta). */
export class ErroRtk extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ErroRtk";
  }
}

type Metodo = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

function base(env: Env): string {
  if (!env.CLOUDFLARE_ACCOUNT_ID || !env.RTK_APP_ID) {
    throw new Error("RealtimeKit: faltam CLOUDFLARE_ACCOUNT_ID ou RTK_APP_ID na configuração.");
  }
  return `${API}/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/realtime/kit/${encodeURIComponent(env.RTK_APP_ID)}`;
}

function cabecalhos(env: Env, comCorpo: boolean): Record<string, string> {
  const h: Record<string, string> = { Accept: "application/json" };
  const token = env.CLOUDFLARE_API_TOKEN?.trim();
  const email = env.CLOUDFLARE_API_EMAIL?.trim();
  const chave = env.CLOUDFLARE_API_KEY?.trim();
  // Token de escopo menor primeiro; a chave global da conta só como alternativa.
  if (token) h.Authorization = `Bearer ${token}`;
  else if (email && chave) {
    h["X-Auth-Email"] = email;
    h["X-Auth-Key"] = chave;
  } else {
    throw new Error("RealtimeKit: falta o segredo CLOUDFLARE_API_TOKEN (ou CLOUDFLARE_API_EMAIL e CLOUDFLARE_API_KEY).");
  }
  if (comCorpo) h["Content-Type"] = "application/json";
  return h;
}

/** Mensagem curta do corpo de erro: `error.message` (RealtimeKit) ou `errors[0].message` (Cloudflare v4). */
function mensagemDeErro(corpo: unknown): string {
  const o = corpo && typeof corpo === "object" ? (corpo as Record<string, unknown>) : null;
  if (!o) return "";
  const e = o.error;
  if (e && typeof e === "object" && typeof (e as Record<string, unknown>).message === "string") {
    return (e as Record<string, string>).message ?? "";
  }
  if (typeof e === "string") return e;
  const lista = o.errors;
  if (Array.isArray(lista) && lista[0] && typeof lista[0] === "object") {
    const m = (lista[0] as Record<string, unknown>).message;
    if (typeof m === "string") return m;
  }
  return "";
}

function curta(s: string): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > 160 ? t.slice(0, 157) + "..." : t;
}

interface Resposta {
  status: number;
  corpo: unknown;
}

/** Faz o pedido. Lança ErroRtk em status fora de 2xx, salvo os que `aceitar` lista. */
async function pedir(env: Env, metodo: Metodo, caminho: string, corpo?: unknown, aceitar: number[] = []): Promise<Resposta> {
  const url = base(env) + caminho;
  const init: RequestInit = {
    method: metodo,
    headers: cabecalhos(env, corpo !== undefined),
    signal: AbortSignal.timeout(TEMPO_MS),
  };
  if (corpo !== undefined) init.body = JSON.stringify(corpo);
  const rotulo = `RealtimeKit ${metodo} ${caminho.split("?")[0]}`;

  let r: Response;
  try {
    r = await fetch(url, init);
  } catch (e) {
    const nome = e instanceof Error ? e.name : "";
    if (nome === "TimeoutError" || nome === "AbortError") throw new ErroRtk(`${rotulo}: sem resposta em ${TEMPO_MS / 1000} s.`, 0);
    throw new ErroRtk(`${rotulo}: falha de rede.`, 0);
  }
  const texto = await r.text();
  let json: unknown = null;
  if (texto) {
    try {
      json = JSON.parse(texto);
    } catch {
      json = null;
    }
  }
  if (!r.ok && !aceitar.includes(r.status)) {
    const msg = curta(mensagemDeErro(json) || (json === null ? texto : "") || r.statusText || "erro");
    throw new ErroRtk(`${rotulo} → ${r.status}: ${msg}`, r.status);
  }
  return { status: r.status, corpo: json };
}

function dados(corpo: unknown): Record<string, unknown> | null {
  const d = corpo && typeof corpo === "object" ? (corpo as Record<string, unknown>).data : null;
  return d && typeof d === "object" && !Array.isArray(d) ? (d as Record<string, unknown>) : null;
}

function texto(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

function idSeguro(nome: string, v: string): string {
  if (typeof v !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(v)) throw new Error(`RealtimeKit: ${nome} inválido.`);
  return encodeURIComponent(v);
}

// ---------- participantes ----------

/**
 * Add a participant: POST /meetings/{meeting_id}/participants com
 * { name, preset_name, custom_participant_id } → data.id, data.token (token vale 100 dias).
 */
export async function adicionarParticipante(
  env: Env,
  meetingId: string,
  p: { nome: string; preset: string; customId: string },
): Promise<{ id: string; token: string }> {
  if (!p?.preset || !p.customId) throw new Error("RealtimeKit: preset e customId são obrigatórios.");
  const r = await pedir(env, "POST", `/meetings/${idSeguro("meetingId", meetingId)}/participants`, {
    name: p.nome,
    preset_name: p.preset,
    custom_participant_id: p.customId,
  });
  const d = dados(r.corpo);
  const id = texto(d?.id);
  const token = texto(d?.token);
  if (!id || !token) throw new ErroRtk("RealtimeKit: participante criado sem id ou token na resposta.", r.status);
  return { id, token };
}

/** Delete a participant: revoga todos os tokens na hora. Participante que já não existe conta como apagado. */
export async function apagarParticipante(env: Env, meetingId: string, participantId: string): Promise<void> {
  await pedir(env, "DELETE", `/meetings/${idSeguro("meetingId", meetingId)}/participants/${idSeguro("participantId", participantId)}`, undefined, [404]);
}

/** Refresh participant's authentication token (não invalida os anteriores). */
export async function renovarToken(env: Env, meetingId: string, participantId: string): Promise<string> {
  const r = await pedir(env, "POST", `/meetings/${idSeguro("meetingId", meetingId)}/participants/${idSeguro("participantId", participantId)}/token`, {});
  const token = texto(dados(r.corpo)?.token);
  if (!token) throw new ErroRtk("RealtimeKit: token renovado sem token na resposta.", r.status);
  return token;
}

/** Fetch a participant's detail: preset e custom id de quem fala (a fala não traz o preset). */
export async function participanteDaSala(
  env: Env,
  meetingId: string,
  participantId: string,
): Promise<{ id: string; customId: string | null; preset: string | null; nome: string | null } | null> {
  const r = await pedir(env, "GET", `/meetings/${idSeguro("meetingId", meetingId)}/participants/${idSeguro("participantId", participantId)}`, undefined, [404]);
  if (r.status === 404) return null;
  const d = dados(r.corpo);
  const id = texto(d?.id);
  if (!id) return null;
  return { id, customId: texto(d?.custom_participant_id), preset: texto(d?.preset_name), nome: texto(d?.name) };
}

// ---------- presets ----------

const cachePresets = new Map<string, { existe: boolean; ate: number }>();

/** Para os testes. */
export function limparCachePresets(): void {
  cachePresets.clear();
}

/**
 * Fetch all presets com `search` (busca por nome); confere o nome exato. Guarda a resposta por
 * 10 min neste isolate (sim ou não).
 */
export async function presetExiste(env: Env, nome: string): Promise<boolean> {
  if (!nome) return false;
  const chave = `${env.RTK_APP_ID}|${nome}`;
  const agora = Date.now();
  const c = cachePresets.get(chave);
  if (c && c.ate > agora) return c.existe;

  const q = new URLSearchParams({ search: nome, per_page: "100", page_no: "1" });
  const r = await pedir(env, "GET", `/presets?${q.toString()}`);
  const lista = r.corpo && typeof r.corpo === "object" ? (r.corpo as Record<string, unknown>).data : null;
  const existe = Array.isArray(lista) && lista.some((p) => p && typeof p === "object" && (p as Record<string, unknown>).name === nome);
  cachePresets.set(chave, { existe, ate: agora + CACHE_PRESET_MS });
  return existe;
}

// ---------- sessão ----------

export interface SessaoAtiva {
  id: string;
  status: string;
  participantesAoVivo: number | null;
  iniciadaEm: string | null;
}

/** Fetch details of an active session: null quando a sala não tem sessão agora (404). */
export async function sessaoAtiva(env: Env, meetingId: string): Promise<SessaoAtiva | null> {
  const r = await pedir(env, "GET", `/meetings/${idSeguro("meetingId", meetingId)}/active-session`, undefined, [404]);
  if (r.status === 404) return null;
  const d = dados(r.corpo);
  const id = texto(d?.id);
  if (!id) return null;
  return {
    id,
    status: texto(d?.status) ?? "",
    participantesAoVivo: typeof d?.live_participants === "number" ? d.live_participants : null,
    iniciadaEm: texto(d?.started_at),
  };
}

/** Fetch participants list of a session: custom id, preset e saída de cada um (até 200). */
export async function participantesDaSessao(
  env: Env,
  sessionId: string,
): Promise<Array<{ customId: string | null; preset: string | null; entrouEm: string | null; saiuEm: string | null }>> {
  const q = new URLSearchParams({ per_page: "200", page_no: "1" });
  const r = await pedir(env, "GET", `/sessions/${idSeguro("sessionId", sessionId)}/participants?${q.toString()}`);
  const d = dados(r.corpo);
  const lista = Array.isArray(d?.participants) ? (d.participants as unknown[]) : [];
  return lista
    .filter((p): p is Record<string, unknown> => !!p && typeof p === "object")
    .map((p) => ({
      customId: texto(p.custom_participant_id),
      preset: texto(p.preset_name),
      entrouEm: texto(p.joined_at),
      saiuEm: texto(p.left_at),
    }));
}
