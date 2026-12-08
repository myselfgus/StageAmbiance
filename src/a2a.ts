/**
 * A2A (Agent2Agent, protocolo 0.3, transporte JSON-RPC 2.0) do agente do Ambiance (AmbiAgent), para o
 * DoctorAgent do dr-doctor. Chega pelo service binding (AmbianceRPC.a2a): só o dr-doctor alcança.
 *
 *   GET  /a2a/.well-known/agent-card.json  → cartão do agente (habilidades: liberar, encerrar, conversar)
 *   POST /a2a                              → message/send, message/stream (SSE), tasks/get, tasks/cancel,
 *                                            tasks/resubscribe, tasks/pushNotificationConfig/* (sem push)
 *
 * Mensagem com parte `data` { acao: "liberar" | "encerrar", consultaId?, pacienteId?, userId? } roda o
 * comando do agente (o mesmo dos botões da tela); só texto vira um turno de conversa com o agente.
 * Cada pedido termina dentro da chamada: a tarefa volta já em completed ou failed, e fica guardada no
 * AmbiAgent para tasks/get.
 */
import { ambi } from "./agentes/acesso";
import { validarComando } from "./agentes/comandos";
import type { Env } from "./env";

export const A2A_VERSAO = "0.3.0";
const BASE = "https://s-ambiance.internal";

type Id = string | number | null;
type Parte = { kind: "text"; text: string } | { kind: "data"; data: Record<string, unknown> } | { kind: "file"; file: unknown };

export interface MensagemA2A {
  kind: "message";
  role: "user" | "agent";
  parts: Parte[];
  messageId: string;
  taskId?: string;
  contextId?: string;
  metadata?: Record<string, unknown>;
}

export interface TarefaA2A {
  kind: "task";
  id: string;
  contextId: string;
  status: { state: "submitted" | "working" | "completed" | "failed" | "canceled" | "rejected"; message?: MensagemA2A; timestamp: string };
  artifacts?: Array<{ artifactId: string; name: string; parts: Parte[] }>;
  history?: MensagemA2A[];
  metadata?: Record<string, unknown>;
}

export const ERRO = {
  parse: -32700,
  pedidoInvalido: -32600,
  metodoInexistente: -32601,
  parametros: -32602,
  interno: -32603,
  tarefaInexistente: -32001,
  naoCancelavel: -32002,
  semPush: -32003,
  naoSuportado: -32004,
  tipoNaoSuportado: -32005,
} as const;

/** Nomes do 0.3 e os da versão 1.0 (SendMessage...). */
export function metodoCanonico(m: unknown): string | null {
  const mapa: Record<string, string> = {
    "message/send": "message/send",
    SendMessage: "message/send",
    "message/stream": "message/stream",
    SendStreamingMessage: "message/stream",
    "tasks/get": "tasks/get",
    GetTask: "tasks/get",
    "tasks/cancel": "tasks/cancel",
    CancelTask: "tasks/cancel",
    "tasks/resubscribe": "tasks/resubscribe",
    TaskSubscription: "tasks/resubscribe",
    "agent/getAuthenticatedExtendedCard": "agent/getAuthenticatedExtendedCard",
  };
  if (typeof m !== "string") return null;
  if (m.startsWith("tasks/pushNotificationConfig/")) return "push";
  return mapa[m] ?? null;
}

export function cartao(): Record<string, unknown> {
  return {
    protocolVersion: A2A_VERSAO,
    name: "Ambiance",
    description:
      "Agente do Ambiance do Dr. Gustavo: libera e encerra consultas (o paciente entra e a gravação começa sozinha; ao encerrar, o áudio vai para a transcrição) e responde sobre as consultas do dia, transcrições e documentos.",
    url: `${BASE}/a2a`,
    preferredTransport: "JSONRPC",
    version: "1.0.0",
    capabilities: { streaming: true, pushNotifications: false, stateTransitionHistory: false },
    defaultInputModes: ["text/plain", "application/json"],
    defaultOutputModes: ["text/plain", "application/json"],
    skills: [
      {
        id: "liberar_consulta",
        name: "Liberar consulta",
        description:
          'Libera a consulta: o paciente já pode entrar e a gravação começa quando a primeira pessoa entra. Parte data { "acao": "liberar", "consultaId"?, "pacienteId"? (pasta do paciente), "userId"? }. Horário sem paciente: com pacienteId liga a ele; sem, abre numa sala avulsa.',
        tags: ["consulta", "sala", "gravação"],
        inputModes: ["application/json"],
        outputModes: ["text/plain", "application/json"],
        examples: ['{"acao":"liberar","consultaId":"..."}', '{"acao":"liberar","pacienteId":"maria-souza"}'],
      },
      {
        id: "encerrar_consulta",
        name: "Encerrar consulta",
        description:
          'Encerra a consulta: para a gravação, tira todos da sala, fecha na agenda e manda o áudio para a transcrição. Não se desfaz. Parte data { "acao": "encerrar", "consultaId" }.',
        tags: ["consulta", "transcrição"],
        inputModes: ["application/json"],
        outputModes: ["text/plain", "application/json"],
        examples: ['{"acao":"encerrar","consultaId":"..."}'],
      },
      {
        id: "conversar",
        name: "Conversar com o agente do Ambiance",
        description: "Pergunta em texto sobre as consultas de hoje, a transcrição e os documentos.",
        tags: ["consulta", "documentos"],
        inputModes: ["text/plain"],
        outputModes: ["text/plain", "application/json"],
        examples: ["Quem está esperando?", "Os documentos da Marina já ficaram prontos?"],
      },
    ],
  };
}

