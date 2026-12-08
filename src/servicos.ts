/**
 * Os outros workers, por service binding (RPC entre workers). Assinaturas conferidas no código de cada
 * um em 06/12/2026 (relatórios em docs/integracoes.md). Só o que o s-ambiance usa.
 *
 *   UAE       uae (default)                  login: fetch das páginas /entrar e RPC sessaoAmbiance
 *   AGENDA    dr-agenda / AgendaRPC          horários, abrir e encerrar a consulta, sessão da sala
 *   TELE      dr-teleconsulta / TeleconsultaRPC  sala do RealtimeKit: configurar, entrar, gravar, encerrar
 *   CLIENTES  dr-clientes / ClientesRPC      cadastro, sala fixa do paciente, fim da sessão (SessaoWorkflow)
 *   WTM       wtm / WtmRPC                   transcrição (um job pelo id; texto pronto)
 *   WTM_HTTP  wtm (fetch)                    /api do wtm: plano da pasta, envio do áudio, listas
 *   WSM       wsm / WsmRPC                   documentação (nota SOAP e derivados)
 *   DOCTOR    dr-doctor / DoctorRPC          ferramentas do DoctorAgent
 */
import type { Env } from "./env";

// ---------- dr-agenda ----------

export type SituacaoConsulta = "scheduled" | "confirmed" | "done" | "cancelled" | "no_show";

/** AppointmentDto do dr-agenda: só os campos usados aqui. */
export interface ConsultaAgenda {
  id: string;
  title: string;
  person_name: string;
  starts_at: string;
  ends_at: string;
  status: SituacaoConsulta;
  /** "online" | "presencial" */
  modality: string;
  visit_kind: string;
  meeting_id: string | null;
  join_url?: string | null;
  user_id?: string | null;
  session_opened_at: string | null;
  session_closed_at: string | null;
  rtk_session_id: string | null;
  recording_id: string | null;
  patient_joined_at: string | null;
  nao_realizada?: boolean;
}

export interface PacienteBusca {
  userId: string | null;
  slug: string;
  nome: string;
  email: string;
  whatsapp: string;
  cpf: string;
  meetingId: string | null;
}

export interface AgendaRpc {
  getAppointment(id: string): Promise<ConsultaAgenda | null>;
  listAppointments(opts?: { from?: string; to?: string }): Promise<ConsultaAgenda[]>;
  listClientes(q?: string): Promise<PacienteBusca[]>;
  /**
   * Por appointmentId abre (idempotente). Por userId cria uma consulta sem horário e abre. Com o horário
   * pode vir o paciente (liga o horário sem paciente a ele) ou uma sala avulsa (meetingId e joinUrl).
   */
  abrirConsulta(
    input: { appointmentId: string; userId?: string; meetingId?: string; joinUrl?: string } | { userId: string },
  ): Promise<ConsultaAgenda>;
  registrarSessao(
    appointmentId: string,
    dados: { rtkSessionId?: string; recordingId?: string; patientJoinedAt?: string },
  ): Promise<ConsultaAgenda>;
  encerrarConsulta(appointmentId: string): Promise<ConsultaAgenda>;
  consultaDaSessao(chave: { rtkSessionId?: string; recordingId?: string }): Promise<ConsultaAgenda | null>;
}

// ---------- dr-teleconsulta ----------

export interface TeleRpc {
  configurarSala(meetingId: string): Promise<{ ok: true }>;
  /** Participante novo "Dr. Gustavo Mendes e Silva", preset Monochro, custom id host-<slug>-<rand>. */
  entrarComoMedico(meetingId: string): Promise<{ meetingId: string; authToken: string; preset: string }>;
  /** Gravação só de áudio no R2 audiocalls/teleconsulta/. Reaproveita a ativa. */
  iniciarGravacao(meetingId: string): Promise<{ recordingId: string; status: string; jaAtiva: boolean }>;
  /** Para a gravação e tira todos da sala (kick-all). */
  encerrarSessao(meetingId: string, recordingId?: string | null): Promise<{ gravacaoParada: boolean; recordingId: string | null }>;
  /** Sala avulsa (sem paciente). Erro de negócio vem como { error }, não é lançado. */
  createInternalMeeting(input?: { title?: string; hostName?: string }): Promise<{ meetingId?: string; joinUrl?: string; error?: string }>;
}

// ---------- dr-clientes ----------

export interface ClienteLinha {
  user_id: string;
  slug: string;
  nome: string;
  email: string;
  whatsapp: string;
  meeting_id: string | null;
}

