/**
 * Núcleo do Ambiance: as operações da consulta, sobre os outros workers. A API HTTP (api/rotas.ts),
 * as ferramentas do AmbiAgent (agentes/ferramentas.ts), o MCP (mcp/servidor.ts) e o AmbianceRPC
 * (index.ts) chamam só daqui. Nada aqui importa "agents" direto: os agentes vêm por agentes/acesso.ts.
 *
 * Cada função lança Falha (nucleo/falha.ts) com mensagem para o médico quando não dá.
 */
import { ambi, sala } from "../agentes/acesso";
import type {
  ConsultaResumo,
  CopiaRecebida,
  Documentos,
  Entrada,
  Fase,
  Hoje,
  LinhaGravacao,
  ModoSala,
  PedidoPlanoEnvio,
  PlanoEnvio,
  Preparo,
} from "../contratos";
import type { Env } from "../env";
import { agenda, type ConsultaAgenda, clientes, erroDe, tele, WTM_BASE, wsm, wtmApi } from "../servicos";
import { MAX_NUMERO_PEDACO, guardar, proximoPedaco } from "./copia";
import { diaNoFuso, horaNoFuso, intervaloDoDia } from "./datas";
import { entrarComPreset } from "./entrada-voz";
import { Falha } from "./falha";
import { calcularPreparo, LIMITE_TRANSCRICOES, mapearDocumentos } from "./preparo";
import { type LinhaTranscricao, listarTranscricoes, textoDaTranscricao } from "./transcricao";

const JANELA_AGORA_MS = 30 * 60_000;

const MSG = {
  agenda: "A agenda não respondeu. Tente de novo em instantes.",
  cadastro: "O cadastro dos pacientes não respondeu. Tente de novo em instantes.",
  transcricao: "Não deu para ver a transcrição agora. Tente de novo em instantes.",
  naoEncontrada: "Consulta não encontrada.",
} as const;

const log = (evento: string, dados: Record<string, unknown>) => console.error(JSON.stringify({ evento, ...dados }));

const fuso = (env: Env) => env.TIMEZONE || "America/Sao_Paulo";

// ---------- leitura da agenda e do cadastro ----------

async function consultaOu404(env: Env, id: string): Promise<ConsultaAgenda> {
  let c: ConsultaAgenda | null;
  try {
    c = await agenda(env).getAppointment(id);
  } catch (e) {
    log("agenda_falhou", { op: "getAppointment", consulta: id, erro: erroDe(e) });
    throw new Falha(502, MSG.agenda);
  }
  if (!c) throw new Falha(404, MSG.naoEncontrada);
  return c;
}

/** Erro do dr-agenda ao abrir → mensagem para o médico. */
function falhaAoAbrir(e: unknown, naoEncontrado: string): Falha {
  if (e instanceof Falha) return e;
  const m = erroDe(e).toLowerCase();
  if (m.includes("cancelada")) return new Falha(409, "Esta consulta foi cancelada.");
  if (m.includes("sem paciente")) return new Falha(409, "A consulta não tem paciente cadastrado. Ligue o paciente a ela na agenda.");
  if (m.includes("sala do paciente")) return new Falha(502, "A sala do paciente não respondeu. Tente de novo em instantes.");
  if (m.includes("não encontrad") || m.includes("nao encontrad") || m.includes("not found")) return new Falha(404, naoEncontrado);
  return new Falha(502, MSG.agenda);
}

interface Cadastro {
  slug: string | null;
  userId: string | null;
  nome: string | null;
}

/** Pasta e nome do paciente: pelo user_id da consulta, ou pela sala (meeting_id). Lança se o cadastro não respondeu. */
async function cadastroDe(env: Env, c: ConsultaAgenda): Promise<Cadastro> {
  if (c.user_id) {
    const l = await clientes(env).get(c.user_id);
    if (l) return { slug: l.slug || null, userId: l.user_id || c.user_id, nome: l.nome || null };
  }
  if (c.meeting_id) {
    const b = await clientes(env).byMeeting(c.meeting_id);
    if (b) return { slug: b.slug || null, userId: b.userId || null, nome: b.nome || null };
  }
  return { slug: null, userId: c.user_id ?? null, nome: null };
}

async function cadastroOu502(env: Env, c: ConsultaAgenda): Promise<Cadastro> {
  try {
    return await cadastroDe(env, c);
  } catch (e) {
    log("cadastro_falhou", { consulta: c.id, erro: erroDe(e) });
    throw new Falha(502, MSG.cadastro);
  }
}

async function cadastroTolerante(env: Env, c: ConsultaAgenda): Promise<{ cadastro: Cadastro; falhou: boolean }> {
  try {
    return { cadastro: await cadastroDe(env, c), falhou: false };
  } catch (e) {
    log("cadastro_falhou", { consulta: c.id, erro: erroDe(e) });
    return { cadastro: { slug: null, userId: c.user_id ?? null, nome: null }, falhou: true };
  }
}

// ---------- fase e situação ----------