const agoraIso = () => new Date().toISOString();

function resposta(id: Id, result: unknown): Response {
  return Response.json({ jsonrpc: "2.0", id, result }, { headers: { "cache-control": "no-store" } });
}

function erro(id: Id, code: number, message: string, data?: unknown): Response {
  return Response.json({ jsonrpc: "2.0", id, error: { code, message, ...(data === undefined ? {} : { data }) } }, { headers: { "cache-control": "no-store" } });
}

/** Confere a mensagem de message/send. Null se não serve. */
export function lerMensagem(params: unknown): MensagemA2A | null {
  const p = params && typeof params === "object" ? (params as Record<string, unknown>) : null;
  const m = p?.message && typeof p.message === "object" ? (p.message as Record<string, unknown>) : null;
  if (!m || m.role !== "user" || !Array.isArray(m.parts) || m.parts.length === 0 || m.parts.length > 20) return null;
  if (typeof m.messageId !== "string" || !m.messageId || m.messageId.length > 200) return null;
  const parts: Parte[] = [];
  for (const x of m.parts as unknown[]) {
    if (!x || typeof x !== "object") return null;
    const o = x as Record<string, unknown>;
    const tipo = o.kind ?? o.type;
    if (tipo === "text" && typeof o.text === "string") parts.push({ kind: "text", text: o.text });
    else if (tipo === "data" && o.data && typeof o.data === "object" && !Array.isArray(o.data)) parts.push({ kind: "data", data: o.data as Record<string, unknown> });
    else if (tipo === "file") parts.push({ kind: "file", file: o.file });
    else return null;
  }
  const texto = (v: unknown) => (typeof v === "string" && v.length <= 200 ? v : undefined);
  return {
    kind: "message",
    role: "user",
    parts,
    messageId: m.messageId,
    ...(texto(m.taskId) ? { taskId: texto(m.taskId) } : {}),
    ...(texto(m.contextId) ? { contextId: texto(m.contextId) } : {}),
  };
}

function mensagemDoAgente(texto: string, taskId: string, contextId: string): MensagemA2A {
  return { kind: "message", role: "agent", parts: [{ kind: "text", text: texto }], messageId: crypto.randomUUID(), taskId, contextId };
}

/** Roda o pedido e devolve a tarefa terminada (guardada no AmbiAgent). */
async function executar(env: Env, msg: MensagemA2A): Promise<TarefaA2A | { erro: number; mensagem: string }> {
  if (msg.parts.some((p) => p.kind === "file")) return { erro: ERRO.tipoNaoSuportado, mensagem: "Arquivos não são aceitos." };
  const id = crypto.randomUUID();
  const contextId = msg.contextId ?? crypto.randomUUID();
  const agente = await ambi(env);
  const dados = msg.parts.find((p): p is Extract<Parte, { kind: "data" }> => p.kind === "data")?.data;
  const texto = msg.parts
    .filter((p): p is Extract<Parte, { kind: "text" }> => p.kind === "text")
    .map((p) => p.text)
    .join("\n")
    .trim();

  let estado: TarefaA2A["status"]["state"];
  let fala: string;
  let resultado: Record<string, unknown>;
  if (dados && "acao" in dados) {
    const comando = validarComando(dados);
    if (!comando) return { erro: ERRO.parametros, mensagem: "Comando inválido: acao liberar (consultaId, pacienteId ou userId) ou encerrar (consultaId)." };
    const r = await agente.comando(comando, "doctor");
    estado = r.ok ? "completed" : "failed";
    fala = r.aviso ? `${r.texto} ${r.aviso}` : r.texto;
    resultado = { acao: comando.acao, ...r };
  } else if (texto) {
    if (texto.length > 4000) return { erro: ERRO.parametros, mensagem: "Texto até 4000 caracteres." };
    const r = await agente.perguntar(texto, "doctor");
    estado = "completed";
    fala = r.texto;
    resultado = { texto: r.texto, acoes: r.acoes };
  } else {
    return { erro: ERRO.parametros, mensagem: "Mande texto ou uma parte data com acao." };
  }

  const tarefa: TarefaA2A = {
    kind: "task",
    id,
    contextId,
    status: { state: estado, message: mensagemDoAgente(fala, id, contextId), timestamp: agoraIso() },
    artifacts: [{ artifactId: crypto.randomUUID(), name: "resultado", parts: [{ kind: "data", data: resultado }] }],
    history: [{ ...msg, taskId: id, contextId }],
  };
  try {
    await agente.a2aGuardar(tarefa);
  } catch (e) {
    console.error(JSON.stringify({ evento: "a2a_guardar_falhou", erro: e instanceof Error ? e.message : String(e) }));
  }
  return tarefa;
}

