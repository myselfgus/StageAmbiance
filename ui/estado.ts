// Lógica pura da tela: rotas, nomes, textos e leitura tolerante das respostas da API.
// Sem DOM aqui: os testes (test/ui*.spec.ts) rodam em Node.
import type {
  AcaoTela,
  ConsultaResumo,
  Documento,
  Fase,
  Preparo,
  RespostaAgente,
  Sugestao,
  TipoDocumento,
} from "../src/contratos";

/** Quem usa a tela. O contrato ainda não traz o médico; ver pedido no relatório do módulo G. */
/** Quem usa o Ambiance: vem do worker numa meta tag (nome de tratamento e iniciais). */
export const MEDICO: { tratamento: string; iniciais: string } = lerProfissional();

function lerProfissional(): { tratamento: string; iniciais: string } {
  const padrao = { tratamento: "Dr. Gustavo", iniciais: "GM" };
  // estado.ts também roda nos testes em Node, sem DOM.
  const doc = (globalThis as { document?: { querySelector(s: string): { getAttribute(n: string): string | null } | null } }).document;
  if (!doc) return padrao;
  try {
    const bruto = doc.querySelector('meta[name="ambiance-profissional"]')?.getAttribute("content") ?? "";
    const p = JSON.parse(bruto) as { tratamento?: unknown; iniciais?: unknown };
    const tratamento = typeof p.tratamento === "string" && p.tratamento.trim() ? p.tratamento.trim() : padrao.tratamento;
    const iniciais = typeof p.iniciais === "string" && /^[A-ZÀ-Ý]{1,3}$/.test(p.iniciais) ? p.iniciais : padrao.iniciais;
    return { tratamento, iniciais };
  } catch {
    return padrao;
  }
}

// ---------- Rotas ----------

export type Rota =
  | { tela: "inicio" }
  | { tela: "consultas" }
  | { tela: "consulta"; id: string };

const ID_RE = /^[A-Za-z0-9_-]{6,80}$/;