export function iniciais(nome: string): string {
  const fora = new Set(["de", "da", "do", "das", "dos", "e"]);
  const partes = nome
    .trim()
    .split(/[\s._-]+/)
    .filter((p) => p && !fora.has(p.toLowerCase()));
  if (partes.length >= 2) return ((partes[0]?.[0] ?? "") + (partes[partes.length - 1]?.[0] ?? "")).toUpperCase();
  return (partes[0] ?? "").slice(0, 2).toUpperCase() || "?";
}

const modalidadeDe = (c: ConsultaAgenda) => (c.modality === "presencial" ? "presencial" : "online");

interface Situacao {
  fase: Fase;
  situacao: string;
  aviso?: string;
}

/** Fase de uma consulta que ainda não foi encerrada. */
export function faseAntesDoFim(c: ConsultaAgenda, agora: number): Situacao {
  if (c.session_opened_at) {
    if (c.rtk_session_id) return modalidadeDe(c) === "presencial" ? { fase: "gravando", situacao: "Gravando" } : { fase: "sala", situacao: "Na sala" };
    return { fase: "aberta", situacao: "Aberta" };
  }
  if (c.status === "no_show" || c.nao_realizada) return { fase: "agendada", situacao: "Não realizada" };
  if (c.status === "done") return { fase: "agendada", situacao: "Realizada" };
  const inicio = new Date(c.starts_at).getTime();
  if (!Number.isFinite(inicio)) return { fase: "agendada", situacao: "Mais tarde" };
  const diferenca = inicio - agora;
  if (Math.abs(diferenca) <= JANELA_AGORA_MS) return { fase: "agendada", situacao: "Agora" };
  return diferenca > 0 ? { fase: "agendada", situacao: "Mais tarde" } : { fase: "agendada", situacao: "Passou do horário" };
}

/** Fase de uma consulta encerrada, a partir do preparo. */
export function faseDepoisDoFim(p: Preparo): Situacao {
  if (p.documentos === "prontos") return { fase: "pronta", situacao: "Documentos prontos" };
  if (p.transcricao === "falhou") return { fase: "falhou", situacao: "Transcrição não ficou pronta", ...(p.aviso ? { aviso: p.aviso } : {}) };
  if (p.documentos === "falhou") return { fase: "falhou", situacao: "Documentos não ficaram prontos", ...(p.aviso ? { aviso: p.aviso } : {}) };
  if (p.transcricao === "pronta") return { fase: "preparo", situacao: "Escrevendo os documentos" };
  return { fase: "preparo", situacao: "Transcrevendo" };
}

const ENCERRADA_SEM_DADOS: Situacao = { fase: "preparo", situacao: "Encerrada" };

function montarResumo(env: Env, c: ConsultaAgenda, cad: Cadastro, s: Situacao): ConsultaResumo {
  const nome = c.person_name?.trim() || cad.nome || c.title?.trim() || "Paciente";
  return {
    id: c.id,
    pacienteNome: nome,
    iniciais: iniciais(nome),
    slug: cad.slug,
    userId: cad.userId,
    inicio: c.starts_at,
    hora: horaNoFuso(c.starts_at, fuso(env)),
    modalidade: modalidadeDe(c),
    fase: s.fase,
    situacao: s.situacao,
    linkPaciente: c.join_url || null,
    // O dr-agenda não guarda a hora em que a sessão foi registrada (registrarSessao grava só
    // rtk_session_id, recording_id e patient_joined_at); a abertura é o melhor marco que existe.
    ...((s.fase === "gravando" || s.fase === "sala") && c.session_opened_at ? { gravandoDesde: c.session_opened_at } : {}),
    ...(s.aviso ? { aviso: s.aviso } : {}),
  };
}

async function situacaoDe(
  env: Env,
  c: ConsultaAgenda,
  cad: Cadastro,
  agora: number,
  linhas?: LinhaTranscricao[],
  outras?: ConsultaAgenda[],
): Promise<Situacao> {
  if (!c.session_closed_at) return faseAntesDoFim(c, agora);
  try {
    const nome = c.person_name || cad.nome || "";
    const s = await calcularPreparo(env, {
      consulta: c,
      slug: cad.slug,
      nome,
      agora,
      fuso: fuso(env),
      iniciarDocumentos: false,
      ...(linhas ? { linhas } : {}),
      ...(outras ? { outras } : {}),
    });
    return faseDepoisDoFim(s.preparo);
  } catch (e) {
    log("situacao_falhou", { consulta: c.id, erro: erroDe(e) });
    return ENCERRADA_SEM_DADOS;
  }
}

// ---------- operações ----------

