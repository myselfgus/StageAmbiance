/**
 * Leitura da transcrição pelas rotas /api do wtm (conferidas no código publicado em 06/12/2026):
 *   GET /api/transcriptions?patient=&limit=  → { transcriptions: linha[] } (D1, mais nova primeiro)
 *   GET /api/transcriptions/<id>/text        → text/plain, 409 se não está pronta
 * A lista do D1 traz created_at, completed_at e wsm_run_id, que o estado do TranscriptionAgent
 * (GET /api/patients/:slug/jobs) não traz; por isso a consulta usa esta lista, filtrada por paciente,
 * pela pasta do dia da consulta e pelo encerramento (transcricaoDaConsulta).
 */
import type { Env } from "../env";
import { wtmApi } from "../servicos";
import { diaNoFuso } from "./datas";

export interface LinhaTranscricao {
  id: string;
  patient_slug: string;
  patient_name: string | null;
  consulta: string | null;
  status: string;
  wsm_run_id: string | null;
  error: string | null;
  created_at: string;
  completed_at: string | null;
}

const texto = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

function linha(v: unknown): LinhaTranscricao | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const id = texto(o.id);
  const status = texto(o.status);
  const criada = texto(o.created_at);
  if (!id || !status || !criada) return null;
  return {
    id,
    patient_slug: texto(o.patient_slug) ?? "",
    patient_name: texto(o.patient_name),
    consulta: texto(o.consulta),
    status,
    wsm_run_id: texto(o.wsm_run_id),
    error: texto(o.error),
    created_at: criada,
    completed_at: texto(o.completed_at),
  };
}

/** Transcrições mais recentes (de um paciente, se `slug`). Lança se o wtm não respondeu. */
export async function listarTranscricoes(env: Env, filtro: { slug?: string; limite: number }): Promise<LinhaTranscricao[]> {
  const qs = new URLSearchParams();
  if (filtro.slug) qs.set("patient", filtro.slug);
  qs.set("limit", String(filtro.limite));
  const r = await wtmApi(env, `/api/transcriptions?${qs.toString()}`);
  if (r.status !== 200) throw new Error(`wtm transcriptions ${r.status}`);
  let corpo: unknown;
  try {
    corpo = JSON.parse(r.texto);
  } catch {
    throw new Error("wtm transcriptions: resposta sem JSON");
  }
  const lista = corpo && typeof corpo === "object" ? (corpo as Record<string, unknown>).transcriptions : null;
  if (!Array.isArray(lista)) throw new Error("wtm transcriptions: sem lista");
  return lista.map(linha).filter((x): x is LinhaTranscricao => x !== null);
}

/** Texto da transcrição pronta; null se ainda não está pronta ou não existe. */
export async function textoDaTranscricao(env: Env, jobId: string): Promise<string | null> {
  const r = await wtmApi(env, `/api/transcriptions/${encodeURIComponent(jobId)}/text`);
  if (r.status === 200) return r.texto;
  if (r.status === 404 || r.status === 409) return null;
  throw new Error(`wtm text ${r.status}`);
}

/** Folga para relógios diferentes entre os workers. */
const FOLGA_MS = 2 * 60_000;

/** O que se sabe da consulta para achar a transcrição dela. */
export interface AlvoTranscricao {
  slug: string;
  consulta: { id: string; starts_at: string; session_opened_at: string | null; session_closed_at: string | null };
  fuso: string;
  /**
   * Outras consultas do mesmo paciente no mesmo dia (quando a lista do dia está à mão): a
   * transcrição desta tem de ser criada antes do encerramento da próxima.
   */
  outras?: ReadonlyArray<{ id: string; session_closed_at: string | null }>;
}

/** Pasta do dia da consulta (AAAA-MM-DD), a mesma que o SessaoWorkflow usa: o dia da abertura. */
export function diaDaConsulta(c: AlvoTranscricao["consulta"], fuso: string): string | null {
  const ms = new Date(c.session_opened_at ?? c.starts_at).getTime();
  return Number.isFinite(ms) ? diaNoFuso(ms, fuso) : null;
}

/**
 * A transcrição desta consulta: do mesmo paciente, da pasta do mesmo dia (AAAA-MM-DD_n), criada
 * depois do encerramento (menos a folga) e, se houver próxima consulta encerrada do mesmo paciente
 * no dia, antes do encerramento dela. Em ordem de criação, a primeira que não falhou (reenvio
 * manual depois de uma que falhou entra); se todas falharam, a mais nova.
 */
export function transcricaoDaConsulta(linhas: LinhaTranscricao[], alvo: AlvoTranscricao): LinhaTranscricao | null {
  const fechada = alvo.consulta.session_closed_at;
  const fechadaMs = fechada ? new Date(fechada).getTime() : NaN;
  if (!Number.isFinite(fechadaMs)) return null;
  const dia = diaDaConsulta(alvo.consulta, alvo.fuso);
  if (!dia) return null;
  const inicio = fechadaMs - FOLGA_MS;
  let fim = Infinity;
  for (const o of alvo.outras ?? []) {
    if (o.id === alvo.consulta.id || !o.session_closed_at) continue;
    const ms = new Date(o.session_closed_at).getTime();
    if (Number.isFinite(ms) && ms > fechadaMs) fim = Math.min(fim, ms - FOLGA_MS);
  }
  const candidatas = linhas
    .filter((l) => l.patient_slug === alvo.slug && l.consulta?.startsWith(dia + "_"))
    .filter((l) => {
      const ms = new Date(l.created_at).getTime();
      return Number.isFinite(ms) && ms >= inicio && ms < fim;
    })
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  return candidatas.find((l) => l.status !== "failed") ?? candidatas[candidatas.length - 1] ?? null;
}

export const EM_ANDAMENTO = new Set(["queued", "uploading", "transcribing", "persisting"]);
