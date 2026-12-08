// Lógica da tela do paciente, sem DOM: ler as respostas da API, escolher títulos e frases, traduzir
// os erros da sala e decidir o próximo passo. Testada em Node (test/paciente-tela.spec.ts).
import type { EstadoSala, RespostaEntrar, RespostaSala } from "../src/paciente/tipos";

/** Onde a tela está. Os estados da API mais os da sala neste aparelho. */
export type Etapa =
  | "carregando"
  | "sem_consulta"
  | "verificando"
  | "fechada"
  | "pagamento"
  | "antes"
  | "entrando"
  | "espera"
  | "sala"
  | "saiu";

export interface Medico {
  tratamento: string;
  iniciais: string;
}

export const MEDICO_PADRAO: Medico = { tratamento: "Dr. Gustavo", iniciais: "GM" };

/** "o Dr. Gustavo", "a Dra. Ana" (com maiúscula no começo da frase). */
export function oMedico(m: Medico, maiuscula = false): string {
  const a = /^dra\b/i.test(m.tratamento) ? "a" : "o";
  return `${maiuscula ? a.toUpperCase() : a} ${m.tratamento}`;
}

/** Lê o meta "ambiance-profissional" (JSON) que o worker preenche. */
export function lerMedico(conteudo: string | null | undefined): Medico {
  if (!conteudo || conteudo.includes("__PROFISSIONAL__")) return MEDICO_PADRAO;
  try {
    const o = JSON.parse(conteudo) as Record<string, unknown>;
    const t = typeof o.tratamento === "string" && o.tratamento.trim() ? o.tratamento.trim().slice(0, 60) : MEDICO_PADRAO.tratamento;
    const i = typeof o.iniciais === "string" && /^[A-Za-zÀ-ÿ]{1,3}$/.test(o.iniciais.trim()) ? o.iniciais.trim() : MEDICO_PADRAO.iniciais;
    return { tratamento: t, iniciais: i };
  } catch {
    return MEDICO_PADRAO;
  }
}

const ESTADOS: readonly EstadoSala[] = ["sem_consulta", "verificando", "espera", "fechada", "pagamento", "pode_entrar"];

const txt = (v: unknown, max: number): string | undefined => (typeof v === "string" && v.trim() && v.length <= max ? v.trim() : undefined);

/** Valida GET api/sala (ou o `sala` de um erro). Resposta estranha vira "verificando". */
export function lerSala(v: unknown): RespostaSala {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const estado = ESTADOS.includes(o.estado as EstadoSala) ? (o.estado as EstadoSala) : "verificando";
  const r: RespostaSala = { estado, mensagem: txt(o.mensagem, 400) ?? "Não deu para conferir a sua consulta agora. Tentando de novo." };
  const titulo = txt(o.titulo, 200);
  if (titulo) r.titulo = titulo;
  const inicio = txt(o.inicio, 40);
  if (inicio) r.inicio = inicio;
  const hora = txt(o.hora, 5);
  if (hora && /^\d{2}:\d{2}$/.test(hora)) r.hora = hora;
  const data = txt(o.data, 5);
  if (data && /^\d{1,2}\/\d{1,2}$/.test(data)) r.data = data;
  if (typeof o.hoje === "boolean") r.hoje = o.hoje;
  if (estado === "pagamento") {
    const p = o.pagamento && typeof o.pagamento === "object" ? (o.pagamento as Record<string, unknown>) : {};
    const link = txt(p.link, 2000);
    r.pagamento = { link: link && /^https:\/\//i.test(link) ? link : null, valor: txt(p.valor, 40) ?? null };
  }
  return r;
}

/** Valida POST api/entrar. */
export function lerEntrada(v: unknown): RespostaEntrar | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.meetingId !== "string" || !o.meetingId || typeof o.authToken !== "string" || !o.authToken) return null;
  return { meetingId: o.meetingId, authToken: o.authToken };
}

/** Etapa da tela para cada situação vinda da API. "espera" antes do clique ainda é "antes". */
export function etapaDaSala(estado: EstadoSala, jaPediuParaEntrar: boolean): Etapa {
  switch (estado) {
    case "pode_entrar":
      return jaPediuParaEntrar ? "entrando" : "antes";
    case "espera":
      return jaPediuParaEntrar ? "espera" : "antes";
    default:
      return estado;
  }
}

