/**
 * Liberar e encerrar consulta: só os agentes fazem (Dr. Gustavo, 07/12/2026). Este módulo é a ação em
 * si, usada pelas ferramentas do AmbiAgent (liberar_consulta, encerrar_consulta) e pelo comando direto
 * do AmbiAgent (AmbiAgent.comando), que recebe os toques nos botões da tela, o DoctorAgent (RPC e A2A)
 * e o MCP. Não há outro caminho: as rotas da tela e o AmbianceRPC passam pelo AmbiAgent.
 *
 * Liberar: o paciente já pode entrar; a gravação começa quando a primeira pessoa entra.
 * Encerrar: para a gravação, tira todos da sala, fecha na agenda e manda o áudio ao WTM.
 * Sair da sala ou a internet cair nunca encerra.
 */
import type { ConsultaResumo } from "../contratos";
import type { Env } from "../env";
import { encerrar, liberar, resumoDe } from "../nucleo/consultas";
import { Falha } from "../nucleo/falha";
import { RE_CONSULTA_ID, RE_SLUG } from "./ambi-logica";

const RE_USER_ID = /^[A-Za-z0-9_-]{6,80}$/;

export type Comando =
  | { acao: "liberar"; consultaId?: string; userId?: string; pacienteId?: string }
  | { acao: "encerrar"; consultaId: string };

export interface ResultadoComando {
  ok: boolean;
  /** Frase curta para o médico (vai também para a conversa do agente). */
  texto: string;
  consulta?: ConsultaResumo;
  aviso?: string;
  /** Só quando ok é false: status HTTP e código da falha, para a tela. */
  status?: number;
  codigo?: string;
}

/** Confere um comando vindo de fora (RPC, A2A, MCP, tela). Null se não serve. */
export function validarComando(x: unknown): Comando | null {
  if (!x || typeof x !== "object") return null;
  const o = x as Record<string, unknown>;
  const opcional = (v: unknown, re: RegExp): string | undefined | null =>
    v === undefined || v === null || v === "" ? undefined : typeof v === "string" && re.test(v) ? v : null;
  const consultaId = opcional(o.consultaId, RE_CONSULTA_ID);
  if (consultaId === null) return null;
  if (o.acao === "encerrar") return consultaId ? { acao: "encerrar", consultaId } : null;
  if (o.acao !== "liberar") return null;
  const userId = opcional(o.userId, RE_USER_ID);
  const pacienteId = opcional(o.pacienteId, RE_SLUG);
  if (userId === null || pacienteId === null) return null;
  if (!consultaId && !userId && !pacienteId) return null;
  return {
    acao: "liberar",
    ...(consultaId ? { consultaId } : {}),
    ...(userId ? { userId } : {}),
    ...(pacienteId ? { pacienteId } : {}),
  };
}

/** Como o pedido aparece na conversa do agente. */
export function rotuloDoComando(c: Comando, nome?: string): string {
  const quem = nome ? ` de ${nome}` : "";
  return c.acao === "liberar" ? `Liberar a consulta${quem}.` : `Encerrar a consulta${quem}.`;
}

function nomeDe(c: ConsultaResumo | undefined): string {
  return c?.pacienteNome?.trim() || "";
}

/** Executa. Nunca lança: falha vira { ok: false, texto, status }. */
export async function executarComando(env: Env, c: Comando): Promise<ResultadoComando> {
  try {
    if (c.acao === "liberar") {
      const r = await liberar(env, { consultaId: c.consultaId, userId: c.userId, slug: c.pacienteId });
      const nome = nomeDe(r.consulta);
      const de = nome ? ` de ${nome}` : "";
      const texto = r.jaEstava
        ? `A consulta${de} já estava liberada. A gravação começa quando a primeira pessoa entrar, se ainda não começou.`
        : `Liberei a consulta${de}. O paciente já pode entrar, e a gravação começa quando a primeira pessoa entrar.`;
      return { ok: true, texto, consulta: r.consulta };
    }
    let antes: ConsultaResumo | undefined;
    try {
      antes = await resumoDe(env, c.consultaId);
    } catch (e) {
      if (e instanceof Falha && e.status === 404) throw e;
      antes = undefined;
    }
    const r = await encerrar(env, c.consultaId);
    const nome = nomeDe(antes);
    const de = nome ? ` de ${nome}` : "";
    return {
      ok: true,
      texto: `Encerrei a consulta${de}. A gravação foi para a transcrição, e os documentos aparecem quando ficarem prontos.`,
      ...(antes ? { consulta: antes } : {}),
      ...(r.aviso ? { aviso: r.aviso } : {}),
    };
  } catch (e) {
    if (e instanceof Falha) return { ok: false, texto: e.message, status: e.status, ...(e.codigo ? { codigo: e.codigo } : {}) };
    console.error(JSON.stringify({ evento: "comando_falhou", acao: c.acao, erro: e instanceof Error ? e.message : String(e) }));
    return {
      ok: false,
      texto: c.acao === "liberar" ? "Não consegui liberar agora. Tente de novo em instantes." : "Não consegui encerrar agora. Tente de novo em instantes.",
      status: 502,
    };
  }
}