function idDaTarefa(params: unknown): string | null {
  const p = params && typeof params === "object" ? (params as Record<string, unknown>) : null;
  const id = p?.id ?? (typeof p?.name === "string" ? (p.name as string).replace(/^tasks\//, "") : undefined);
  return typeof id === "string" && id && id.length <= 200 ? id : null;
}

function sse(id: Id, eventos: unknown[]): Response {
  const corpo = eventos.map((r) => `data: ${JSON.stringify({ jsonrpc: "2.0", id, result: r })}\n\n`).join("");
  return new Response(corpo, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
}

/** `caminho` relativo: /a2a ou /a2a/.well-known/agent-card.json. */
export async function tratarA2A(request: Request, env: Env, caminho: string): Promise<Response> {
  if (caminho === "/a2a/.well-known/agent-card.json" || caminho === "/.well-known/agent-card.json") {
    if (request.method !== "GET") return new Response("Método não permitido.", { status: 405, headers: { allow: "GET" } });
    return Response.json(cartao(), { headers: { "cache-control": "no-store" } });
  }
  if (caminho !== "/a2a" && caminho !== "/a2a/") return new Response("Não encontrado.", { status: 404 });
  if (request.method !== "POST") return new Response("Método não permitido.", { status: 405, headers: { allow: "POST" } });

  let pedido: unknown;
  try {
    pedido = await request.json();
  } catch {
    return erro(null, ERRO.parse, "JSON inválido.");
  }
  const o = pedido && typeof pedido === "object" && !Array.isArray(pedido) ? (pedido as Record<string, unknown>) : null;
  const id: Id = o && (typeof o.id === "string" || typeof o.id === "number") ? (o.id as string | number) : null;
  if (!o || o.jsonrpc !== "2.0" || typeof o.method !== "string") return erro(id, ERRO.pedidoInvalido, "Pedido JSON-RPC 2.0 inválido.");

  const metodo = metodoCanonico(o.method);
  try {
    switch (metodo) {
      case "message/send":
      case "message/stream": {
        const msg = lerMensagem(o.params);
        if (!msg) return erro(id, ERRO.parametros, "params.message inválida (role user, parts, messageId).");
        const t = await executar(env, msg);
        if ("erro" in t) return erro(id, t.erro, t.mensagem);
        if (metodo === "message/send") return resposta(id, t);
        return sse(id, [t, { kind: "status-update", taskId: t.id, contextId: t.contextId, status: t.status, final: true }]);
      }
      case "tasks/get": {
        const tid = idDaTarefa(o.params);
        if (!tid) return erro(id, ERRO.parametros, "params.id obrigatório.");
        const t = await (await ambi(env)).a2aLer(tid);
        return t ? resposta(id, t) : erro(id, ERRO.tarefaInexistente, "Tarefa não encontrada.");
      }
      case "tasks/cancel": {
        const tid = idDaTarefa(o.params);
        if (!tid) return erro(id, ERRO.parametros, "params.id obrigatório.");
        const t = await (await ambi(env)).a2aLer(tid);
        return t ? erro(id, ERRO.naoCancelavel, "A tarefa já terminou.") : erro(id, ERRO.tarefaInexistente, "Tarefa não encontrada.");
      }
      case "tasks/resubscribe": {
        const tid = idDaTarefa(o.params);
        if (!tid) return erro(id, ERRO.parametros, "params.id obrigatório.");
        const t = (await (await ambi(env)).a2aLer(tid)) as TarefaA2A | null;
        if (!t) return erro(id, ERRO.tarefaInexistente, "Tarefa não encontrada.");
        return sse(id, [t, { kind: "status-update", taskId: t.id, contextId: t.contextId, status: t.status, final: true }]);
      }
      case "push":
        return erro(id, ERRO.semPush, "Notificações por push não são aceitas.");
      case "agent/getAuthenticatedExtendedCard":
        return erro(id, ERRO.naoSuportado, "Não há cartão estendido.");
      default:
        return erro(id, ERRO.metodoInexistente, "Método não encontrado.");
    }
  } catch (e) {
    console.error(JSON.stringify({ evento: "a2a_falhou", metodo, erro: e instanceof Error ? e.message : String(e) }));
    return erro(id, ERRO.interno, "O agente do Ambiance não respondeu. Tente de novo em instantes.");
  }
}
