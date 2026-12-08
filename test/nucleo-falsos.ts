/**
 * Bindings falsos para os testes do núcleo e da API (módulo B): agenda, sala, cadastro, wsm, as rotas
 * /api do wtm e o R2 da cópia. Em Node não há MD5 no crypto.subtle: `md5NoNode()` põe o do node:crypto.
 */
import { vi } from "vitest";
import type { Env } from "../src/env";
import type { ClienteLinha, ClientesRpc, ConsultaAgenda } from "../src/servicos";

type Hash = { update(b: Uint8Array): Hash; digest(f: "hex"): string };
type NodeCrypto = { createHash(alg: string): Hash };
const nodeCrypto = (await import("node:" + "crypto")) as unknown as NodeCrypto;

export function md5(dados: ArrayBuffer | Uint8Array): string {
  return nodeCrypto.createHash("md5").update(dados instanceof Uint8Array ? dados : new Uint8Array(dados)).digest("hex");
}

/** crypto.subtle.digest("MD5") como nos Workers. */
export function md5NoNode(): void {
  const original = crypto.subtle.digest.bind(crypto.subtle);
  vi.spyOn(crypto.subtle, "digest").mockImplementation((async (alg: string | { name: string }, dados: ArrayBuffer | ArrayBufferView) => {
    const nome = typeof alg === "string" ? alg : alg.name;
    if (nome.toUpperCase() === "MD5") {
      const bytes = dados instanceof ArrayBuffer ? new Uint8Array(dados) : new Uint8Array(dados.buffer, dados.byteOffset, dados.byteLength);
      const hex = md5(bytes);
      return new Uint8Array(hex.match(/../g)!.map((h) => parseInt(h, 16))).buffer;
    }
    return original(alg, dados);
  }) as typeof crypto.subtle.digest);
}

/** R2 em memória: head, put, list (com prefixo), get. */
export class R2Falso {
  objetos = new Map<string, { dados: Uint8Array; etag: string; customMetadata?: Record<string, string> }>();

  async head(chave: string) {
    const o = this.objetos.get(chave);
    return o ? { key: chave, etag: o.etag, httpEtag: `"${o.etag}"`, size: o.dados.byteLength } : null;
  }

  async get(chave: string) {
    const o = this.objetos.get(chave);
    return o ? { key: chave, etag: o.etag, arrayBuffer: async () => o.dados.slice().buffer } : null;
  }

  /** Antes de gravar (para simular outro envio chegando no meio). */
  antesDoPut?: (chave: string) => Promise<void>;

  async put(
    chave: string,
    valor: ArrayBuffer | Uint8Array | string,
    op?: { customMetadata?: Record<string, string>; onlyIf?: { etagDoesNotMatch?: string } },
  ) {
    await this.antesDoPut?.(chave);
    // onlyIf etagDoesNotMatch "*": só grava se não existir (como no R2).
    if (op?.onlyIf?.etagDoesNotMatch === "*" && this.objetos.has(chave)) return null;
    const dados = typeof valor === "string" ? new TextEncoder().encode(valor) : valor instanceof Uint8Array ? valor : new Uint8Array(valor);
    const etag = md5(dados);
    this.objetos.set(chave, { dados, etag, ...(op?.customMetadata ? { customMetadata: op.customMetadata } : {}) });
    return { key: chave, etag };
  }

  async list(op: { prefix?: string } = {}) {
    const objects = [...this.objetos.keys()].filter((k) => k.startsWith(op.prefix ?? "")).map((key) => ({ key }));
    return { objects, truncated: false, delimitedPrefixes: [] };
  }
}

export interface LinhaWtm {
  id: string;
  patient_slug: string;
  patient_name?: string | null;
  consulta: string | null;
  status: string;
  wsm_run_id?: string | null;
  error?: string | null;
  created_at: string;
  completed_at?: string | null;
}

export interface EstadoWtm {
  transcricoes: LinhaWtm[];
  textos: Record<string, string>;
  falhar: boolean;
  plano: { status: number; corpo: unknown };
  envio: { status: number; recebidos: Array<{ url: string; headers: Record<string, string>; bytes: number }> };
}

export function consulta(over: Partial<ConsultaAgenda> = {}): ConsultaAgenda {
  return {
    id: "cons-000001",
    title: "Consulta",
    person_name: "Maria Aparecida Souza",
    starts_at: "2026-12-06T14:00:00.000Z",
    ends_at: "2026-12-06T14:50:00.000Z",
    status: "confirmed",
    modality: "online",
    visit_kind: "retorno",
    meeting_id: "meet-000001",
    join_url: "https://tele.exemplo/sala/meet-000001",
    user_id: "user-000001",
    session_opened_at: null,
    session_closed_at: null,
    rtk_session_id: null,
    recording_id: null,
    patient_joined_at: null,
    ...over,
  };
}

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });

