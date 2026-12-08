/**
 * Lógica pura do SalaAgent (sem "agents" nem "cloudflare:workers"), para testar em Node.
 *
 * Fonte de cada regra: documentação do Agent Participant do RealtimeKit
 *   - agents/get-started.md: URL, subprotocolo, requests (connection.get, connection.ping),
 *     tabela de códigos de fechamento, erros do upgrade, graça de 5 s, ping a cada 20 s.
 *   - agents/events.md: envelope { category, name, data }, session.*, participant.*,
 *     transcript.received (is_final; parciais não têm id de segmento; guardar só finais).
 * Papéis: mesma regra do SessaoWorkflow do dr-clientes (docs/integracoes.md): médico = custom id
 * `host-*` ou preset do médico; paciente = custom id igual ao user_id do paciente, ou preset do paciente.
 */
import type { FalaAoVivo } from "./acesso";

export type Papel = FalaAoVivo["papel"];
export type TipoAgente = "profissional" | "paciente";

export const URL_AGENTE = "https://api.realtime.cloudflare.com/agent-ws/v1";
export const SUBPROTOCOLO = "realtimekit.v1";
/** O agente do profissional ouve as falas e as entradas; o do paciente, só as entradas. */
export const ASSINATURAS: Record<TipoAgente, string> = {
  profissional: "transcript,participant",
  paciente: "participant",
};
export const NOME_AGENTE: Record<TipoAgente, string> = {
  profissional: "Agente do profissional",
  paciente: "Agente do paciente",
};
export const PREFIXO_AGENTE = "agente-";

export const ID_RE = /^[A-Za-z0-9_-]{6,80}$/;
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,139}$/;

/** `agente-prof-<8 hex>` ou `agente-pac-<8 hex>`: nunca `host-*` nem o user_id do paciente. */
export function novoCustomId(tipo: TipoAgente, bytes?: Uint8Array): string {
  const b = bytes ?? crypto.getRandomValues(new Uint8Array(4));
  const hex = Array.from(b.slice(0, 4), (x) => x.toString(16).padStart(2, "0")).join("");
  return `${PREFIXO_AGENTE}${tipo === "profissional" ? "prof" : "pac"}-${hex}`;
}

export function urlConexao(tipo: TipoAgente, connectionId?: string | null): string {
  const u = new URL(URL_AGENTE);
  u.searchParams.set("subscriptions", ASSINATURAS[tipo]);
  if (connectionId) u.searchParams.set("connection_id", connectionId);
  return u.toString();
}

/** Request do Agent WebSocket: { category: "request", request_id, name, data }. */
export function pedido(nome: "connection.get" | "connection.ping", requestId: string): string {
  return JSON.stringify({ category: "request", request_id: requestId, name: nome, data: {} });
}

// ---------- papéis ----------

export interface Pessoa {
  participantId?: string | null;
  customId?: string | null;
  preset?: string | null;
}

export interface RegrasPapel {
  /** PRESET_MEDICO, PRESET_VOZ e PRESET_VIDEO (presets só do médico). */
  presetsMedico: string[];
  presetPaciente: string;
  pacienteUserId: string | null;
}

/** "agente" = um dos nossos (não guarda fala). */
export function classificarPapel(p: Pessoa, r: RegrasPapel): Papel | "agente" {
  const custom = p.customId ?? "";
  if (custom.startsWith(PREFIXO_AGENTE)) return "agente";
  if (custom.startsWith("host-")) return "profissional";
  if (p.preset && r.presetsMedico.includes(p.preset)) return "profissional";
  if (r.pacienteUserId && custom === r.pacienteUserId) return "paciente";
  if (p.preset && p.preset === r.presetPaciente) return "paciente";
  return "outro";
}

/** Só o custom id já decide? (sem precisar do preset, que a fala não traz) */
export function papelSoPeloCustomId(customId: string | null | undefined, pacienteUserId: string | null): Papel | "agente" | null {
  const c = customId ?? "";
  if (c.startsWith(PREFIXO_AGENTE)) return "agente";
  if (c.startsWith("host-")) return "profissional";
  if (pacienteUserId && c === pacienteUserId) return "paciente";
  return null;
}

// ---------- quadros recebidos ----------

export interface Falante {
  peerId: string | null;
  participantId: string | null;
  customId: string | null;
  nome: string;
}

export interface FalaFinal {
  texto: string;
  /** ISO, quando a fala terminou (ended_at) ou, sem ele, quando o servidor recebeu (started_at). */
  inicio: string | null;
  fim: string | null;
  confianca: number | null;
  falante: Falante;
}