/** Consultas de hoje (São Paulo), da agenda, com a fase de cada uma. */
export async function hoje(env: Env): Promise<Hoje> {
  const agora = Date.now();
  const tz = fuso(env);
  const { dia, de, ate } = intervaloDoDia(new Date(agora), tz);
  const avisos: string[] = [];

  let lista: ConsultaAgenda[];
  try {
    lista = await agenda(env).listAppointments({ from: de, to: ate });
  } catch (e) {
    log("agenda_falhou", { op: "listAppointments", erro: erroDe(e) });
    return { dia, consultas: [], avisos: [MSG.agenda] };
  }
  const doDia = (Array.isArray(lista) ? lista : [])
    .filter((c) => c && c.status !== "cancelled" && diaNoFuso(c.starts_at, tz) === dia)
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));

  const cadastros = await Promise.all(doDia.map((c) => cadastroTolerante(env, c)));
  if (cadastros.some((x) => x.falhou)) avisos.push("O cadastro dos pacientes não respondeu; alguns nomes podem faltar.");

  // Transcrições: uma leitura por paciente com consulta encerrada hoje, em paralelo.
  const slugs = new Set<string>();
  doDia.forEach((c, i) => {
    const slug = cadastros[i]?.cadastro.slug;
    if (c.session_closed_at && slug) slugs.add(slug);
  });
  const porSlug = new Map<string, LinhaTranscricao[]>();
  const lidas = await Promise.allSettled([...slugs].map(async (s) => [s, await listarTranscricoes(env, { slug: s, limite: LIMITE_TRANSCRICOES })] as const));
  let transcricaoFalhou = false;
  for (const r of lidas) {
    if (r.status === "fulfilled") porSlug.set(r.value[0], r.value[1]);
    else transcricaoFalhou = true;
  }
  if (transcricaoFalhou) avisos.push("A transcrição não respondeu; a situação das consultas encerradas pode estar atrasada.");

  const consultas = await Promise.all(
    doDia.map(async (c, i) => {
      const cad = cadastros[i]?.cadastro ?? { slug: null, userId: null, nome: null };
      const semCadastro = cadastros[i]?.falhou ?? true;
      let s: Situacao;
      if (!c.session_closed_at) s = faseAntesDoFim(c, agora);
      else if (semCadastro || (cad.slug && !porSlug.has(cad.slug))) s = ENCERRADA_SEM_DADOS;
      else {
        // Outras consultas do mesmo paciente hoje: a ordem dos encerramentos separa as transcrições.
        const outras = doDia.filter((o, j) => j !== i && cad.slug && cadastros[j]?.cadastro.slug === cad.slug);
        s = await situacaoDe(env, c, cad, agora, cad.slug ? porSlug.get(cad.slug) : [], outras);
      }
      return montarResumo(env, c, cad, s);
    }),
  );
  return { dia, consultas, avisos };
}

/** Uma consulta pelo id da agenda. 404 se não existe. */
export async function resumoDe(env: Env, consultaId: string): Promise<ConsultaResumo> {
  const c = await consultaOu404(env, consultaId);
  const { cadastro, falhou } = await cadastroTolerante(env, c);
  const s = falhou && c.session_closed_at ? ENCERRADA_SEM_DADOS : await situacaoDe(env, c, cadastro, Date.now());
  return montarResumo(env, c, cadastro, s);
}

/** Quem liberar: o horário (consultaId) e/ou o paciente (userId ou a pasta, slug). */
export interface AlvoLiberar {
  consultaId?: string;
  userId?: string;
  slug?: string;
}

export interface Liberada {
  consulta: ConsultaResumo;
  /** Já estava liberada antes deste pedido. */
  jaEstava: boolean;
}

const liberadaAgora = (c: ConsultaAgenda) => Boolean(c.session_opened_at && !c.session_closed_at);

/** userId do paciente pelo id ou pela pasta. 404 se a pasta não existe. */
async function pacienteDe(env: Env, alvo: AlvoLiberar): Promise<string | undefined> {
  if (alvo.userId) return alvo.userId;
  if (!alvo.slug) return undefined;
  let p: { userId: string } | null;
  try {
    p = await clientes(env).porSlug(alvo.slug);
  } catch (e) {
    log("cadastro_falhou", { op: "porSlug", erro: erroDe(e) });
    throw new Falha(502, MSG.cadastro);
  }
  if (!p?.userId) throw new Falha(404, "Paciente não encontrado no cadastro.");
  return p.userId;
}

/** Horário de hoje do paciente ainda não encerrado (o mais perto de agora), ou null. */
async function horarioDeHoje(env: Env, userId: string): Promise<ConsultaAgenda | null> {
  const agora = Date.now();
  const tz = fuso(env);
  const { dia, de, ate } = intervaloDoDia(new Date(agora), tz);
  let lista: ConsultaAgenda[];
  try {
    lista = await agenda(env).listAppointments({ from: de, to: ate });
  } catch (e) {
    log("agenda_falhou", { op: "listAppointments", erro: erroDe(e) });
    throw new Falha(502, MSG.agenda);
  }
  const doPaciente = (Array.isArray(lista) ? lista : []).filter(
    (c) => c && c.user_id === userId && c.status !== "cancelled" && !c.session_closed_at && diaNoFuso(c.starts_at, tz) === dia,
  );
  doPaciente.sort((a, b) => Math.abs(Date.parse(a.starts_at) - agora) - Math.abs(Date.parse(b.starts_at) - agora));
  return doPaciente[0] ?? null;
}