/** O que fazer quando a conferência da sala de espera volta. */
export function passoDaEspera(estado: EstadoSala): "entrar" | "esperar" | "mostrar" {
  if (estado === "pode_entrar") return "entrar";
  if (estado === "espera" || estado === "verificando") return "esperar";
  return "mostrar";
}

/** Quando da consulta: "10:30" hoje, "8/12, 10:30" outro dia; vazio sem horário. */
export function quando(s: RespostaSala | null): string {
  if (!s?.hora) return "";
  return s.hoje === false && s.data ? `${s.data}, ${s.hora}` : s.hora;
}

export interface Textos {
  titulo: string;
  subtitulo: string;
}

/** Título e subtítulo de cada etapa (desenho docs/canvas/Clientes.dc.html). */
export function textosDa(etapa: Etapa, s: RespostaSala | null, m: Medico, saida?: string | null): Textos {
  const q = quando(s);
  const titulo = s?.hora ? (s.hoje === false ? "Sua consulta" : "Sua consulta de hoje") : "Sua consulta";
  switch (etapa) {
    case "carregando":
      return { titulo: "Sua consulta", subtitulo: "Conferindo a sua consulta." };
    case "antes":
    case "entrando":
      return {
        titulo,
        subtitulo: `${q ? `${q}, com` : "Com"} ${oMedico(m)}. Confira a câmera e o microfone antes de entrar.`,
      };
    case "espera":
      return { titulo: "Na sala de espera", subtitulo: `${oMedico(m, true)} já sabe que você chegou e vai deixar você entrar.` };
    case "sala":
      return { titulo: "Na consulta", subtitulo: `Com ${oMedico(m)}.` };
    case "saiu":
      return { titulo: "Você saiu da sala", subtitulo: saida || "Se precisar voltar, toque em Entrar de novo." };
    case "pagamento":
      return { titulo, subtitulo: s?.mensagem ?? "Falta pagar a consulta para entrar na sala." };
    case "fechada":
      return { titulo, subtitulo: s?.mensagem ?? "A sala está fechada agora. Ela abre na hora da consulta." };
    case "verificando":
      return { titulo: "Sua consulta", subtitulo: s?.mensagem ?? "Não deu para conferir a sua consulta agora. Tentando de novo." };
    case "sem_consulta":
      return { titulo: "Sua consulta", subtitulo: s?.mensagem ?? "Ainda não há sala de consulta para você." };
  }
}

/** Frase curta para leitores de tela quando a etapa muda. */
export function anuncioDa(etapa: Etapa, m: Medico): string {
  switch (etapa) {
    case "antes":
      return "Pronto para entrar na sala.";
    case "entrando":
      return "Entrando na sala.";
    case "espera":
      return `Você está na sala de espera. ${oMedico(m, true)} vai deixar você entrar.`;
    case "sala":
      return `Você entrou na consulta com ${oMedico(m)}.`;
    case "saiu":
      return "Você saiu da sala.";
    case "pagamento":
      return "Falta pagar a consulta.";
    case "fechada":
      return "A sala está fechada.";
    case "verificando":
      return "Conferindo a sua consulta.";
    case "sem_consulta":
      return "Não há sala de consulta para você agora.";
    case "carregando":
      return "";
  }
}

/** Por que a sala acabou, a partir do estado de saída do SDK. null = o próprio paciente saiu. */
export function frasesDeSaida(estado: string, m: Medico): string | null {
  switch (estado) {
    case "left":
      return null;
    case "ended":
      return `${oMedico(m, true)} encerrou a consulta.`;
    case "kicked":
      return `${oMedico(m, true)} fechou a sala.`;
    case "rejected":
      return `${oMedico(m, true)} não liberou a entrada agora. Tente de novo em instantes.`;
    case "failed":
    case "disconnected":
      return "A conexão com a sala caiu. Confira a internet e entre de novo.";
    default:
      return "A sala fechou. Se precisar voltar, toque em Entrar de novo.";
  }
}

