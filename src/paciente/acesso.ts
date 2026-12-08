// Regras de entrada do paciente, sem efeitos: lê o payload da agenda e decide a situação da sala.
// Mesma ordem do dr-teleconsulta (respostaDoAcesso): sem resposta → tentar de novo; aguardando o
// médico → sala de espera; sala fechada; sem permissão → pagamento; senão pode entrar.
import type { AcessoSala } from "./agenda-acesso";
import type { EstadoSala, RespostaSala } from "./tipos";

const texto = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t && t.length <= max ? t : null;
};

/** Valida o que veio da agenda. Qualquer coisa sem `allowed` booleano conta como "sem resposta". */
export function lerAcesso(v: unknown): AcessoSala | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.allowed !== "boolean") return null;
  return {
    allowed: o.allowed,
    aguardando_medico: o.aguardando_medico === true,
    source: texto(o.source, 60),
    room_closed: o.room_closed === true,
    appointment_id: texto(o.appointment_id, 120),
    payment_status: texto(o.payment_status, 60),
    require_payment: o.require_payment === true,
    pay_url: texto(o.pay_url, 2000),
    amount_label: texto(o.amount_label, 40),
    title: texto(o.title, 200),
    starts_at: texto(o.starts_at, 40),
    person_name: texto(o.person_name, 200),
  };
}

export function decidirAcesso(a: AcessoSala | null): EstadoSala {
  if (!a) return "verificando";
  if (a.aguardando_medico || a.source === "aguardando_medico") return "espera";
  if (a.room_closed) return "fechada";
  if (!a.allowed) return "pagamento";
  return "pode_entrar";
}

/** Só links https vão para a tela (nada de javascript: ou http). */
export function linkSeguro(v: string | null | undefined): string | null {
  if (!v) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

export function mensagemDo(estado: EstadoSala, medico: string): string {
  switch (estado) {
    case "sem_consulta":
      return "Ainda não há sala de consulta para você. Se a sua consulta é por vídeo, fale com o consultório.";
    case "verificando":
      return "Não deu para conferir a sua consulta agora. Tentando de novo.";
    case "espera":
      return `${/^dra\b/i.test(medico) ? "A" : "O"} ${medico} já sabe que você chegou e vai deixar você entrar.`;
    case "fechada":
      return "A sala está fechada agora. Ela abre na hora da consulta.";
    case "pagamento":
      return "Falta pagar a consulta para entrar na sala.";
    case "pode_entrar":
      return "Confira a câmera e o microfone antes de entrar.";
  }
}

function partes(iso: string, fuso: string): { dia: string; hora: string; data: string } | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  try {
    const dia = new Intl.DateTimeFormat("en-CA", { timeZone: fuso, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
    const hora = new Intl.DateTimeFormat("pt-BR", { timeZone: fuso, hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
    const [, mes, d2] = dia.split("-");
    return { dia, hora, data: `${Number(d2)}/${Number(mes)}` };
  } catch {
    return null;
  }
}

/** A resposta de GET api/sala a partir do payload já lido (ou null quando não houve resposta). */
export function respostaDaSala(
  a: AcessoSala | null,
  opcoes: { medico: string; fuso: string; agora?: Date },
): RespostaSala {
  const estado = decidirAcesso(a);
  const r: RespostaSala = { estado, mensagem: mensagemDo(estado, opcoes.medico) };
  if (!a) return r;
  if (a.title) r.titulo = a.title;
  if (a.starts_at) {
    const p = partes(a.starts_at, opcoes.fuso);
    const hoje = partes((opcoes.agora ?? new Date()).toISOString(), opcoes.fuso);
    if (p) {
      r.inicio = new Date(a.starts_at).toISOString();
      r.hora = p.hora;
      r.data = p.data;
      r.hoje = !!hoje && hoje.dia === p.dia;
    }
  }
  if (estado === "pagamento") r.pagamento = { link: linkSeguro(a.pay_url), valor: a.amount_label ?? null };
  return r;
}

export function semConsulta(medico: string): RespostaSala {
  return { estado: "sem_consulta", mensagem: mensagemDo("sem_consulta", medico) };
}

export function verificando(medico: string): RespostaSala {
  return { estado: "verificando", mensagem: mensagemDo("verificando", medico) };
}