export type Quadro =
  | { tipo: "sessao_iniciada"; sessaoId: string | null }
  | { tipo: "sessao_encerrada"; sessaoId: string | null; motivo: string }
  | { tipo: "todos_removidos" }
  | { tipo: "entrou"; pessoa: Pessoa & { peerId: string | null; nome: string } }
  | { tipo: "saiu"; peerId: string | null }
  | { tipo: "fala"; fala: FalaFinal }
  | { tipo: "parcial" }
  | { tipo: "conexao"; requestId: string; connectionId: string }
  | { tipo: "resultado"; requestId: string; erro: string | null }
  | { tipo: "ignorar" };

function obj(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}
function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

/** Lê um quadro do WebSocket. Campos e nomes desconhecidos são ignorados (events.md). */
export function lerQuadro(bruto: unknown): Quadro {
  let q: Record<string, unknown> | null;
  try {
    q = obj(typeof bruto === "string" ? JSON.parse(bruto) : null);
  } catch {
    return { tipo: "ignorar" };
  }
  if (!q) return { tipo: "ignorar" };
  const data = obj(q.data);

  if (q.category === "result") {
    const requestId = str(q.request_id) ?? "";
    const erro = obj(q.error);
    if (erro) return { tipo: "resultado", requestId, erro: str(erro.code) ?? "ERRO" };
    const conn = obj(data?.connection);
    const id = str(conn?.id);
    if (id) return { tipo: "conexao", requestId, connectionId: id };
    return { tipo: "resultado", requestId, erro: null };
  }
  if (q.category !== "message") return { tipo: "ignorar" };

  switch (q.name) {
    case "session.started":
      return { tipo: "sessao_iniciada", sessaoId: str(obj(data?.session)?.id) };
    case "session.ended":
      return { tipo: "sessao_encerrada", sessaoId: str(obj(data?.session)?.id), motivo: str(data?.reason) ?? "all_participants_left" };
    case "participant.kick_all":
      return { tipo: "todos_removidos" };
    case "participant.join": {
      const p = obj(data?.participant);
      if (!p) return { tipo: "ignorar" };
      return {
        tipo: "entrou",
        pessoa: {
          peerId: str(p.peer_id),
          participantId: str(p.participant_id),
          customId: str(p.custom_participant_id),
          preset: str(p.preset_name),
          nome: str(p.display_name) ?? "",
        },
      };
    }
    case "participant.leave":
      return { tipo: "saiu", peerId: str(obj(data?.participant)?.peer_id) };
    case "transcript.received": {
      if (!data) return { tipo: "ignorar" };
      if (data.is_final !== true) return { tipo: "parcial" };
      const texto = typeof data.text === "string" ? data.text.trim() : "";
      if (!texto) return { tipo: "ignorar" };
      const s = obj(data.speaker);
      return {
        tipo: "fala",
        fala: {
          texto,
          inicio: str(data.started_at),
          fim: str(data.ended_at),
          confianca: typeof data.confidence === "number" ? data.confidence : null,
          falante: {
            peerId: str(s?.peer_id),
            participantId: str(s?.participant_id),
            customId: str(s?.custom_participant_id),
            nome: str(s?.display_name) ?? "",
          },
        },
      };
    }
    default:
      return { tipo: "ignorar" };
  }
}

/** Momento da fala em ms: fim da fala; sem ele, quando o servidor recebeu; sem os dois, agora. */
export function momentoDaFala(f: FalaFinal, agora: number): number {
  for (const iso of [f.fim, f.inicio]) {
    const t = iso ? Date.parse(iso) : NaN;
    if (Number.isFinite(t)) return t;
  }
  return agora;
}

/** Chave para descartar a mesma fala entregue duas vezes (entrega "at least once"). */
export function chaveFala(f: FalaFinal): string {
  const quem = f.falante.participantId ?? f.falante.peerId ?? f.falante.customId ?? "?";
  return `${quem}|${f.inicio ?? ""}|${f.fim ?? ""}|${hash32(f.texto)}`;
}