/** Sala avulsa para um horário sem paciente. */
async function salaAvulsa(env: Env, c: ConsultaAgenda): Promise<{ meetingId: string; joinUrl?: string }> {
  let r: { meetingId?: string; joinUrl?: string; error?: string };
  try {
    r = await tele(env).createInternalMeeting({ title: c.title?.trim() || c.person_name?.trim() || "Consulta" });
  } catch (e) {
    log("sala_avulsa_falhou", { consulta: c.id, erro: erroDe(e) });
    throw new Falha(502, "A sala não abriu. Tente de novo em instantes.");
  }
  if (!r?.meetingId) {
    log("sala_avulsa_falhou", { consulta: c.id, erro: r?.error ?? "sem meetingId" });
    throw new Falha(502, "A sala não abriu. Tente de novo em instantes.");
  }
  return { meetingId: r.meetingId, ...(r.joinUrl ? { joinUrl: r.joinUrl } : {}) };
}

/**
 * Libera a consulta: o paciente já pode entrar, e a gravação começa quando a primeira pessoa entra.
 * Só os agentes chamam (ferramenta liberar_consulta e o comando dos botões). Pelo horário (com ou sem
 * paciente: sem paciente, liga ao paciente pedido ou abre numa sala avulsa) ou só pelo paciente (usa o
 * horário de hoje dele que ainda não terminou; sem horário, cria uma consulta sem horário).
 */
export async function liberar(env: Env, alvo: AlvoLiberar): Promise<Liberada> {
  const userId = await pacienteDe(env, alvo);
  let consultaId = alvo.consultaId;
  if (!consultaId && !userId) throw new Falha(400, "Diga qual consulta ou qual paciente liberar.");
  if (!consultaId && userId) consultaId = (await horarioDeHoje(env, userId))?.id;

  let antes: ConsultaAgenda | null = null;
  let c: ConsultaAgenda;
  try {
    if (consultaId) {
      antes = await consultaOu404(env, consultaId);
      const entrada: { appointmentId: string; userId?: string; meetingId?: string; joinUrl?: string } = { appointmentId: consultaId };
      if (userId && !antes.user_id) entrada.userId = userId;
      else if (!antes.meeting_id && !antes.user_id && !userId) Object.assign(entrada, await salaAvulsa(env, antes));
      c = await agenda(env).abrirConsulta(entrada);
    } else {
      c = await agenda(env).abrirConsulta({ userId: userId! });
    }
  } catch (e) {
    if (e instanceof Falha) throw e;
    log("liberar_falhou", { consulta: consultaId ?? null, erro: erroDe(e) });
    if (erroDe(e).toLowerCase().includes("outro paciente")) throw new Falha(409, "Este horário é de outro paciente.");
    throw falhaAoAbrir(e, consultaId ? MSG.naoEncontrada : "Paciente não encontrado no cadastro.");
  }
  if (c.meeting_id) {
    try {
      await tele(env).configurarSala(c.meeting_id);
    } catch (e) {
      // A sala fixa já costuma estar configurada; seguir sem isso não impede a consulta.
      log("configurar_sala_falhou", { consulta: c.id, meetingId: c.meeting_id, erro: erroDe(e) });
    }
  }
  const { cadastro } = await cadastroTolerante(env, c);
  return {
    consulta: montarResumo(env, c, cadastro, faseAntesDoFim(c, Date.now())),
    jaEstava: antes !== null && liberadaAgora(antes),
  };
}

/**
 * Entrada do médico na sala da consulta já liberada (não libera nada: isso é dos agentes).
 * ambiente: participante com preset Voice (PRESET_VOZ) e custom id "host-voz-<rand>"; video: preset
 * PRESET_VIDEO e "host-video-<rand>". Sem o preset (ou se a API falhar), entrarComoMedico; no
 * ambiente a tela liga só o microfone.
 */
export async function entrar(env: Env, consultaId: string, modo: ModoSala): Promise<Entrada> {
  const c = await consultaOu404(env, consultaId);
  if (!liberadaAgora(c)) throw new Falha(409, "A consulta ainda não foi liberada. Peça ao assistente para liberar.", "nao_liberada");
  const meetingId = c.meeting_id;
  if (!meetingId) throw new Falha(409, "A consulta não tem sala. Peça ao assistente para liberar de novo.");

  // Preset próprio do modo (Voice ou vídeo); sem ele, a entrada de sempre do médico.
  let authToken: string | null = (await entrarComPreset(env, meetingId, modo))?.authToken ?? null;
  if (!authToken) {
    try {
      authToken = (await tele(env).entrarComoMedico(meetingId)).authToken;
    } catch (e) {
      log("entrar_sala_falhou", { consulta: consultaId, meetingId, erro: erroDe(e) });
      throw new Falha(502, "A sala não abriu. Tente de novo em instantes.");
    }
  }
  if (!authToken) throw new Falha(502, "A sala não abriu. Tente de novo em instantes.");

  const [cad, proximo] = await Promise.all([
    cadastroTolerante(env, c),
    proximoPedaco(env, consultaId).catch((e: unknown) => {
      log("copia_lista_falhou", { consulta: consultaId, erro: erroDe(e) });
      return 1;
    }),
  ]);
  return {
    consulta: montarResumo(env, c, cad.cadastro, faseAntesDoFim(c, Date.now())),
    modo,
    meetingId,
    authToken,
    somenteAudio: modo === "ambiente",
    proximoPedaco: proximo,
    copiaMinutos: Number(env.COPIA_MINUTOS) > 0 ? Number(env.COPIA_MINUTOS) : 5,
  };
}