/** Frase para o paciente a partir do erro do SDK (códigos da documentação "Error codes"). */
export function mensagemDaSala(e: unknown): string {
  const codigo = String((e as { code?: unknown } | null)?.code ?? "");
  switch (codigo) {
    case "0004":
      return "A sua entrada venceu. Toque em Entrar na sala de novo.";
    case "0010":
      return "Este navegador não abre a sala. Use o Chrome, o Edge ou o Safari atualizados.";
    case "0011":
    case "0012":
    case "0014":
      return "A conexão com a sala falhou. Confira a internet e tente de novo.";
    case "0013":
      return "Muitas tentativas seguidas. Espere um pouco e tente de novo.";
    case "1206":
      return "A sala está cheia agora. Tente de novo em instantes.";
    case "1102":
    case "1603":
      return "Nenhum microfone encontrado. Conecte um microfone e tente de novo.";
    case "1604":
      return "Nenhuma câmera encontrada. Você pode entrar só com o microfone.";
    case "1103":
    case "1602":
      return "O navegador não deixou usar o microfone ou a câmera. Libere o acesso para esta página e tente de novo.";
    case "1605":
      return "O microfone ou a câmera está em uso por outro programa. Feche o outro programa e tente de novo.";
    case "1606":
    case "1607":
      return "O microfone ou a câmera desconectou. Confira o aparelho e tente de novo.";
    case "1608":
      return "Não deu para trocar o aparelho. Escolha outro.";
    default:
      return "Não deu para entrar na sala. Tente de novo.";
  }
}

/** Erro do getUserMedia (prévia antes de entrar) para o paciente. */
export function mensagemDaPrevia(nome: string): string {
  switch (nome) {
    case "NotAllowedError":
    case "SecurityError":
      return "O navegador não deixou usar a câmera e o microfone. Libere o acesso para esta página e toque em Tentar de novo.";
    case "NotFoundError":
    case "OverconstrainedError":
      return "Nenhuma câmera ou microfone encontrado. Conecte um aparelho e toque em Tentar de novo.";
    case "NotReadableError":
    case "AbortError":
      return "A câmera ou o microfone está em uso por outro programa. Feche o outro programa e toque em Tentar de novo.";
    default:
      return "Não deu para ligar a câmera e o microfone. Toque em Tentar de novo.";
  }
}

/** Mesma conferência do SDK (participants.pip.isSupported): navegador Chromium com Picture-in-Picture. */
export function pipSuportado(w: { chrome?: unknown; document?: { pictureInPictureEnabled?: boolean } }): boolean {
  return !!w.chrome && w.document?.pictureInPictureEnabled === true;
}

export interface OpcoesInit {
  authToken: string;
  defaults: {
    audio: boolean;
    video: boolean;
    pip?: { autoInit: true; width: 1280; height: 720 };
  };
}

/** Opções do RealtimeKitClient.init: a escolha de microfone e câmera e a janela flutuante preparada. */
export function opcoesDoInit(authToken: string, p: { audio: boolean; video: boolean; pip: boolean }): OpcoesInit {
  return {
    authToken,
    defaults: {
      audio: p.audio,
      video: p.video,
      ...(p.pip ? { pip: { autoInit: true as const, width: 1280 as const, height: 720 as const } } : {}),
    },
  };
}

interface Pessoa {
  id: string;
  name?: string;
  flags?: { readonly [k: string]: unknown } | null;
}

/** Quem aparece grande: a primeira pessoa visível (sem agentes ocultos nem o gravador). */
export function principal<P extends Pessoa>(ps: P[]): P | null {
  return ps.find((p) => !p.flags?.hiddenParticipant && !p.flags?.recorder) ?? null;
}

/** Nome de um aparelho na lista; sem rótulo (antes da permissão), um nome com número. */
export function nomeDoAparelho(label: string | undefined, tipo: "camera" | "microfone", i: number): string {
  const l = (label ?? "").trim();
  if (l) return l;
  return `${tipo === "camera" ? "Câmera" : "Microfone"} ${i + 1}`;
}

/** Intervalo da próxima conferência: 5 s na espera; mais devagar quando a conferência falha seguido. */
export function intervaloDaConferencia(falhasSeguidas: number): number {
  if (falhasSeguidas <= 0) return 5000;
  return Math.min(30000, 5000 * 2 ** Math.min(falhasSeguidas, 3));
}