function hash32(s: string): string {
  // FNV-1a: só para chave de repetição, não é segurança.
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

// ---------- fechamento e reconexão ----------

/**
 * O que fazer quando o WebSocket fecha (get-started.md, "Reconnect"):
 *   1000 session_ended → fim (nova conexão só para outra sessão; aqui não: o agente manteria a sala viva)
 *   1013 queue_overflow → nova conexão sem connection_id
 *   1013 upstream_lost → retomar com connection_id
 *   1013 upstream_unavailable → retomar com connection_id e espera crescente
 *   4403 upstream_rejected → parar (token ou participante com problema)
 *   4409 replaced → parar (outra conexão assumiu)
 *   outro (ex.: 1006 queda de rede) → retomar dentro da graça de 5 s
 */
export type AcaoFechamento = "fim" | "nova" | "retomar" | "retomar_com_espera" | "parar";

export function acaoAoFechar(codigo: number, motivo: string): AcaoFechamento {
  if (codigo === 1000) return "fim";
  if (codigo === 4409 || codigo === 4403) return "parar";
  if (codigo === 1013) {
    if (motivo === "queue_overflow") return "nova";
    if (motivo === "upstream_unavailable") return "retomar_com_espera";
    return "retomar";
  }
  if (motivo === "queue_overflow") return "nova";
  return "retomar";
}

/**
 * Upgrade recusado (get-started.md, "Errors"): 404 CONNECTION_NOT_FOUND → nova sem connection_id;
 * 5xx → tentar de novo; 400/401 e o resto → parar.
 */
export function acaoAoRecusarUpgrade(status: number): "nova" | "tentar" | "parar" {
  if (status === 404) return "nova";
  if (status >= 500 || status === 429) return "tentar";
  return "parar";
}

/** Segundos até a próxima tentativa: 1 s na primeira (dentro da graça de 5 s), depois dobra até 30 s. */
export function esperaReconexao(tentativas: number): number {
  return Math.min(30, 2 ** Math.max(0, tentativas));
}

// ---------- guardar no R2 ----------

export interface FalaGuardada extends FalaAoVivo {
  sessao: string | null;
  confianca: number | null;
}

export interface MetaSala {
  meetingId: string;
  consultaId: string;
  slug: string | null;
  sessao: string | null;
  inicio: number | null;
  fim: number;
}

/**
 * JSONL: primeira linha `{"tipo":"meta",...}`, depois uma linha `{"tipo":"fala",...}` por fala final,
 * em ordem. Só para os agentes; não é a transcrição da consulta.
 */
export function montarJsonl(meta: MetaSala, falas: FalaGuardada[]): string {
  const linhas = [
    JSON.stringify({
      tipo: "meta",
      meetingId: meta.meetingId,
      consultaId: meta.consultaId,
      slug: meta.slug,
      sessao: meta.sessao,
      inicio: meta.inicio === null ? null : new Date(meta.inicio).toISOString(),
      fim: new Date(meta.fim).toISOString(),
      falas: falas.length,
    }),
    ...falas.map((f) =>
      JSON.stringify({
        tipo: "fala",
        em: new Date(f.em).toISOString(),
        papel: f.papel,
        nome: f.nome,
        texto: f.texto,
        confianca: f.confianca,
        sessao: f.sessao,
      }),
    ),
  ];
  return linhas.join("\n") + "\n";
}

/** `ambiance-agentes/<consulta>/<sessão>.jsonl`; sem sessão, a data e hora de São Paulo. */
export function chaveArquivo(consultaId: string, sessao: string | null, agora: number, timezone: string, sufixo = 0): string {
  const nome = sessao && /^[A-Za-z0-9_-]{1,80}$/.test(sessao) ? sessao : dataHoraLocal(agora, timezone);
  return `ambiance-agentes/${consultaId}/${nome}${sufixo > 0 ? `-${sufixo + 1}` : ""}.jsonl`;
}

function dataHoraLocal(ms: number, timezone: string): string {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(ms));
  const v = (t: string) => partes.find((p) => p.type === t)?.value ?? "00";
  return `${v("year")}-${v("month")}-${v("day")}T${v("hour")}-${v("minute")}-${v("second")}`;
}

// ---------- vigia ----------

export interface ParticipanteDaSessao {
  customId: string | null;
  preset?: string | null;
  saiuEm: string | null;
}

/**
 * Médico e paciente ainda na sessão (sem `left_at`). Agentes, o gravador e qualquer outro
 * participante não contam: sozinhos, não seguram os agentes na sala.
 */
export function pessoasNaSessao(lista: ParticipanteDaSessao[], regras: RegrasPapel): number {
  return lista.filter((p) => {
    if (p.saiuEm) return false;
    const papel = classificarPapel({ customId: p.customId, preset: p.preset ?? null }, regras);
    return papel === "profissional" || papel === "paciente";
  }).length;
}