/**
 * O paciente entrou na sala da consulta liberada: liga a gravação (se ainda não está ligada) e guarda a
 * sessão. Assim a gravação começa com a primeira pessoa que entra, médico ou paciente. Falhas só no log.
 */
export async function gravarAoEntrar(env: Env, consultaId: string, rtkSessionId: string): Promise<{ gravando: boolean }> {
  const c = await consultaOu404(env, consultaId);
  if (!liberadaAgora(c) || !c.meeting_id) return { gravando: false };
  let recordingId: string | null = null;
  try {
    recordingId = (await tele(env).iniciarGravacao(c.meeting_id)).recordingId || null;
  } catch (e) {
    log("gravacao_falhou", { consulta: consultaId, meetingId: c.meeting_id, origem: "paciente", erro: erroDe(e) });
  }
  try {
    await agenda(env).registrarSessao(consultaId, { rtkSessionId, ...(recordingId ? { recordingId } : {}) });
  } catch (e) {
    log("agenda_falhou", { op: "registrarSessao", consulta: consultaId, origem: "paciente", erro: erroDe(e) });
  }
  return { gravando: recordingId !== null };
}

/** Depois que o navegador entrou: liga a gravação na nuvem e guarda a sessão na agenda. */
export async function registrarSessao(env: Env, consultaId: string, rtkSessionId: string): Promise<{ gravando: boolean }> {
  const c = await consultaOu404(env, consultaId);
  if (c.session_closed_at) throw new Falha(409, "A consulta já foi encerrada.");
  if (!c.session_opened_at) throw new Falha(409, "A consulta não está aberta.");
  const meetingId = c.meeting_id;
  if (!meetingId) throw new Falha(409, "A consulta não tem sala.");

  let recordingId: string | null = null;
  try {
    recordingId = (await tele(env).iniciarGravacao(meetingId)).recordingId || null;
  } catch (e) {
    // A cópia de segurança do navegador segue gravando; a consulta não para por isso.
    log("gravacao_falhou", { consulta: consultaId, meetingId, erro: erroDe(e) });
  }
  try {
    await agenda(env).registrarSessao(consultaId, { rtkSessionId, ...(recordingId ? { recordingId } : {}) });
  } catch (e) {
    log("agenda_falhou", { op: "registrarSessao", consulta: consultaId, erro: erroDe(e) });
    throw new Falha(502, "A agenda não guardou a sessão. Tente de novo em instantes.");
  }
  if (env.TRANSCRICAO_AGENTES === "ligada") {
    try {
      const { cadastro } = await cadastroTolerante(env, c);
      await (await sala(env, meetingId)).ligar({
        meetingId,
        consultaId,
        slug: cadastro.slug,
        pacienteNome: c.person_name || cadastro.nome || "",
      });
    } catch (e) {
      log("sala_agente_falhou", { op: "ligar", consulta: consultaId, erro: erroDe(e) });
    }
  }
  return { gravando: recordingId !== null };
}

/** Pedaço da cópia de segurança do navegador: audiocalls/ambiance-copia/<consulta>/<n>.webm, sem sobrescrever. */
export async function guardarPedaco(env: Env, consultaId: string, numero: number, corpo: ArrayBuffer): Promise<CopiaRecebida> {
  if (!Number.isSafeInteger(numero) || numero < 0 || numero > MAX_NUMERO_PEDACO) throw new Falha(400, "Número do pedaço inválido.");
  // Só a consulta existente e aberta recebe pedaço (nada de gravar em consulta alheia ou encerrada).
  const c = await consultaOu404(env, consultaId);
  if (!c.session_opened_at) throw new Falha(409, "A consulta não está aberta.", "consulta_nao_aberta");
  if (c.session_closed_at) throw new Falha(409, "A consulta já foi encerrada.", "consulta_encerrada");
  return guardar(env, consultaId, numero, corpo);
}

