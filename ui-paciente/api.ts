// Chamadas à API do paciente. Endereços relativos à <base> (a página vive dentro do dr-clientes).
import type { RespostaEntrar, RespostaSala } from "../src/paciente/tipos";
import { lerEntrada, lerSala } from "./estado";

/** Erro com frase pronta para o paciente. `sala` vem quando a situação mudou (troca a tela). */
export class ErroPaciente extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly sala: RespostaSala | null = null,
    readonly codigo: string | null = null,
  ) {
    super(message);
    this.name = "ErroPaciente";
  }
}

async function json(r: Response): Promise<unknown> {
  try {
    return await r.json();
  } catch {
    return null;
  }
}

function erroDe(status: number, corpo: unknown, padrao: string): ErroPaciente {
  const o = corpo && typeof corpo === "object" ? (corpo as Record<string, unknown>) : {};
  const msg = typeof o.erro === "string" && o.erro.trim() && o.erro.length <= 300 ? o.erro.trim() : padrao;
  const sala = o.sala && typeof o.sala === "object" ? lerSala(o.sala) : null;
  return new ErroPaciente(msg, status, sala, typeof o.codigo === "string" ? o.codigo : null);
}

export async function buscarSala(): Promise<RespostaSala> {
  let r: Response;
  try {
    r = await fetch("api/sala", { headers: { accept: "application/json" }, cache: "no-store", credentials: "same-origin" });
  } catch {
    throw new ErroPaciente("Sem conexão. Confira a internet.", 0);
  }
  const corpo = await json(r);
  if (!r.ok) throw erroDe(r.status, corpo, "Não deu para conferir a sua consulta agora.");
  return lerSala(corpo);
}

export async function pedirEntrada(): Promise<RespostaEntrar> {
  let r: Response;
  try {
    r = await fetch("api/entrar", {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: "{}",
      cache: "no-store",
      credentials: "same-origin",
    });
  } catch {
    throw new ErroPaciente("Sem conexão. Confira a internet e tente de novo.", 0);
  }
  const corpo = await json(r);
  if (!r.ok) throw erroDe(r.status, corpo, "Não deu para abrir a sua entrada. Tente de novo.");
  const e = lerEntrada(corpo);
  if (!e) throw new ErroPaciente("Não deu para abrir a sua entrada. Tente de novo.", r.status);
  return e;
}
