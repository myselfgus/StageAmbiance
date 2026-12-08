/**
 * Onde está uma consulta encerrada (AGENTS.md, passos 6 e 7): a transcrição no wtm, depois os
 * documentos no wsm. Os textos daqui vão para a tela: nada de nome interno.
 */
import type { Documento, Preparo, TipoDocumento } from "../contratos";
import type { Env } from "../env";
import type { ConsultaAgenda, WsmDocumento } from "../servicos";
import { wsm, wtm } from "../servicos";
import { EM_ANDAMENTO, type AlvoTranscricao, type LinhaTranscricao, listarTranscricoes, transcricaoDaConsulta } from "./transcricao";

export const TEXTO = {
  aberta: "A consulta ainda não foi encerrada.",
  transcrevendo: "Transcrevendo a consulta…",
  escrevendo: "Escrevendo os documentos…",
  prontos: "Documentos prontos.",
  semPasta: "A consulta não tem pasta do paciente.",
  transcricaoFalhou: "A transcrição não ficou pronta.",
  transcricaoAntiga: "A transcrição desta consulta não está entre as mais recentes do paciente.",
  documentosFalharam: "Os documentos não ficaram prontos.",
} as const;

export const AVISO = {
  semPasta: "Ligue o paciente a esta consulta na agenda e envie a gravação pelo botão Enviar gravação.",
  semTranscricao: "A transcrição não começou. Se você tem a gravação, envie pelo botão Enviar gravação.",
  transcricaoFalhou: "Envie a gravação de novo pelo botão Enviar gravação.",
  documentosFalharam: "A transcrição está pronta na pasta do paciente.",
  transcricaoAntiga: "Se faltar algum documento desta consulta, envie a gravação pelo botão Enviar gravação.",
} as const;

/** Transcrição pronta e nenhum documento a caminho depois disso: pede os documentos. */
export const ESPERA_DOCUMENTOS_MS = 3 * 60_000;
/** Sem transcrição nenhuma depois disso: algo parou no caminho. */
export const ESPERA_TRANSCRICAO_MS = 3 * 3600_000;
/** Quantas transcrições recentes do paciente olhar. */
export const LIMITE_TRANSCRICOES = 20;
/** Busca maior quando a lista curta veio cheia e a transcrição da consulta não estava nela. */
export const LIMITE_TRANSCRICOES_AMPLO = 200;

export interface Situacao {
  preparo: Preparo;
  transcricao: LinhaTranscricao | null;
  runId: string | null;
  runStatus: string | null;
}

export interface EntradaPreparo {
  consulta: ConsultaAgenda;
  slug: string | null;
  nome: string;
  agora: number;
  /** Fuso do consultório: o dia da pasta da consulta. */
  fuso: string;
  /** Transcrições do paciente já lidas (a lista de hoje lê uma vez por paciente, com LIMITE_TRANSCRICOES). */
  linhas?: LinhaTranscricao[];
  /** Outras consultas do mesmo paciente no dia (a lista de hoje): limita pela próxima encerrada. */
  outras?: AlvoTranscricao["outras"];
  /** Chamar o wsm quando a transcrição ficou pronta e nenhum documento começou (só a tela de preparo). */
  iniciarDocumentos: boolean;
}

const runFalhou = (s: string | null) => s === "errored" || s === "terminated" || s === "failed";

/** O run do wsm desta transcrição: o do job, ou o mais novo cuja fonte é a pasta da consulta. */
async function acharRun(env: Env, slug: string, t: LinhaTranscricao): Promise<{ runId: string; status: string | null } | null> {
  if (t.wsm_run_id) {
    const s = await wsm(env).status({ patientId: slug, runId: t.wsm_run_id });
    return { runId: s?.runId || t.wsm_run_id, status: typeof s?.status === "string" ? s.status : null };
  }
  if (!t.consulta) return null;
  const pasta = `${t.consulta}/`;
  const runs = await wsm(env).listRuns({ patientId: slug });
  const daConsulta = (Array.isArray(runs) ? runs : [])
    .filter((r) => typeof r?.sourceKey === "string" && (r.sourceKey.startsWith(pasta) || r.sourceKey.includes(`/${pasta}`)))
    .sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")));
  const r = daConsulta[0];
  return r ? { runId: r.runId, status: typeof r.status === "string" ? r.status : null } : null;
}

/** Id da instância do SessaoWorkflow (dr-clientes, src/sessao.ts instanciaSessao). */
export function instanciaSessao(appointmentId: string, recordingId: string | null | undefined): string {
  return `sessao-${appointmentId}-${(recordingId || "sem").slice(0, 8)}`;
}

