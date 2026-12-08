// Chamadas à API. Todos os endereços são relativos à <base> ("api/hoje", nunca "/api/hoje"),
// porque a mesma tela roda no domínio próprio e dentro do dr-doctor.
import type {
  ConsultaResumo,
  CopiaRecebida,
  Documentos,
  Entrada,
  Hoje,
  ModoSala,
  PedidoAgente,
  PedidoPlanoEnvio,
  PlanoEnvio,
  Preparo,
  Sugestao,
} from "../src/contratos";
import type { RespostaEnvio } from "./copia-fila";
import {
  lerConsulta,
  lerLink,
  lerPacientes,
  lerResposta,
  lerSugestoes,
  type PacienteAchado,
  type RespostaLida,
} from "./estado";

/** Erro com a frase que a tela mostra como veio da API. */
export class ErroTela extends Error {
  readonly status: number;
  readonly codigo: string | undefined;
  readonly corpo: unknown;
  constructor(mensagem: string, status: number, codigo?: string, corpo?: unknown) {
    super(mensagem);
    this.status = status;
    this.codigo = codigo;
    this.corpo = corpo;
  }
}

const SEM_REDE = "Sem conexão com a internet. Confira a rede e tente de novo.";

function mensagemDoStatus(status: number): string {
  if (status === 401) return "Sua sessão terminou. Entre de novo.";
  if (status === 404) return "Não encontrei isso. Atualize a página.";
  if (status >= 500) return "O Ambiance não respondeu. Tente de novo em instantes.";
  return "Não deu certo. Tente de novo.";
}

async function lerErro(r: Response): Promise<ErroTela> {
  let corpo: unknown = null;
  try {
    corpo = await r.json();
  } catch {
    /* corpo sem JSON */
  }
  const o = (typeof corpo === "object" && corpo !== null ? corpo : {}) as { erro?: unknown; codigo?: unknown };
  const msg = typeof o.erro === "string" && o.erro.trim() ? o.erro : mensagemDoStatus(r.status);
  return new ErroTela(msg, r.status, typeof o.codigo === "string" ? o.codigo : undefined, corpo);
}

async function pedir(caminho: string, init: RequestInit = {}): Promise<Response> {
  if (caminho.startsWith("/")) throw new Error("endereço da API precisa ser relativo");
  let r: Response;
  try {
    r = await fetch(caminho, { credentials: "same-origin", ...init });
  } catch {
    throw new ErroTela(SEM_REDE, 0);
  }
  if (!r.ok) throw await lerErro(r);
  return r;
}

async function json<T>(caminho: string, init: RequestInit = {}): Promise<T> {
  const r = await pedir(caminho, { ...init, headers: { accept: "application/json", ...(init.headers ?? {}) } });
  if (r.status === 204) return undefined as T;
  return (await r.json()) as T;
}

function corpoJson(metodo: string, corpo: unknown): RequestInit {
  return { method: metodo, headers: { "content-type": "application/json" }, body: JSON.stringify(corpo) };
}

const id = (s: string) => encodeURIComponent(s);