/** Encerra: para gravação e sala, fecha na agenda, dispara o SessaoWorkflow do dr-clientes. */
export async function encerrar(env: Env, consultaId: string): Promise<{ ok: true; aviso?: string }> {
  const c = await consultaOu404(env, consultaId);
  const avisos: string[] = [];
  if (c.meeting_id) {
    try {
      await tele(env).encerrarSessao(c.meeting_id, c.recording_id);
    } catch (e) {
      log("encerrar_sala_falhou", { consulta: consultaId, meetingId: c.meeting_id, erro: erroDe(e) });
      avisos.push("A sala não confirmou o fim da gravação. Os documentos seguem pelo caminho de sempre.");
    }
  }
  try {
    try {
      await agenda(env).encerrarConsulta(consultaId);
    } catch (e) {
      log("agenda_falhou", { op: "encerrarConsulta", consulta: consultaId, erro: erroDe(e) });
      throw new Falha(502, "A agenda não encerrou a consulta. Toque em Encerrar consulta de novo.");
    }
    try {
      await clientes(env).sessaoEncerrada({ appointmentId: consultaId });
    } catch (e) {
      log("sessao_encerrada_falhou", { consulta: consultaId, erro: erroDe(e) });
      throw new Falha(502, "A consulta foi encerrada, mas a transcrição não começou. Toque em Encerrar consulta de novo.");
    }
  } finally {
    // Os agentes nunca ficam na sala (sessão viva e cobrada), nem se a agenda ou o cadastro falharem.
    if (c.meeting_id && env.TRANSCRICAO_AGENTES === "ligada") {
      try {
        await (await sala(env, c.meeting_id)).desligar();
      } catch (e) {
        log("sala_agente_falhou", { op: "desligar", consulta: consultaId, erro: erroDe(e) });
      }
    }
  }
  try {
    await (await ambi(env)).acompanhar(consultaId);
  } catch (e) {
    log("acompanhar_falhou", { consulta: consultaId, erro: erroDe(e) });
  }
  return avisos.length ? { ok: true, aviso: avisos.join(" ") } : { ok: true };
}

/** Onde está a consulta encerrada: transcrição e documentos. */
export async function preparo(env: Env, consultaId: string): Promise<Preparo> {
  const c = await consultaOu404(env, consultaId);
  const cad = await cadastroOu502(env, c);
  try {
    const s = await calcularPreparo(env, {
      consulta: c,
      slug: cad.slug,
      nome: c.person_name || cad.nome || "",
      agora: Date.now(),
      fuso: fuso(env),
      iniciarDocumentos: true,
    });
    return s.preparo;
  } catch (e) {
    if (e instanceof Falha) throw e;
    log("preparo_falhou", { consulta: consultaId, slug: cad.slug, erro: erroDe(e) });
    throw new Falha(502, MSG.transcricao);
  }
}

/** Documentos da consulta (nota, receita, exames... e a transcrição). */
export async function documentos(env: Env, consultaId: string): Promise<Documentos> {
  const c = await consultaOu404(env, consultaId);
  const vazio: Documentos = { consultaId, prontos: false, documentos: [] };
  if (!c.session_closed_at) return vazio;
  const cad = await cadastroOu502(env, c);
  const slug = cad.slug;
  if (!slug) return vazio;
  try {
    const s = await calcularPreparo(env, { consulta: c, slug, nome: c.person_name || cad.nome || "", agora: Date.now(), fuso: fuso(env), iniciarDocumentos: false });
    const t = s.transcricao;
    if (!t) return vazio;
    const texto = t.status === "completed" ? await textoDaTranscricao(env, t.id) : null;
    if (s.preparo.documentos === "prontos" && s.runId) {
      const r = await wsm(env).result({ patientId: slug, runId: s.runId });
      if (r.ready) return { consultaId, prontos: true, documentos: mapearDocumentos(Array.isArray(r.documents) ? r.documents : [], texto) };
    }
    return { consultaId, prontos: false, documentos: mapearDocumentos([], texto) };
  } catch (e) {
    log("documentos_falhou", { consulta: consultaId, slug, erro: erroDe(e) });
    throw new Falha(502, "Não deu para abrir os documentos agora. Tente de novo em instantes.");
  }
}

/** Busca no cadastro de pacientes. */
export async function buscarPacientes(env: Env, q: string): Promise<Array<{ slug: string; nome: string; userId: string | null }>> {
  try {
    const r = await clientes(env).search(q.trim());
    return (Array.isArray(r) ? r : [])
      .filter((p) => p && typeof p.slug === "string" && p.slug)
      .slice(0, 20)
      .map((p) => ({ slug: p.slug, nome: p.nome || p.slug, userId: p.userId ?? null }));
  } catch (e) {
    log("cadastro_falhou", { op: "search", erro: erroDe(e) });
    throw new Falha(502, MSG.cadastro);
  }
}

/** Link que o paciente usa para entrar: o da agenda, ou o da sala fixa do cadastro. */
export async function linkPaciente(env: Env, consultaId: string): Promise<{ link: string }> {
  const c = await consultaOu404(env, consultaId);
  let link = c.join_url || null;
  if (!link && c.user_id) {
    try {
      link = (await clientes(env).room(c.user_id))?.joinUrl || null;
    } catch (e) {
      log("cadastro_falhou", { op: "room", consulta: consultaId, erro: erroDe(e) });
      throw new Falha(502, MSG.cadastro);
    }
  }
  if (!link) throw new Falha(404, "Esta consulta não tem link para o paciente.");
  return { link };
}

