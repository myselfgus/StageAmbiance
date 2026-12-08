// O método do dr-agenda (AgendaRPC) que diz se o paciente pode entrar na sala. Fica aqui, e não em
// servicos.ts, porque só o lado do paciente usa.
import type { Env } from "../env";

/** Payload de `AGENDA.meetingAccess(meetingId)`: as mesmas regras que o dr-teleconsulta usa. */
export interface AcessoSala {
  allowed: boolean;
  aguardando_medico?: boolean;
  /** "appointment" | "aguardando_medico" | ... */
  source?: string | null;
  room_closed?: boolean;
  appointment_id?: string | null;
  payment_status?: string | null;
  require_payment?: boolean;
  pay_url?: string | null;
  amount_label?: string | null;
  title?: string | null;
  starts_at?: string | null;
  person_name?: string | null;
}

export interface AgendaAcessoRpc {
  meetingAccess(meetingId: string): Promise<AcessoSala | null>;
}

export const agendaAcesso = (env: Env) => env.AGENDA as unknown as AgendaAcessoRpc;