/**
 * Estado da instância do SessaoWorkflow desta consulta:
 * - a linha do job do wtm (instância terminou e devolveu wtmJob);
 * - "rodando" (ainda enviando ao wtm ou esperando a transcrição);
 * - "sem_gravacao" (terminou sem gravação nem cópia);
 * - null (sem instância, binding ausente ou falha na leitura: cai na busca por paciente e dia).
 */
export async function jobDoSessaoWorkflow(env: Env, c: ConsultaAgenda): Promise<LinhaTranscricao | "rodando" | "sem_gravacao" | null> {
  if (!env.SESSAO) return null;
  let st: InstanceStatus;
  try {
    st = await (await env.SESSAO.get(instanciaSessao(c.id, c.recording_id))).status();
  } catch {
    return null;
  }
  if (st.status === "queued" || st.status === "running" || st.status === "waiting" || st.status === "paused" || st.status === "waitingForPause") {
    return "rodando";
  }
  if (st.status !== "complete") return null;
  const out = (st.output ?? {}) as { status?: unknown; wtmJob?: unknown };
  if (out.status === "sem gravação") return "sem_gravacao";
  if (typeof out.wtmJob !== "string" || !out.wtmJob) return null;
  const j = await wtm(env).get(out.wtmJob, false).catch(() => null);
  if (!j) return null;
  return {
    id: j.id,
    patient_slug: j.patient_slug,
    patient_name: j.patient_name ?? null,
    consulta: j.consulta ?? null,
    status: j.status,
    wsm_run_id: j.wsm_run_id ?? null,
    error: j.error ?? null,
    created_at: j.created_at,
    completed_at: j.completed_at ?? null,
  };
}

function montar(consultaId: string, p: Omit<Preparo, "consultaId">): Preparo {
  return { consultaId, ...p };
}

export async function calcularPreparo(env: Env, e: EntradaPreparo): Promise<Situacao> {
  const id = e.consulta.id;
  const vazio = { transcricao: null, runId: null, runStatus: null };
  const fechada = e.consulta.session_closed_at;
  if (!fechada) {
    return { ...vazio, preparo: montar(id, { transcricao: "aguardando", documentos: "aguardando", texto: TEXTO.aberta }) };
  }
  if (!e.slug) {
    return {
      ...vazio,
      preparo: montar(id, { transcricao: "falhou", documentos: "falhou", texto: TEXTO.semPasta, aviso: AVISO.semPasta }),
    };
  }

  // A ligação certa consulta → transcrição está no SessaoWorkflow do dr-clientes (a instância desta
  // consulta devolve o job do wtm que ela criou). A busca por paciente e dia só vale quando a instância
  // não existe (consultas encerradas fora do Ambiance).
  const doFluxo = await jobDoSessaoWorkflow(env, e.consulta);
  if (doFluxo === "rodando") {
    return { ...vazio, preparo: montar(id, { transcricao: "transcrevendo", documentos: "aguardando", texto: TEXTO.transcrevendo }) };
  }
  if (doFluxo === "sem_gravacao") {
    return {
      ...vazio,
      preparo: montar(id, { transcricao: "falhou", documentos: "falhou", texto: TEXTO.transcricaoFalhou, aviso: AVISO.semTranscricao }),
    };
  }
  const alvo: AlvoTranscricao = { slug: e.slug, consulta: e.consulta, fuso: e.fuso, ...(e.outras ? { outras: e.outras } : {}) };
  let linhas = doFluxo ? [doFluxo] : (e.linhas ?? (await listarTranscricoes(env, { slug: e.slug, limite: LIMITE_TRANSCRICOES })));
  let t = doFluxo ?? transcricaoDaConsulta(linhas, alvo);
  if (!t && linhas.length >= LIMITE_TRANSCRICOES) {
    // A lista curta veio cheia: a transcrição desta consulta (antiga) pode ter ficado de fora.
    linhas = await listarTranscricoes(env, { slug: e.slug, limite: LIMITE_TRANSCRICOES_AMPLO });
    t = transcricaoDaConsulta(linhas, alvo);
    if (!t && linhas.length >= LIMITE_TRANSCRICOES) {
      // Ainda sem certeza de que não existe: não diz que falhou.
      return {
        ...vazio,
        preparo: montar(id, { transcricao: "aguardando", documentos: "aguardando", texto: TEXTO.transcricaoAntiga, aviso: AVISO.transcricaoAntiga }),
      };
    }
  }
  if (!t) {
    if (e.agora - new Date(fechada).getTime() > ESPERA_TRANSCRICAO_MS) {
      return {
        ...vazio,
        preparo: montar(id, { transcricao: "falhou", documentos: "falhou", texto: TEXTO.transcricaoFalhou, aviso: AVISO.semTranscricao }),
      };
    }
    return { ...vazio, preparo: montar(id, { transcricao: "aguardando", documentos: "aguardando", texto: TEXTO.transcrevendo }) };
  }
  const base = { transcricao: t, runId: null, runStatus: null };
  if (t.status === "failed") {
    return {
      ...base,
      preparo: montar(id, { transcricao: "falhou", documentos: "falhou", texto: TEXTO.transcricaoFalhou, aviso: AVISO.transcricaoFalhou }),
    };
  }
  if (t.status !== "completed") {
    const etapa = EM_ANDAMENTO.has(t.status) ? "transcrevendo" : "aguardando";
    return { ...base, preparo: montar(id, { transcricao: etapa, documentos: "aguardando", texto: TEXTO.transcrevendo }) };
  }

  let run = await acharRun(env, e.slug, t);
  if (!run && e.iniciarDocumentos && t.consulta) {
    const pronta = new Date(t.completed_at ?? t.created_at).getTime();
    if (Number.isFinite(pronta) && e.agora - pronta >= ESPERA_DOCUMENTOS_MS) {
      // Sem force: o wsm reaproveita o run se já existe (idempotente).
      const s = await wsm(env).start({
        patientId: e.slug,
        ...(t.patient_name || e.nome ? { patientName: t.patient_name || e.nome } : {}),
        sourceKey: `${t.consulta}/wtm/transcricao.txt`,
      });
      console.log(JSON.stringify({ evento: "documentos_pedidos", consulta: id, slug: e.slug, runId: s?.runId ?? null }));
      if (s?.runId) run = { runId: s.runId, status: typeof s.status === "string" ? s.status : null };
    }
  }
  const comRun = { transcricao: t, runId: run?.runId ?? null, runStatus: run?.status ?? null };
  if (run?.status === "complete") {
    return { ...comRun, preparo: montar(id, { transcricao: "pronta", documentos: "prontos", texto: TEXTO.prontos }) };
  }
  if (run && runFalhou(run.status)) {
    return {
      ...comRun,
      preparo: montar(id, { transcricao: "pronta", documentos: "falhou", texto: TEXTO.documentosFalharam, aviso: AVISO.documentosFalharam }),
    };
  }
  return { ...comRun, preparo: montar(id, { transcricao: "pronta", documentos: "escrevendo", texto: TEXTO.escrevendo }) };
}

