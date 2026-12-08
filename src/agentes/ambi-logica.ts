/**
 * Lógica pura do AmbiAgent (sem "agents", sem bindings): testável em Node.
 * O agente (ambi-agent.ts) e as ferramentas (ferramentas.ts) usam daqui.
 */
import { z } from "zod";
import type { AcaoTela, ConsultaResumo, Sugestao } from "../contratos";
import type { ContextoAmbi } from "../prompts";
import type { FalaAoVivo } from "./acesso";

// ---------- limites ----------

/** Turnos (mensagens do médico e do agente) usados como contexto da conversa. */
export const TURNOS_CONTEXTO = 30;
/** Falas ao vivo da consulta atual que entram no contexto. */
export const FALAS_CONTEXTO = 12;
/** Falas guardadas por consulta. */
export const FALAS_GUARDADAS = 200;
/** Falas mais velhas que isso são apagadas. */
export const FALAS_VALIDADE_MS = 24 * 60 * 60 * 1000;
/** Tamanho máximo de uma saída de ferramenta, em caracteres. */
export const SAIDA_MAX = 6000;
/** Sugestões valem por 5 minutos. */
export const SUGESTOES_VALIDADE_MS = 5 * 60 * 1000;
export const SUGESTOES_MAX = 3;
/** Ações pedidas à tela por turno. */
export const ACOES_MAX = 3;
/** Acompanhar uma consulta encerrada por no máximo 3 horas. */
export const ACOMPANHAR_MAX_MS = 3 * 60 * 60 * 1000;
/** Conferência das consultas acompanhadas, em segundos. */
export const ACOMPANHAR_INTERVALO_S = 120;

/** Ferramentas de leitura do DoctorAgent que o agente pode chamar (lista fechada). */
export const CONSULTORIO_PERMITIDAS = ["pacientes", "pasta_paciente", "memoria_paciente", "agenda", "receitas"] as const;
export type FerramentaConsultorio = (typeof CONSULTORIO_PERMITIDAS)[number];

export const RE_CONSULTA_ID = /^[A-Za-z0-9_-]{6,80}$/;
export const RE_SLUG = /^[a-z0-9][a-z0-9-]{0,139}$/;

export function ferramentaConsultorioPermitida(nome: unknown): nome is FerramentaConsultorio {
  return typeof nome === "string" && (CONSULTORIO_PERMITIDAS as readonly string[]).includes(nome);
}

/**
 * Ações de leitura de cada ferramenta do consultório. `null`: a ferramenta não tem `acao` (se vier,
 * é recusada). Qualquer ação fora da lista (emitir, excluir, registrar...) é recusada.
 */
export const CONSULTORIO_ACOES_LEITURA: Readonly<Record<FerramentaConsultorio, readonly string[] | null>> = {
  pacientes: null,
  agenda: null,
  pasta_paciente: ["sessoes", "ler_sessao", "arquivos", "ler", "buscar", "registro"],
  memoria_paciente: ["consultar"],
  receitas: ["estado", "paciente", "buscar", "listar", "ler"],
};

export const RECUSA_CONSULTORIO = "Essa consulta ao consultório não está disponível aqui.";

/**
 * Argumentos que podem ir ao consultório, ou null quando o pedido não é de leitura. Sem `acao`
 * numa ferramenta que tem ações também recusa: o padrão do outro lado não é conhecido aqui.
 */
export function argumentosConsultorio(ferramenta: unknown, argumentos: unknown): Record<string, unknown> | null {
  if (!ferramentaConsultorioPermitida(ferramenta)) return null;
  if (argumentos === undefined || argumentos === null) argumentos = {};
  if (typeof argumentos !== "object" || Array.isArray(argumentos)) return null;
  const copia: Record<string, unknown> = { ...(argumentos as Record<string, unknown>) };
  const acoes = CONSULTORIO_ACOES_LEITURA[ferramenta];
  if (acoes === null) {
    if ("acao" in copia) return null;
  } else if (typeof copia.acao !== "string" || !acoes.includes(copia.acao)) {
    return null;
  }
  // Memória só se consulta daqui: nada de nota para gravar.
  if (ferramenta === "memoria_paciente") delete copia.nota;
  return copia;
}