export interface ClientesRpc {
  get(userId: string): Promise<ClienteLinha | null>;
  byMeeting(meetingId: string): Promise<{ userId: string; nome: string; slug: string } | null>;
  porSlug(slug: string): Promise<{ userId: string; slug: string; nome: string; email: string; whatsapp: string; fichaPreenchida: boolean; meetingId: string | null } | null>;
  room(userId: string): Promise<{ meetingId: string; joinUrl: string } | null>;
  search(q: string): Promise<PacienteBusca[]>;
  /** Dispara o SessaoWorkflow (gravação/cópia → WTM → WSM). Idempotente por consulta. */
  sessaoEncerrada(input: { appointmentId: string }): Promise<{ instanceId: string; criada: boolean }>;
  /** Memória do paciente (Agent Memory do ClienteAgent). */
  recall(slug: string, query: string): Promise<string>;
}

// ---------- wtm ----------

export type EstadoJob = "queued" | "uploading" | "transcribing" | "persisting" | "completed" | "failed";

export interface TranscricaoJob {
  id: string;
  patient_slug: string;
  patient_name?: string | null;
  consulta: string | null;
  audio_key?: string | null;
  transcript_key?: string | null;
  transcript?: string | null;
  status: EstadoJob | string;
  wsm_run_id?: string | null;
  wsm_error?: string | null;
  error: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface WtmRpc {
  get(jobId: string, withTranscript?: boolean): Promise<TranscricaoJob | null>;
  transcribe(audioKey: string, options?: { force?: boolean; wsm?: boolean }): Promise<{ created: boolean; job: TranscricaoJob }>;
}

/** Endereço interno das rotas /api do wtm (o host não importa no service binding). */
export const WTM_BASE = "https://wtm.internal";

// ---------- wsm ----------

export interface WsmStatus {
  runId: string;
  patientId: string;
  session?: string;
  status: string;
  error: string | null;
  sourceKey?: string;
}

export interface WsmDocumento {
  /** "nota-soap", "prescricao", "solicitacao-exames", "atestado", "encaminhamento", "laudo", "relatorio" ... */
  type: string;
  key: string;
  ordinal?: number;
  text: string;
}

export type WsmResultado =
  | ({ ready: false } & Partial<WsmStatus>)
  | {
      ready: true;
      runId: string;
      patientId: string;
      session?: string;
      sourceKey?: string;
      prefix?: string;
      notApplicable?: boolean;
      documents: WsmDocumento[];
    };

export interface WsmRpc {
  start(input: { patientId: string; patientName?: string; sourceKey?: string; transcriptKey?: string; request?: string; force?: boolean }): Promise<WsmStatus>;
  status(input: { patientId: string; runId: string }): Promise<WsmStatus>;
  result(input: { patientId: string; runId: string }): Promise<WsmResultado>;
  listRuns(input: { patientId: string }): Promise<Array<WsmStatus & { createdAt: string }>>;
  consult(input: { patientId: string; message: string; runId?: string }): Promise<unknown>;
}

// ---------- dr-doctor ----------

export interface DoctorRpc {
  ferramentas(): Promise<Array<{ nome: string; descricao: string; parametros: Record<string, unknown> }>>;
  ferramenta(nome: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
}

// ---------- uae ----------

export interface UaeRpc {
  fetch(request: Request): Promise<Response>;
  sessaoAmbiance(cabecalhoCookie: string | null): Promise<{ email: string } | null>;
}

export const agenda = (env: Env) => env.AGENDA as unknown as AgendaRpc;
export const tele = (env: Env) => env.TELE as unknown as TeleRpc;
export const clientes = (env: Env) => env.CLIENTES as unknown as ClientesRpc;
export const wtm = (env: Env) => env.WTM as unknown as WtmRpc;
export const wsm = (env: Env) => env.WSM as unknown as WsmRpc;
export const doctor = (env: Env) => env.DOCTOR as unknown as DoctorRpc;
export const uae = (env: Env) => env.UAE as unknown as UaeRpc;

/** Chama uma rota /api do wtm e devolve status e corpo (texto), sem lançar em 4xx. */
export async function wtmApi(env: Env, caminho: string, init?: RequestInit): Promise<{ status: number; texto: string }> {
  const r = await env.WTM_HTTP.fetch(WTM_BASE + caminho, init);
  return { status: r.status, texto: await r.text() };
}

export function erroDe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