// ---------- documentos ----------

const ORDEM: TipoDocumento[] = ["nota", "receita", "exames", "atestado", "encaminhamento", "laudo", "relatorio", "outro", "transcricao"];

const TITULO: Record<TipoDocumento, string> = {
  nota: "Nota SOAP",
  receita: "Receita",
  exames: "Pedido de exames",
  atestado: "Atestado",
  encaminhamento: "Encaminhamento",
  laudo: "Laudo",
  relatorio: "Relatório",
  transcricao: "Transcrição",
  outro: "Documento",
};

/** Tipo do wsm ("nota-soap", "prescricao", "solicitacao-exames"...) → tipo da tela. */
export function tipoDaTela(tipoWsm: string): TipoDocumento {
  const t = tipoWsm
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[\s_]+/g, "-");
  if (t === "nota-soap" || t === "nota" || t === "soap") return "nota";
  if (t === "prescricao" || t === "receita" || t === "receituario") return "receita";
  if (t === "solicitacao-exames" || t === "solicitacao-de-exames" || t === "exames" || t === "pedido-exames" || t === "pedido-de-exames") return "exames";
  if (t === "atestado" || t === "encaminhamento" || t === "laudo") return t;
  if (t === "relatorio") return "relatorio";
  return "outro";
}

/** Documentos na ordem da tela (nota, receita, exames, atestado, encaminhamento, laudo, relatório, outros) e a transcrição por último. */
export function mapearDocumentos(docs: WsmDocumento[], transcricao: string | null): Documento[] {
  const lista = docs
    .filter((d) => d && typeof d.text === "string" && d.text.trim())
    .map((d, i) => ({ tipo: tipoDaTela(String(d.type ?? "")), ordinal: typeof d.ordinal === "number" ? d.ordinal : 1000 + i, texto: d.text }))
    .sort((a, b) => ORDEM.indexOf(a.tipo) - ORDEM.indexOf(b.tipo) || a.ordinal - b.ordinal);
  const total = new Map<TipoDocumento, number>();
  for (const d of lista) total.set(d.tipo, (total.get(d.tipo) ?? 0) + 1);
  const visto = new Map<TipoDocumento, number>();
  const saida: Documento[] = lista.map((d) => {
    const n = (visto.get(d.tipo) ?? 0) + 1;
    visto.set(d.tipo, n);
    const titulo = (total.get(d.tipo) ?? 0) > 1 ? `${TITULO[d.tipo]} ${n}` : TITULO[d.tipo];
    return { tipo: d.tipo, titulo, texto: d.texto };
  });
  if (transcricao && transcricao.trim()) saida.push({ tipo: "transcricao", titulo: TITULO.transcricao, texto: transcricao });
  return saida;
}