// ---------- envio de arquivo ----------

const NOVA_PASTA = "nova_pasta";

const MIME: Record<string, string> = {
  m4a: "audio/mp4",
  mp4: "audio/mp4",
  aac: "audio/aac",
  mp3: "audio/mpeg",
  mpeg: "audio/mpeg",
  mpga: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  webm: "audio/webm",
  flac: "audio/flac",
  aiff: "audio/aiff",
  aif: "audio/aiff",
};

const extensao = (nome: string) => (nome.includes(".") ? nome.slice(nome.lastIndexOf(".") + 1).toLowerCase() : "");

/** Nome aceito pelo PUT de áudio: sem barra, até 200 caracteres, mantendo a extensão. */
export function nomeDeArquivo(nome: string): string {
  const limpo = nome.replace(/[/\\\u0000-\u001f]/g, "-").trim() || "gravacao";
  if (limpo.length <= 200) return limpo;
  const ext = extensao(limpo);
  return ext ? `${limpo.slice(0, 199 - ext.length)}.${ext}` : limpo.slice(0, 200);
}

function nomeDoSlug(slug: string): string {
  return slug
    .split("-")
    .filter(Boolean)
    .map((p) => p[0]!.toUpperCase() + p.slice(1))
    .join(" ");
}

interface PlanoWtm {
  patientSlug: string | null;
  candidates: Array<{ slug: string; score: number }>;
  consulta: string | null;
  duplicate: boolean;
  clefChoice: string | null;
}

function lerPlano(texto: string): PlanoWtm {
  let corpo: unknown;
  try {
    corpo = JSON.parse(texto);
  } catch {
    throw new Error("plano sem JSON");
  }
  const p = corpo && typeof corpo === "object" ? (corpo as Record<string, unknown>).plan : null;
  if (!p || typeof p !== "object") throw new Error("plano sem plan");
  const o = p as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  const candidatos = Array.isArray(o.candidates)
    ? o.candidates
        .map((c) => (c && typeof c === "object" ? (c as Record<string, unknown>) : null))
        .filter((c): c is Record<string, unknown> => !!c && typeof c.slug === "string" && !!c.slug)
        .map((c) => ({ slug: c.slug as string, score: typeof c.score === "number" ? c.score : 0 }))
    : [];
  const clef = o.clef && typeof o.clef === "object" ? str((o.clef as Record<string, unknown>).choice) : null;
  return { patientSlug: str(o.patientSlug), candidates: candidatos, consulta: str(o.consulta), duplicate: o.duplicate === true, clefChoice: clef };
}

async function nomesDe(env: Env, slugs: string[]): Promise<Map<string, string>> {
  const nomes = new Map<string, string>();
  const r = await Promise.allSettled(slugs.map((s) => clientes(env).porSlug(s)));
  r.forEach((x, i) => {
    const s = slugs[i]!;
    nomes.set(s, x.status === "fulfilled" && x.value?.nome ? x.value.nome : nomeDoSlug(s));
  });
  return nomes;
}

/** Para onde vai um arquivo enviado (pasta do paciente e consulta). */
export async function planoEnvio(env: Env, pedido: PedidoPlanoEnvio): Promise<PlanoEnvio> {
  const corpo = {
    fileName: pedido.nomeArquivo,
    size: pedido.tamanho,
    ...(pedido.gravadoEm ? { recordedAt: pedido.gravadoEm, dateSource: "arquivo" } : {}),
    ...(pedido.slug ? { patientSlug: pedido.slug } : {}),
  };
  let r: { status: number; texto: string };
  try {
    r = await wtmApi(env, "/api/intake/plan", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(corpo) });
  } catch (e) {
    log("plano_envio_falhou", { erro: erroDe(e) });
    throw new Falha(502, "Não deu para preparar o envio. Tente de novo em instantes.");
  }
  if (r.status === 415) throw new Falha(415, "Este arquivo não é de áudio. Envie m4a, mp3, wav, ogg, opus, webm, flac ou aac.");
  if (r.status === 400) throw new Falha(400, "O nome do arquivo não serve. Renomeie o arquivo e tente de novo.");
  if (r.status !== 200) {
    log("plano_envio_falhou", { status: r.status });
    throw new Falha(502, "Não deu para preparar o envio. Tente de novo em instantes.");
  }
  let plano: PlanoWtm;
  try {
    plano = lerPlano(r.texto);
  } catch (e) {
    log("plano_envio_falhou", { erro: erroDe(e) });
    throw new Falha(502, "Não deu para preparar o envio. Tente de novo em instantes.");
  }

  const arquivo = nomeDeArquivo(pedido.nomeArquivo);
  const slug = plano.patientSlug;
  if (slug) {
    const nome = (await nomesDe(env, [slug])).get(slug) ?? nomeDoSlug(slug);
    if (!plano.consulta) {
      return { pronto: false, slug, pacienteNome: nome, consulta: null, arquivo, candidatos: [], aviso: "Não deu para saber a data da gravação." };
    }
    return {
      pronto: !plano.duplicate,
      slug,
      pacienteNome: nome,
      consulta: plano.consulta,
      arquivo,
      candidatos: [],
      ...(plano.duplicate ? { aviso: "Já existe uma gravação do mesmo tamanho nesta data. Confira antes de enviar." } : {}),
    };
  }
  // Sem decisão: o médico escolhe. A sugestão do classificador vem primeiro, sem escolher por ele.
  const ordem = [...plano.candidates];
  const sugerido = plano.clefChoice && plano.clefChoice !== NOVA_PASTA ? ordem.findIndex((c) => c.slug === plano.clefChoice) : -1;
  if (sugerido > 0) ordem.unshift(...ordem.splice(sugerido, 1));
  const nomes = await nomesDe(env, ordem.map((c) => c.slug));
  return {
    pronto: false,
    slug: null,
    pacienteNome: null,
    consulta: null,
    arquivo,
    candidatos: ordem.map((c) => ({ slug: c.slug, nome: nomes.get(c.slug) ?? nomeDoSlug(c.slug) })),
    aviso: ordem.length ? "Escolha o paciente desta gravação." : "Não achei o paciente pelo nome do arquivo. Busque o paciente.",
  };
}