async function contarBytes(corpo: unknown): Promise<number> {
  if (!corpo) return 0;
  if (corpo instanceof ReadableStream) {
    let n = 0;
    const leitor = corpo.getReader();
    for (;;) {
      const { done, value } = await leitor.read();
      if (done) return n;
      n += (value as Uint8Array).byteLength;
    }
  }
  if (typeof corpo === "string") return new TextEncoder().encode(corpo).byteLength;
  if (corpo instanceof ArrayBuffer) return corpo.byteLength;
  if (corpo instanceof Uint8Array) return corpo.byteLength;
  return 0;
}

export function criarEnv(vars: Partial<Record<"TRANSCRICAO_AGENTES" | "PRESET_VOZ" | "PRESET_VIDEO" | "COPIA_MINUTOS", string>> = {}) {
  const AGENDA = {
    getAppointment: vi.fn(async (_id: string): Promise<ConsultaAgenda | null> => consulta()),
    listAppointments: vi.fn(async (_o?: { from?: string; to?: string }): Promise<ConsultaAgenda[]> => []),
    listClientes: vi.fn(async () => []),
    abrirConsulta: vi.fn(async (_i: unknown): Promise<ConsultaAgenda> => consulta({ session_opened_at: "2026-12-06T13:55:00.000Z" })),
    registrarSessao: vi.fn(async (id: string, _d: unknown) => consulta({ id })),
    encerrarConsulta: vi.fn(async (id: string) => consulta({ id, session_closed_at: "2026-12-06T15:00:00.000Z" })),
    consultaDaSessao: vi.fn(async () => null),
  };
  const TELE = {
    configurarSala: vi.fn(async (_m: string) => ({ ok: true as const })),
    entrarComoMedico: vi.fn(async (meetingId: string) => ({ meetingId, authToken: "token-medico", preset: "Monochro" })),
    iniciarGravacao: vi.fn(async (_m: string) => ({ recordingId: "rec-000001", status: "RECORDING", jaAtiva: false })),
    encerrarSessao: vi.fn(async (_m: string, _r?: string | null) => ({ gravacaoParada: true, recordingId: "rec-000001" })),
    createInternalMeeting: vi.fn(async (_i?: unknown): Promise<{ meetingId?: string; joinUrl?: string; error?: string }> => ({ meetingId: "avulsa-000001", joinUrl: "https://tele.exemplo/sala/avulsa-000001" })),
  };
  const CLIENTES = {
    get: vi.fn(async (userId: string): Promise<ClienteLinha | null> => ({ user_id: userId, slug: "maria-aparecida-souza", nome: "Maria Aparecida Souza", email: "", whatsapp: "", meeting_id: "meet-000001" })),
    byMeeting: vi.fn(async (_m: string) => null as { userId: string; nome: string; slug: string } | null),
    porSlug: vi.fn(async (slug: string): Promise<Awaited<ReturnType<ClientesRpc["porSlug"]>>> => ({ userId: "user-x", slug, nome: `Nome de ${slug}`, email: "", whatsapp: "", fichaPreenchida: true, meetingId: null })),
    room: vi.fn(async (_u: string) => ({ meetingId: "meet-000001", joinUrl: "https://tele.exemplo/sala/fixa" })),
    search: vi.fn(async (_q: string) => [{ userId: "user-000001", slug: "maria-aparecida-souza", nome: "Maria Aparecida Souza", email: "", whatsapp: "", cpf: "", meetingId: null }]),
    sessaoEncerrada: vi.fn(async (_i: { appointmentId: string }) => ({ instanceId: "sessao-x", criada: true })),
    recall: vi.fn(async () => ""),
  };
  const WSM = {
    start: vi.fn(async (i: { patientId: string }) => ({ runId: "wsm_novo", patientId: i.patientId, status: "queued", error: null })),
    status: vi.fn(async (i: { patientId: string; runId: string }) => ({ runId: i.runId, patientId: i.patientId, status: "running", error: null })),
    result: vi.fn(async (_i: { patientId: string; runId: string }): Promise<unknown> => ({ ready: false })),
    listRuns: vi.fn(async (_i: { patientId: string }): Promise<unknown[]> => []),
    consult: vi.fn(),
  };
  const wtm: EstadoWtm = {
    transcricoes: [],
    textos: {},
    falhar: false,
    plano: { status: 200, corpo: { plan: {} } },
    envio: { status: 202, recebidos: [] },
  };
  const WTM_HTTP = {
    fetch: vi.fn(async (entrada: string, init?: RequestInit): Promise<Response> => {
      if (wtm.falhar) throw new Error("wtm fora do ar");
      const url = new URL(entrada);
      const metodo = init?.method ?? "GET";
      if (url.pathname === "/api/transcriptions" && metodo === "GET") {
        const p = url.searchParams.get("patient");
        const limite = Number(url.searchParams.get("limit") ?? 50);
        const lista = wtm.transcricoes.filter((t) => !p || t.patient_slug === p).slice(0, limite);
        return json({ transcriptions: lista });
      }
      const texto = /^\/api\/transcriptions\/([^/]+)\/text$/.exec(url.pathname);
      if (texto && metodo === "GET") {
        const t = wtm.textos[decodeURIComponent(texto[1]!)];
        return t === undefined ? json({ error: "not ready" }, 409) : new Response(t);
      }
      if (url.pathname === "/api/intake/plan" && metodo === "POST") return json(wtm.plano.corpo, wtm.plano.status);
      if (url.pathname.startsWith("/api/audio/") && metodo === "PUT") {
        const headers: Record<string, string> = {};
        new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
        wtm.envio.recebidos.push({ url: entrada, headers, bytes: await contarBytes(init?.body) });
        return json({ ok: true }, wtm.envio.status);
      }
      return json({ error: "not found" }, 404);
    }),
  };
  const COPIA = new R2Falso();
  const env = {
    AGENDA,
    TELE,
    CLIENTES,
    WSM,
    WTM_HTTP,
    WTM: {},
    COPIA,
    BUCKET: new R2Falso(),
    AmbiAgent: {},
    SalaAgent: {},
    TIMEZONE: "America/Sao_Paulo",
    PROFISSIONAL: "dr-gustavo",
    PROFISSIONAL_NOME: "Dr. Gustavo Mendes e Silva",
    CLOUDFLARE_ACCOUNT_ID: "conta",
    RTK_APP_ID: "app",
    PRESET_MEDICO: "Monochro",
    PRESET_PACIENTE: "Monochro_patient",
    PRESET_VOZ: vars.PRESET_VOZ ?? "Ambiance_voz",
    PRESET_VIDEO: vars.PRESET_VIDEO ?? "Ambiance_video",
    PRESET_AGENTE: "Ambiance_agente",
    TRANSCRICAO_AGENTES: vars.TRANSCRICAO_AGENTES ?? "desligada",
    COPIA_MINUTOS: vars.COPIA_MINUTOS ?? "5",
    AI_GATEWAY: "voither",
    MODELO_AGENTE: "m",
    MODELO_RAPIDO: "m",
    MODELO_FALA: "m",
  } as unknown as Env;
  return { env, AGENDA, TELE, CLIENTES, WSM, WTM_HTTP, COPIA, wtm };
}

