/**
 * Acesso tipado aos Durable Objects de agente, por RPC. Quem chama não importa as classes (evita
 * ciclo e deixa o núcleo testável com vi.mock deste arquivo).
 *
 *   AmbiAgent  um por profissional (nome = env.PROFISSIONAL, o mesmo do DoctorAgent no dr-doctor)
 *   SalaAgent  um por sala (nome = meetingId): os agentes participantes da consulta ao vivo
 */
import { getAgentByName } from "agents";
import type { AcaoTela, PedidoAgente, RespostaAgente, Sugestao } from "../contratos";
import type { Env } from "../env";
import type { Comando, ResultadoComando } from "./comandos";

/** Fala ao vivo guardada só para os agentes (não é a transcrição da consulta, que é do WTM). */
export interface FalaAoVivo {
  /** Milissegundos desde 1970. */
  em: number;
  papel: "profissional" | "paciente" | "outro";
  nome: string;
  texto: string;
}

export interface AmbiAgentRpc {
  /** Turno de texto com o agente (ferramentas, memória da conversa). */
  conversar(pedido: PedidoAgente): Promise<RespostaAgente>;
  /** Turno de voz: transcreve o áudio (pt) e conversa. */
  ouvir(audio: ArrayBuffer, mime: string, contexto?: PedidoAgente["contexto"]): Promise<RespostaAgente & { ouvido: string }>;
  /** Sugestões para agora (página inicial). Guardadas por alguns minutos. */
  sugestoes(): Promise<Sugestao[]>;
  /** Passa a acompanhar uma consulta encerrada até os documentos ficarem prontos. */
  acompanhar(consultaId: string): Promise<void>;
  /** Uma fala ao vivo chegou de uma sala (SalaAgent → AmbiAgent). */
  falaAoVivo(meetingId: string, consultaId: string, fala: FalaAoVivo): Promise<void>;
  /** Para o MCP e o DoctorAgent: o mesmo turno de texto, devolvendo também as ações. */
  perguntar(texto: string, origem?: "mcp" | "doctor"): Promise<{ texto: string; acoes: AcaoTela[] }>;
  /**
   * Comando direto: liberar ou encerrar a consulta (botões da tela, DoctorAgent por RPC e A2A, MCP). Roda
   * a mesma ação das ferramentas e guarda o pedido e o resultado na conversa da origem. Nunca lança.
   */
  comando(c: Comando, origem?: "tela" | "mcp" | "doctor"): Promise<ResultadoComando>;
  /** Tarefas A2A terminadas (src/a2a.ts), para tasks/get. Guardadas por 7 dias. */
  a2aGuardar(tarefa: { id: string }): Promise<void>;
  a2aLer(id: string): Promise<unknown | null>;
}

export interface SalaAgentRpc {
  /**
   * Põe os agentes (profissional e paciente) na sala, ocultos, e começa a guardar as falas. Responde
   * logo: `pendente: true` quer dizer que o pedido foi guardado e a conexão segue dentro do agente.
   */
  ligar(entrada: { meetingId: string; consultaId: string; slug: string | null; pacienteNome: string }): Promise<{ ligado: boolean; pendente?: boolean; motivo?: string }>;
  /** Tira os agentes da sala (fecha com 1000) e guarda as falas no R2 para os agentes. */
  desligar(): Promise<void>;
  /** Falas guardadas desde `desde` (ms). */
  falas(desde?: number): Promise<FalaAoVivo[]>;
}

export async function ambi(env: Env): Promise<AmbiAgentRpc> {
  return (await getAgentByName(env.AmbiAgent as never, env.PROFISSIONAL)) as unknown as AmbiAgentRpc;
}

export async function sala(env: Env, meetingId: string): Promise<SalaAgentRpc> {
  return (await getAgentByName(env.SalaAgent as never, meetingId)) as unknown as SalaAgentRpc;
}