/** Envia o arquivo para a transcrição, como hoje (fluxo de sempre). */
export async function enviarArquivo(
  env: Env,
  destino: { slug: string; consulta: string; arquivo: string; gravadoEm?: string },
  corpo: ReadableStream<Uint8Array>,
  tamanho: number,
): Promise<{ ok: true }> {
  if (!Number.isSafeInteger(tamanho) || tamanho <= 0) throw new Falha(411, "O envio precisa do tamanho do arquivo.");
  const qs = new URLSearchParams({ source: "enviar" });
  if (destino.gravadoEm) qs.set("recordedAt", destino.gravadoEm);
  const url =
    `${WTM_BASE}/api/audio/${encodeURIComponent(destino.slug)}/${encodeURIComponent(destino.consulta)}/` +
    `${encodeURIComponent(destino.arquivo)}?${qs.toString()}`;
  // Nos Workers, o tamanho só segue no corpo em stream com FixedLengthStream.
  const corpoFinal = typeof FixedLengthStream === "function" ? corpo.pipeThrough(new FixedLengthStream(tamanho)) : corpo;
  let r: Response;
  try {
    r = await env.WTM_HTTP.fetch(url, {
      method: "PUT",
      body: corpoFinal,
      headers: { "content-length": String(tamanho), "content-type": MIME[extensao(destino.arquivo)] ?? "application/octet-stream" },
    });
  } catch (e) {
    log("envio_falhou", { slug: destino.slug, consulta: destino.consulta, erro: erroDe(e) });
    throw new Falha(502, "A gravação não chegou à transcrição. Tente de novo.");
  }
  await r.body?.cancel().catch(() => undefined);
  if (r.status === 200 || r.status === 201 || r.status === 202) return { ok: true };
  log("envio_falhou", { slug: destino.slug, consulta: destino.consulta, status: r.status });
  if (r.status === 409) throw new Falha(409, "Esta consulta já tem a transcrição da sala. Envie para outra consulta do dia.", "consulta_ocupada");
  if (r.status === 415) throw new Falha(415, "Este arquivo não é de áudio. Envie m4a, mp3, wav, ogg, opus, webm, flac ou aac.");
  if (r.status === 411) throw new Falha(411, "O envio precisa do tamanho do arquivo.");
  throw new Falha(502, "A gravação não chegou à transcrição. Tente de novo.");
}

/** Gravações recentes (contrato do AmbianceRPC.gravacoes usado pelo DoctorAgent). */
export async function gravacoes(env: Env, filtro: { slug?: string; limite?: number }): Promise<LinhaGravacao[]> {
  const limite = Math.min(Math.max(filtro.limite ?? 20, 1), 200);
  let linhas: LinhaTranscricao[];
  try {
    linhas = await listarTranscricoes(env, { ...(filtro.slug ? { slug: filtro.slug } : {}), limite });
  } catch (e) {
    log("gravacoes_falhou", { slug: filtro.slug ?? null, erro: erroDe(e) });
    throw new Falha(502, "A lista de gravações não respondeu. Tente de novo em instantes.");
  }
  const lista = (filtro.slug ? linhas.filter((l) => l.patient_slug === filtro.slug) : linhas).slice(0, limite);
  const estados = await Promise.allSettled(
    lista.map((l) => (l.wsm_run_id && l.patient_slug ? wsm(env).status({ patientId: l.patient_slug, runId: l.wsm_run_id }) : Promise.resolve(null))),
  );
  return lista.map((l, i) => {
    const e = estados[i];
    const pronto = e?.status === "fulfilled" && e.value?.status === "complete";
    return {
      slug: l.patient_slug || null,
      consulta: l.consulta,
      quando: l.created_at,
      estado: l.status,
      temDocumentos: pronto,
      nome: l.patient_name ?? "",
    };
  });
}