// ---------- texto ----------

export function cortar(texto: string, max: number): string {
  if (texto.length <= max) return texto;
  return texto.slice(0, Math.max(0, max - 1)).trimEnd() + "…";
}

/** "domingo, 6 de dezembro de 2026, 21:40" no fuso dado. */
export function agoraPorExtenso(data: Date, fuso: string): string {
  const partes = new Intl.DateTimeFormat("pt-BR", {
    timeZone: fuso,
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(data);
  const p = (t: Intl.DateTimeFormatPartTypes) => partes.find((x) => x.type === t)?.value ?? "";
  return `${p("weekday")}, ${p("day")} de ${p("month")} de ${p("year")}, ${p("hour")}:${p("minute")}`;
}

/** AAAA-MM-DD no fuso dado. */
export function diaNoFuso(data: Date, fuso: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: fuso, year: "numeric", month: "2-digit", day: "2-digit" }).format(data);
}

/** Primeiro nome, para frases curtas ("Abrir a consulta de Marina"). */
export function primeiroNome(nome: string): string {
  return nome.trim().split(/\s+/)[0] ?? nome;
}

/** Tira marcação que o navegador leria em voz alta (asteriscos, cerquilhas, crases). */
export function paraFala(texto: string): string {
  return texto
    .replace(/<think>[\s\S]*?<\/think>/g, "")
    .replace(/```[\s\S]*?```/g, "")
    .replace(/[*_`#>]+/g, "")
    .replace(/^\s*[-•]\s+/gm, "")
    .replace(/[ \t]+/g, " ")
    .trim();
}

/** Primeiro parágrafo vira o texto; o resto vira o apoio (menor, cortado). */
export function separarApoio(texto: string): { texto: string; apoio?: string } {
  const blocos = texto
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean);
  if (blocos.length <= 1) return { texto: texto.trim() };
  const [primeiro, ...resto] = blocos;
  return { texto: primeiro ?? "", apoio: cortar(resto.join(" "), 400) };
}

/** Frases que o reconhecimento de fala inventa no silêncio (ruído de legendas). */
const OUVIDO_FANTASMA = [
  /legendas? pela comunidade/i,
  /amara\.org/i,
  /obrigad[oa] por assistir/i,
  /inscreva-se no canal/i,
  /^\s*(obrigad[oa]|tchau)[.!]?\s*$/i,
];

/** Limpa o que o reconhecimento de fala devolveu; "" quando não sobrou fala de verdade. */
export function limparOuvido(texto: string, vocabulario: string): string {
  const t = texto.replace(/\s+/g, " ").trim();
  if (!t) return "";
  if (OUVIDO_FANTASMA.some((r) => r.test(t))) return "";
  // Às vezes o modelo devolve o próprio vocabulário que recebeu.
  const voc = vocabulario.replace(/\s+/g, " ").trim();
  if (voc && voc.length > 20 && (t === voc || (voc.includes(t) && t.length > 30))) return "";
  if (!/[\p{L}\p{N}]/u.test(t)) return "";
  return t;
}

// ---------- saída enxuta das ferramentas ----------

/** Chaves que não saem para o modelo: caminhos, ids de processamento, nomes de sistema. */
const CHAVES_INTERNAS = new Set([
  "key",
  "keys",
  "prefix",
  "bucket",
  "sourceKey",
  "source_key",
  "transcriptKey",
  "transcript_key",
  "audioKey",
  "audio_key",
  "objectKey",
  "r2Key",
  "r2_key",
  "path",
  "runId",
  "run_id",
  "wsm_run_id",
  "wsm_error",
  "jobId",
  "job_id",
  "instanceId",
  "workflow",
  "workflowId",
  "worker",
  "preset",
  "meetingId",
  "meeting_id",
  "authToken",
  "token",
]);

function enxugarValor(v: unknown, profundidade: number, textoMax: number): unknown {
  if (v === null || typeof v === "number" || typeof v === "boolean") return v;
  if (typeof v === "string") return cortar(v, textoMax);
  if (typeof v === "bigint") return v.toString();
  if (profundidade > 5) return undefined;
  if (Array.isArray(v)) {
    const itens = v.slice(0, 30).map((x) => enxugarValor(x, profundidade + 1, textoMax));
    return v.length > 30 ? [...itens, `(mais ${v.length - 30})`] : itens;
  }
  if (typeof v === "object") {
    const saida: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (CHAVES_INTERNAS.has(k)) continue;
      const e = enxugarValor(x, profundidade + 1, textoMax);
      if (e !== undefined) saida[k] = e;
    }
    return saida;
  }
  return undefined;
}

/** Deixa uma saída de ferramenta curta e sem nomes internos. Cabe em `max` caracteres de JSON. */
export function enxugar(valor: unknown, max = SAIDA_MAX): unknown {
  const limpo = enxugarValor(valor, 0, max);
  const json = JSON.stringify(limpo ?? null);
  if (json.length <= max) return limpo ?? null;
  // Grande demais: devolve como texto cortado (o modelo lê JSON cortado sem problema).
  return { texto: cortar(json, max) };
}

/** Resposta da documentação (formato livre) virando texto curto. */
export function resumirResposta(r: unknown, max = 3000): string {
  if (typeof r === "string") return cortar(r.trim(), max);
  if (r && typeof r === "object") {
    const o = r as Record<string, unknown>;
    for (const k of ["resposta", "answer", "reply", "text", "texto", "message", "content", "output"]) {
      const v = o[k];
      if (typeof v === "string" && v.trim()) return cortar(v.trim(), max);
    }
    const json = JSON.stringify(enxugar(r, max));
    return cortar(json, max);
  }
  return "";
}

// ---------- histórico ----------

export interface Turno {
  papel: "medico" | "agente";
  texto: string;
}

/** De onde veio o turno: a tela do Ambiance, o MCP (Claude) ou o DoctorAgent. Cada um tem o seu histórico. */
export type OrigemTurno = "tela" | "mcp" | "doctor";
export const ORIGENS_TURNO: readonly OrigemTurno[] = ["tela", "mcp", "doctor"];

export function origemDaTela(tela: ContextoAmbi["tela"]): OrigemTurno {
  return tela === "mcp" ? "mcp" : tela === "doctor" ? "doctor" : "tela";
}

/** A tabela antiga de turnos não tem a coluna origem (migração simples, padrão "tela"). */
export function faltaColunaOrigem(colunas: ReadonlyArray<{ name: unknown }>): boolean {
  return !colunas.some((c) => c.name === "origem");
}

export type MensagemHistorico = { role: "user"; content: string } | { role: "assistant"; content: string };

/**
 * Últimos `n` turnos (em ordem do mais antigo ao mais novo) como mensagens do modelo.
 * Começa sempre por uma mensagem do médico e corta textos longos.
 */
export function ultimosTurnos(turnos: Turno[], n = TURNOS_CONTEXTO, textoMax = 2000): MensagemHistorico[] {
  const ultimos = turnos.filter((t) => t.texto.trim()).slice(-n);
  while (ultimos.length && ultimos[0]?.papel !== "medico") ultimos.shift();
  return ultimos.map((t) =>
    t.papel === "medico"
      ? { role: "user" as const, content: cortar(t.texto, textoMax) }
      : { role: "assistant" as const, content: cortar(t.texto, textoMax) },
  );
}

// ---------- contexto ----------

export function formatarFala(f: Pick<FalaAoVivo, "papel" | "nome" | "texto">): string {
  // O nome de quem não é médico nem paciente vem da sala, sem conferência: nunca entra cru.
  const quem = f.papel === "profissional" ? "Médico" : f.papel === "paciente" ? "Paciente" : "Outra pessoa";
  return `${quem}: ${cortar(f.texto.replace(/\s+/g, " ").trim(), 600)}`;
}

/**
 * Qual é a consulta atual: a que a tela indicou; sem indicação, a única em andamento (gravando ou
 * na sala).
 */
export function escolherConsultaAtual(consultas: ConsultaResumo[], id?: string | null): ConsultaResumo | null {
  if (id) return consultas.find((c) => c.id === id) ?? null;
  const ativas = consultas.filter((c) => c.fase === "gravando" || c.fase === "sala");
  return ativas.length === 1 ? (ativas[0] ?? null) : null;
}

export function montarContexto(e: {
  agora: Date;
  fuso: string;
  profissional: string;
  tela: ContextoAmbi["tela"];
  canal: ContextoAmbi["canal"];
  consultasHoje: ConsultaResumo[];
  consultaAtual: ConsultaResumo | null;
  falas: Array<Pick<FalaAoVivo, "papel" | "nome" | "texto">>;
}): ContextoAmbi {
  return {
    agora: agoraPorExtenso(e.agora, e.fuso),
    profissional: e.profissional,
    tela: e.tela,
    canal: e.canal,
    consultasHoje: e.consultasHoje,
    consultaAtual: e.consultaAtual,
    falasRecentes: e.consultaAtual ? e.falas.slice(-FALAS_CONTEXTO).map(formatarFala) : [],
  };
}

// ---------- ações da tela ----------

const id = z.string().regex(RE_CONSULTA_ID);

export const esquemaAcao = z.discriminatedUnion("tipo", [
  z.strictObject({ tipo: z.literal("abrir_consulta"), consultaId: id }),
  z.strictObject({ tipo: z.literal("gravar_ambiente"), consultaId: id }),
  z.strictObject({ tipo: z.literal("abrir_sala"), consultaId: id }),
  z.strictObject({ tipo: z.literal("mostrar_documentos"), consultaId: id }),
  z.strictObject({ tipo: z.literal("copiar_link"), consultaId: id }),
  z.strictObject({ tipo: z.literal("enviar_gravacao") }),
  z.strictObject({ tipo: z.literal("ir_para_consultas") }),
]);

export const TIPOS_ACAO = ["abrir_consulta", "gravar_ambiente", "abrir_sala", "mostrar_documentos", "copiar_link", "enviar_gravacao", "ir_para_consultas"] as const;
const TIPOS_SEM_CONSULTA = new Set(["enviar_gravacao", "ir_para_consultas"]);

/**
 * Valida uma ação pedida pelo modelo. Aceita `consultaId` sobrando nas ações sem consulta (o modelo
 * às vezes manda) e descarta. Com `idsPermitidos`, recusa consulta fora da lista.
 */
export function validarAcao(x: unknown, idsPermitidos?: ReadonlySet<string>): AcaoTela | null {
  if (!x || typeof x !== "object") return null;
  const o = x as Record<string, unknown>;
  const bruto = typeof o.tipo === "string" && TIPOS_SEM_CONSULTA.has(o.tipo) ? { tipo: o.tipo } : { tipo: o.tipo, consultaId: o.consultaId };
  const r = esquemaAcao.safeParse(bruto);
  if (!r.success) return null;
  const acao = r.data as AcaoTela;
  if (idsPermitidos && "consultaId" in acao && !idsPermitidos.has(acao.consultaId)) return null;
  return acao;
}

export function mesmaAcao(a: AcaoTela, b: AcaoTela): boolean {
  return a.tipo === b.tipo && ("consultaId" in a ? a.consultaId : "") === ("consultaId" in b ? b.consultaId : "");
}

/** Junta ações sem repetir, no máximo `max`. */
export function juntarAcoes(acoes: AcaoTela[], max = ACOES_MAX): AcaoTela[] {
  const saida: AcaoTela[] = [];
  for (const a of acoes) if (!saida.some((b) => mesmaAcao(a, b))) saida.push(a);
  return saida.slice(0, max);
}

// ---------- sugestões ----------

/** Primeiro objeto JSON do texto (ignora cercas de código, raciocínio e texto em volta). */
export function extrairJson(texto: string): unknown {
  const limpo = texto.replace(/<think>[\s\S]*?<\/think>/g, "");
  for (let inicio = limpo.indexOf("{"); inicio >= 0; inicio = limpo.indexOf("{", inicio + 1)) {
    let nivel = 0;
    let emTexto = false;
    let escape = false;
    for (let i = inicio; i < limpo.length; i++) {
      const c = limpo[i];
      if (emTexto) {
        if (escape) escape = false;
        else if (c === "\\") escape = true;
        else if (c === '"') emTexto = false;
        continue;
      }
      if (c === '"') emTexto = true;
      else if (c === "{") nivel++;
      else if (c === "}") {
        nivel--;
        if (nivel === 0) {
          try {
            return JSON.parse(limpo.slice(inicio, i + 1));
          } catch {
            break;
          }
        }
      }
    }
  }
  return null;
}

const esquemaSugestaoBruta = z.object({
  titulo: z.string().trim().min(2),
  detalhe: z.string().trim().optional().default(""),
  acao: z.unknown(),
});

/**
 * Valida a resposta do modelo `{ sugestoes: [...] }`: descarta item inválido, ação inválida ou com
 * consulta fora de hoje; no máximo 3; sem ações repetidas.
 */
export function validarSugestoes(json: unknown, consultas: ConsultaResumo[]): Sugestao[] {
  const lista = Array.isArray(json) ? json : json && typeof json === "object" ? (json as Record<string, unknown>).sugestoes : null;
  if (!Array.isArray(lista)) return [];
  const porId = new Map(consultas.map((c) => [c.id, c]));
  const ids = new Set(porId.keys());
  const saida: Sugestao[] = [];
  for (const item of lista) {
    const r = esquemaSugestaoBruta.safeParse(item);
    if (!r.success) continue;
    const acao = validarAcao(r.data.acao, ids);
    if (!acao || saida.some((s) => mesmaAcao(s.acao, acao))) continue;
    saida.push(montarSugestao(saida.length, r.data.titulo, r.data.detalhe, acao, porId));
    if (saida.length >= SUGESTOES_MAX) break;
  }
  return saida;
}

function montarSugestao(i: number, titulo: string, detalhe: string, acao: AcaoTela, porId: Map<string, ConsultaResumo>): Sugestao {
  const consulta = "consultaId" in acao ? porId.get(acao.consultaId) : undefined;
  return {
    id: `s${i + 1}-${acao.tipo}${"consultaId" in acao ? "-" + acao.consultaId : ""}`,
    titulo: cortar(titulo, 80),
    detalhe: cortar(detalhe, 140),
    ...(consulta?.iniciais ? { iniciais: consulta.iniciais } : {}),
    acao,
  };
}

/** Sugestões sem modelo, a partir das fases das consultas de hoje. */
export function sugestoesDeterministicas(consultas: ConsultaResumo[], agoraMs: number): Sugestao[] {
  type Cand = { prioridade: number; ordem: number; titulo: string; detalhe: string; acao: AcaoTela };
  const cands: Cand[] = [];
  for (const c of consultas) {
    const nome = primeiroNome(c.pacienteNome);
    const inicio = Date.parse(c.inicio);
    const ordem = Number.isFinite(inicio) ? inicio : 0;
    switch (c.fase) {
      case "sala":
        cands.push({ prioridade: 0, ordem, titulo: `Voltar à sala de ${nome}`, detalhe: "A sala de vídeo está aberta.", acao: { tipo: "abrir_consulta", consultaId: c.id } });
        break;
      case "gravando":
        cands.push({ prioridade: 0, ordem, titulo: `Voltar à consulta de ${nome}`, detalhe: "A gravação está em andamento.", acao: { tipo: "abrir_consulta", consultaId: c.id } });
        break;
      case "aberta":
        cands.push({ prioridade: 1, ordem, titulo: `Abrir a consulta de ${nome}`, detalhe: `Marcada para ${c.hora}. Pronta para começar.`, acao: { tipo: "abrir_consulta", consultaId: c.id } });
        break;
      case "agendada": {
        // Só as próximas: de 60 min atrás até 30 min à frente.
        if (Number.isFinite(inicio) && inicio - agoraMs <= 30 * 60_000 && agoraMs - inicio <= 60 * 60_000) {
          cands.push({ prioridade: 2, ordem, titulo: `Abrir a consulta de ${nome}`, detalhe: `Marcada para ${c.hora}.`, acao: { tipo: "abrir_consulta", consultaId: c.id } });
        }
        break;
      }
      case "falhou":
        cands.push({ prioridade: 3, ordem, titulo: `Ver a consulta de ${nome}`, detalhe: c.aviso ? cortar(c.aviso, 140) : "Algo parou no caminho dos documentos.", acao: { tipo: "abrir_consulta", consultaId: c.id } });
        break;
      case "pronta":
        cands.push({ prioridade: 4, ordem: -ordem, titulo: `Revisar os documentos de ${nome}`, detalhe: "Os documentos estão prontos.", acao: { tipo: "mostrar_documentos", consultaId: c.id } });
        break;
      case "preparo":
        break;
    }
  }
  cands.sort((a, b) => a.prioridade - b.prioridade || a.ordem - b.ordem);
  const porId = new Map(consultas.map((c) => [c.id, c]));
  const saida: Sugestao[] = [];
  for (const k of cands) {
    if (saida.some((s) => mesmaAcao(s.acao, k.acao))) continue;
    saida.push(montarSugestao(saida.length, k.titulo, k.detalhe, k.acao, porId));
    if (saida.length >= SUGESTOES_MAX) break;
  }
  if (saida.length === 0) {
    saida.push(
      consultas.length
        ? montarSugestao(0, "Ver as consultas de hoje", `${consultas.length} ${consultas.length === 1 ? "consulta" : "consultas"} na agenda.`, { tipo: "ir_para_consultas" }, porId)
        : montarSugestao(0, "Enviar uma gravação", "Nenhuma consulta na agenda de hoje.", { tipo: "enviar_gravacao" }, porId),
    );
  }
  return saida;
}

// ---------- acompanhamento ----------

export interface Acompanhada {
  consultaId: string;
  /** Milissegundos desde 1970. */
  desde: number;
}

/** Tira da lista as consultas acompanhadas há mais de 3 horas. */
export function acompanhadasValidas(lista: Acompanhada[], agoraMs: number): Acompanhada[] {
  return lista.filter((a) => agoraMs - a.desde < ACOMPANHAR_MAX_MS);
}

// ---------- falas ao vivo ----------

const esquemaFala = z.object({
  em: z.number().finite(),
  papel: z.enum(["profissional", "paciente", "outro"]),
  nome: z.string().optional().default(""),
  texto: z.string(),
});

/** Valida uma fala que chegou da sala; null se vazia ou malformada. */
export function validarFala(f: unknown): FalaAoVivo | null {
  const r = esquemaFala.safeParse(f);
  if (!r.success) return null;
  const texto = r.data.texto.replace(/\s+/g, " ").trim();
  if (!texto) return null;
  return { em: r.data.em, papel: r.data.papel, nome: cortar(r.data.nome.trim(), 120), texto: cortar(texto, 2000) };
}