/** Lê a rota a partir do caminho da página e da pasta da <base>. */
export function rotaDoCaminho(caminho: string, pastaBase: string): Rota {
  let resto = caminho.startsWith(pastaBase) ? caminho.slice(pastaBase.length) : caminho.replace(/^\//, "");
  resto = resto.replace(/\/+$/, "");
  if (resto === "" || resto === "inicio") return { tela: "inicio" };
  if (resto === "consultas") return { tela: "consultas" };
  const m = /^consulta\/([^/]+)$/.exec(resto);
  if (m && m[1]) {
    const id = decodeURIComponent(m[1]);
    if (ID_RE.test(id)) return { tela: "consulta", id };
  }
  return { tela: "inicio" };
}

/** Endereço relativo à <base> (nunca começa com "/"). */
export function enderecoDaRota(r: Rota): string {
  if (r.tela === "inicio") return "./";
  if (r.tela === "consultas") return "consultas";
  return "consulta/" + encodeURIComponent(r.id);
}

export function mesmaRota(a: Rota, b: Rota): boolean {
  if (a.tela !== b.tela) return false;
  return a.tela !== "consulta" || (b.tela === "consulta" && a.id === b.id);
}

// ---------- Nomes e textos ----------

export function primeiroNome(nome: string): string {
  return (nome.trim().split(/\s+/)[0] ?? "").trim() || nome;
}

export function iniciaisDe(nome: string): string {
  const partes = nome.trim().split(/\s+/).filter((p) => p.length > 1 || /[A-ZÀ-Ý]/.test(p));
  const a = partes[0]?.[0] ?? "";
  const b = partes.length > 1 ? (partes[partes.length - 1]?.[0] ?? "") : "";
  return (a + b).toUpperCase() || "?";
}

/** 0 → "00:00"; 3725 → "1:02:05". */
export function formatarTempo(segundos: number): string {
  const s = Math.max(0, Math.floor(segundos));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const dois = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${dois(m)}:${dois(ss)}` : `${dois(m)}:${dois(ss)}`;
}

export function saudacao(hora: number): string {
  if (hora >= 5 && hora < 12) return `Bom dia, ${MEDICO.tratamento}.`;
  if (hora >= 12 && hora < 18) return `Boa tarde, ${MEDICO.tratamento}.`;
  return `Boa noite, ${MEDICO.tratamento}.`;
}

export function textoModalidade(c: Pick<ConsultaResumo, "modalidade">): string {
  return c.modalidade === "online" ? "teleconsulta" : "presencial";
}

/** "Hoje às 10:30, teleconsulta" */
export function quandoDaConsulta(c: Pick<ConsultaResumo, "hora" | "modalidade">): string {
  return `Hoje às ${c.hora}, ${textoModalidade(c)}`;
}

/** Cor do ponto na lista, pela fase. */
export function corDaFase(f: Fase, agora = false): string {
  switch (f) {
    case "gravando":
    case "sala":
      return "var(--ao-vivo)";
    case "preparo":
      return "var(--sinal-ambar)";
    case "pronta":
      return "var(--sinal-verde)";
    case "falhou":
      return "var(--sinal-vermelho)";
    case "aberta":
      return "var(--acento)";
    default:
      return agora ? "var(--acento)" : "var(--zinco-300)";
  }
}

/** Frase de apoio da abertura, a partir das consultas de hoje. */
export function apoioDoDia(consultas: ConsultaResumo[], agoraMs: number): string {
  const vivas = consultas.filter((c) => c.fase === "gravando" || c.fase === "sala");
  if (vivas[0]) return `A consulta da ${primeiroNome(vivas[0].pacienteNome)} está em andamento.`;
  const prontas = consultas.filter((c) => c.fase === "pronta").length;
  const proximas = consultas
    .filter((c) => c.fase === "agendada" || c.fase === "aberta")
    .filter((c) => Date.parse(c.inicio) >= agoraMs - 30 * 60_000)
    .sort((a, b) => Date.parse(a.inicio) - Date.parse(b.inicio));
  const p = proximas[0];
  if (p) {
    const qtd = consultas.length === 1 ? "Uma consulta hoje." : `${consultas.length} consultas hoje.`;
    return `${qtd} A próxima é ${primeiroNome(p.pacienteNome)}, às ${p.hora}.`;
  }
  if (consultas.length === 0) return "Nenhuma consulta marcada para hoje.";
  if (prontas > 0) return prontas === 1 ? "Os documentos de uma consulta estão prontos." : `Os documentos de ${prontas} consultas estão prontos.`;
  return "As consultas de hoje já passaram.";
}

// ---------- Fase vista na tela ----------

/**
 * O que a consulta mostra. `ativa` diz se este aparelho está gravando ou na sala desta consulta.
 * - escolher: as três escolhas
 * - gravando / sala: a gravação em andamento neste aparelho
 * - interrompida: o servidor diz que grava, mas não há gravação neste aparelho
 * - preparo: transcrição e documentos a caminho
 * - documentos: prontos
 */
export type Vista = "escolher" | "gravando" | "sala" | "interrompida" | "preparo" | "documentos" | "falhou";

export function vistaDaConsulta(c: Pick<ConsultaResumo, "fase">, ativa: "ambiente" | "video" | null): Vista {
  if (ativa === "ambiente") return "gravando";
  if (ativa === "video") return "sala";
  switch (c.fase) {
    case "gravando":
    case "sala":
      return "interrompida";
    case "preparo":
      return "preparo";
    case "pronta":
      return "documentos";
    case "falhou":
      return "falhou";
    default:
      return "escolher";
  }
}

/** Passo da animação do preparo (0..12): as barras viram linhas conforme avança. */
export function passoDoPreparo(p: Pick<Preparo, "transcricao" | "documentos"> | null, tique: number): number {
  if (!p) return tique % 4;
  if (p.documentos === "prontos") return 12;
  if (p.transcricao === "pronta" || p.documentos === "escrevendo") return 7 + (tique % 5);
  if (p.transcricao === "transcrevendo") return 2 + (tique % 5);
  return tique % 3;
}

// ---------- Documentos ----------

const ORDEM_DOC: TipoDocumento[] = [
  "nota",
  "receita",
  "exames",
  "atestado",
  "encaminhamento",
  "laudo",
  "relatorio",
  "outro",
  "transcricao",
];

/** Ordem fixa: nota, receita, exames, os outros, e a transcrição por último. */
export function ordenarDocumentos(docs: Documento[]): Documento[] {
  return docs
    .map((d, i) => ({ d, i }))
    .sort((a, b) => {
      const pa = ORDEM_DOC.indexOf(a.d.tipo);
      const pb = ORDEM_DOC.indexOf(b.d.tipo);
      return (pa < 0 ? 99 : pa) - (pb < 0 ? 99 : pb) || a.i - b.i;
    })
    .map((x) => x.d);
}

/** Nome curto para os chips do celular. */
export function nomeCurtoDoDocumento(d: Documento): string {
  if (d.tipo === "exames") return "Exames";
  return d.titulo;
}

export function nomeDoArquivoPdf(d: Documento, paciente: string, dia: string): string {
  const limpar = (s: string) =>
    s
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^A-Za-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .toLowerCase();
  return [limpar(d.titulo), limpar(paciente), dia].filter(Boolean).join("_");
}

// ---------- Ações pedidas pelo agente ----------

/** Rótulo do botão que executa a ação (diz o que acontece). */
export function rotuloDaAcao(a: AcaoTela, consultas: ConsultaResumo[]): string {
  const nome = (id: string) => {
    const c = consultas.find((x) => x.id === id);
    return c ? primeiroNome(c.pacienteNome) : null;
  };
  switch (a.tipo) {
    case "abrir_consulta": {
      const n = nome(a.consultaId);
      return n ? `Abrir a consulta de ${n}` : "Abrir a consulta";
    }
    case "gravar_ambiente": {
      const n = nome(a.consultaId);
      return n ? `Gravar a consulta de ${n}` : "Gravar o ambiente";
    }
    case "abrir_sala": {
      const n = nome(a.consultaId);
      return n ? `Abrir a sala de ${n}` : "Abrir a sala de vídeo";
    }
    case "mostrar_documentos": {
      const n = nome(a.consultaId);
      return n ? `Ver os documentos de ${n}` : "Ver os documentos";
    }
    case "copiar_link": {
      const n = nome(a.consultaId);
      return n ? `Copiar o link de ${n}` : "Copiar o link do paciente";
    }
    case "enviar_gravacao":
      return "Enviar uma gravação";
    case "ir_para_consultas":
      return "Ver as consultas de hoje";
  }
}

// ---------- Leitura tolerante das respostas ----------

function ehObjeto(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function texto(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v : null;
}

export function lerAcao(v: unknown): AcaoTela | null {
  if (!ehObjeto(v)) return null;
  const id = texto(v.consultaId);
  switch (v.tipo) {
    case "abrir_consulta":
    case "gravar_ambiente":
    case "abrir_sala":
    case "mostrar_documentos":
    case "copiar_link":
      return id ? { tipo: v.tipo, consultaId: id } : null;
    case "enviar_gravacao":
      return { tipo: "enviar_gravacao" };
    case "ir_para_consultas":
      return { tipo: "ir_para_consultas" };
    default:
      return null;
  }
}

export function lerSugestoes(v: unknown): Sugestao[] {
  const lista = Array.isArray(v) ? v : ehObjeto(v) && Array.isArray(v.sugestoes) ? v.sugestoes : [];
  const out: Sugestao[] = [];
  for (const s of lista) {
    if (!ehObjeto(s)) continue;
    const titulo = texto(s.titulo);
    const acao = lerAcao(s.acao);
    if (!titulo || !acao) continue;
    const sug: Sugestao = { id: texto(s.id) ?? titulo, titulo, detalhe: texto(s.detalhe) ?? "", acao };
    const ini = texto(s.iniciais);
    if (ini) sug.iniciais = ini;
    out.push(sug);
    if (out.length === 3) break;
  }
  return out;
}

export interface RespostaLida extends RespostaAgente {
  /** O que foi entendido do áudio, se a API devolver. */
  ouvido?: string;
}

export function lerResposta(v: unknown): RespostaLida {
  if (!ehObjeto(v)) return { texto: "", acoes: [] };
  const r: RespostaLida = {
    texto: texto(v.texto) ?? "",
    acoes: Array.isArray(v.acoes) ? v.acoes.map(lerAcao).filter((a): a is AcaoTela => a !== null) : [],
  };
  const apoio = texto(v.apoio);
  if (apoio) r.apoio = apoio;
  const ouvido = texto(v.ouvido) ?? texto(v.transcricao) ?? texto(v.pergunta);
  if (ouvido) r.ouvido = ouvido;
  return r;
}

export interface PacienteAchado {
  nome: string;
  slug: string | null;
  userId: string | null;
}

export function lerPacientes(v: unknown): PacienteAchado[] {
  const lista = Array.isArray(v) ? v : ehObjeto(v) && Array.isArray(v.pacientes) ? v.pacientes : [];
  const out: PacienteAchado[] = [];
  for (const p of lista) {
    if (!ehObjeto(p)) continue;
    const nome = texto(p.nome) ?? texto(p.pacienteNome) ?? texto(p.name);
    if (!nome) continue;
    const slug = texto(p.slug);
    const userId = texto(p.userId) ?? texto(p.user_id) ?? texto(p.id);
    if (!slug && !userId) continue;
    out.push({ nome, slug, userId });
  }
  return out;
}

/** A API pode devolver a consulta solta ou dentro de { consulta }. */
export function lerConsulta(v: unknown): ConsultaResumo | null {
  const c = ehObjeto(v) && ehObjeto(v.consulta) ? v.consulta : v;
  if (!ehObjeto(c) || !texto(c.id) || typeof c.pacienteNome !== "string") return null;
  return c as unknown as ConsultaResumo;
}

export function lerLink(v: unknown): string | null {
  if (typeof v === "string") return texto(v);
  if (!ehObjeto(v)) return null;
  return texto(v.link) ?? texto(v.linkPaciente) ?? texto(v.url);
}

/** Filtro da busca: sem acento e sem caixa. */
export function normalizar(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();
}

export function combinaBusca(nome: string, busca: string): boolean {
  const b = normalizar(busca);
  return !b || normalizar(nome).includes(b);
}

/**
 * Aviso quando a sala termina sem o médico ter encerrado. null: saída normal (ele mesmo saiu, ou
 * foi para outra sala). "disconnected" e "failed" são a conexão que caiu.
 */
export function avisoDeSaida(estado: string): string | null {
  switch (estado) {
    case "failed":
    case "disconnected":
      return "A conexão com a sala caiu. A cópia de segurança continua neste aparelho.";
    case "ended":
    case "kicked":
      return "A sala foi fechada. A cópia de segurança continua neste aparelho.";
    default:
      return null;
  }
}