/** Agentes falsos (para vi.mock("../src/agentes/acesso")). */
export function agentesFalsos() {
  const ambiAgente = {
    conversar: vi.fn(async (_p: unknown) => ({ texto: "Pronto.", acoes: [] })),
    ouvir: vi.fn(async (_a: ArrayBuffer, _m: string, _c?: unknown) => ({ texto: "Pronto.", acoes: [], ouvido: "oi" })),
    sugestoes: vi.fn(async () => [{ id: "s1", titulo: "Abrir a consulta", detalhe: "Às 11:00.", acao: { tipo: "ir_para_consultas" } }]),
    acompanhar: vi.fn(async (_id: string) => undefined),
    falaAoVivo: vi.fn(),
    perguntar: vi.fn(),
    comando: vi.fn(async (c: { acao: string }, _o?: string) => ({ ok: true, texto: c.acao === "liberar" ? "Liberei." : "Encerrei.", consulta: undefined as unknown })),
    a2aGuardar: vi.fn(async (_t: unknown) => undefined),
    a2aLer: vi.fn(async (_id: string): Promise<unknown> => null),
  };
  const salaAgente = {
    ligar: vi.fn(async (_e: unknown) => ({ ligado: true })),
    desligar: vi.fn(async () => undefined),
    falas: vi.fn(async () => []),
  };
  return { ambiAgente, salaAgente };
}
