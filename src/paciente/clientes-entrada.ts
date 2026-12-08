// O método do dr-clientes (ClientesRPC) que dá a entrada do paciente na sala fixa dele. Fica aqui, e
// não em servicos.ts, porque só o lado do paciente usa.
import type { Env } from "../env";

export interface ClientesEntradaRpc {
  /** Participante fixo do paciente (custom id = user_id, preset do paciente); null sem cadastro da sala. */
  joinToken(meetingId: string): Promise<{ token: string; name?: string; userId?: string } | null>;
}

export const clientesEntrada = (env: Env) => env.CLIENTES as unknown as ClientesEntradaRpc;