export const api = {
  hoje: () => json<Hoje>("api/hoje"),

  async sugestoes(): Promise<Sugestao[]> {
    return lerSugestoes(await json<unknown>("api/sugestoes"));
  },

  async agente(p: PedidoAgente): Promise<RespostaLida> {
    return lerResposta(await json<unknown>("api/agente", corpoJson("POST", p)));
  },

  /** Áudio do microfone; o contexto vai no endereço (o corpo é o áudio cru). */
  async voz(audio: Blob, contexto?: PedidoAgente["contexto"]): Promise<RespostaLida> {
    const q = new URLSearchParams();
    if (contexto) {
      q.set("tela", contexto.tela);
      if (contexto.consultaId) q.set("consultaId", contexto.consultaId);
    }
    const s = q.toString();
    const r = await json<unknown>("api/voz" + (s ? "?" + s : ""), {
      method: "POST",
      headers: { "content-type": audio.type || "audio/webm" },
      body: audio,
    });
    return lerResposta(r);
  },

  async consulta(consultaId: string): Promise<ConsultaResumo | null> {
    return lerConsulta(await json<unknown>(`api/consultas/${id(consultaId)}`));
  },

  async pacientes(busca: string): Promise<PacienteAchado[]> {
    return lerPacientes(await json<unknown>("api/pacientes?q=" + encodeURIComponent(busca)));
  },

  /** Consulta sem horário: a API abre pelo cadastro do paciente (userId). */
  async novaConsulta(userId: string): Promise<ConsultaResumo> {
    const c = lerConsulta(await json<unknown>("api/consultas/nova", corpoJson("POST", { userId })));
    if (!c) throw new ErroTela("A consulta não foi criada. Tente de novo.", 500);
    return c;
  },

  async link(consultaId: string): Promise<string> {
    const l = lerLink(await json<unknown>(`api/consultas/${id(consultaId)}/link`));
    if (!l) throw new ErroTela("Esta consulta ainda não tem link para o paciente.", 404);
    return l;
  },

  abrir: (consultaId: string, modo: ModoSala) =>
    json<Entrada>(`api/consultas/${id(consultaId)}/abrir`, corpoJson("POST", { modo })),

  sessao: (consultaId: string, rtkSessionId: string) =>
    json<unknown>(`api/consultas/${id(consultaId)}/sessao`, corpoJson("POST", { rtkSessionId })),

  encerrar: (consultaId: string) => json<unknown>(`api/consultas/${id(consultaId)}/encerrar`, corpoJson("POST", {})),

  preparo: (consultaId: string) => json<Preparo>(`api/consultas/${id(consultaId)}/preparo`),

  documentos: (consultaId: string) => json<Documentos>(`api/consultas/${id(consultaId)}/documentos`),

  /** PUT de um pedaço da cópia. 409 pedaco_existe vira conflito com o próximo número livre. */
  async copia(consultaId: string, numero: number, blob: Blob): Promise<RespostaEnvio> {
    let r: Response;
    try {
      r = await fetch(`api/consultas/${id(consultaId)}/copia/${numero}`, {
        method: "PUT",
        credentials: "same-origin",
        headers: { "content-type": blob.type || "audio/webm" },
        body: blob,
      });
    } catch {
      throw new ErroTela(SEM_REDE, 0);
    }
    if (r.status === 409) {
      const e = await lerErro(r);
      const corpo = (e.corpo ?? {}) as { proximo?: unknown };
      if (typeof corpo.proximo === "number" && Number.isInteger(corpo.proximo)) {
        return { conflito: true, proximo: corpo.proximo };
      }
      throw e;
    }
    if (!r.ok) throw await lerErro(r);
    const c = (await r.json().catch(() => ({}))) as Partial<CopiaRecebida>;
    return { ok: true, numero: typeof c.numero === "number" ? c.numero : numero };
  },

  planoEnvio: (p: PedidoPlanoEnvio) => json<PlanoEnvio>("api/envio/plano", corpoJson("POST", p)),
};

/** PUT do arquivo com progresso (fetch não mostra progresso de envio). */
export function enviarArquivo(
  plano: { slug: string; consulta: string; arquivo: string },
  arquivo: File,
  aoProgresso: (fracao: number) => void,
  sinal?: AbortSignal,
): Promise<void> {
  // A data da gravação vai na query (?gravadoEm=ISO), como a rota de envio espera.
  const gravadoEm = arquivo.lastModified ? new Date(arquivo.lastModified).toISOString() : null;
  const url =
    `api/envio/${id(plano.slug)}/${id(plano.consulta)}/${id(plano.arquivo)}` +
    (gravadoEm ? "?gravadoEm=" + encodeURIComponent(gravadoEm) : "");
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open("PUT", url);
    x.withCredentials = true;
    x.setRequestHeader("content-type", arquivo.type || "application/octet-stream");
    x.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) aoProgresso(e.loaded / e.total);
    };
    x.onload = () => {
      if (x.status >= 200 && x.status < 300) {
        aoProgresso(1);
        resolve();
        return;
      }
      let msg = mensagemDoStatus(x.status);
      try {
        const o = JSON.parse(x.responseText) as { erro?: unknown };
        if (typeof o.erro === "string" && o.erro.trim()) msg = o.erro;
      } catch {
        /* sem JSON */
      }
      reject(new ErroTela(msg, x.status));
    };
    x.onerror = () => reject(new ErroTela(SEM_REDE, 0));
    x.onabort = () => reject(new ErroTela("Envio cancelado.", 0, "cancelado"));
    sinal?.addEventListener("abort", () => x.abort(), { once: true });
    x.send(arquivo);
  });
}

export function mensagemDe(e: unknown): string {
  if (e instanceof ErroTela) return e.message;
  return "Não deu certo. Tente de novo.";
}
