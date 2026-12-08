// Contrato entre as rotas do paciente (src/paciente/rotas.ts) e a tela dele (ui-paciente/). Só tipos.

/** Situação da sala para o paciente, decidida pelas regras de entrada da agenda. */
export type EstadoSala = "sem_consulta" | "verificando" | "espera" | "fechada" | "pagamento" | "pode_entrar";

/** GET api/sala */
export interface RespostaSala {
  estado: EstadoSala;
  /** Frase para o paciente, pronta para a tela. */
  mensagem: string;
  /** Título da consulta na agenda, quando houver. */
  titulo?: string;
  /** Início da consulta (ISO). */
  inicio?: string;
  /** Hora do início em São Paulo ("10:30"). */
  hora?: string;
  /** Data do início em São Paulo ("8/12"). */
  data?: string;
  /** A consulta é hoje (em São Paulo). */
  hoje?: boolean;
  /** Só no estado "pagamento". `link` é sempre https. */
  pagamento?: { link: string | null; valor: string | null };
}

/** POST api/entrar */
export interface RespostaEntrar {
  meetingId: string;
  authToken: string;
}

/** Corpo de erro das rotas do paciente. Com `sala`, a tela troca para essa situação. */
export interface ErroPaciente {
  erro: string;
  codigo?: string;
  sala?: RespostaSala;
}
