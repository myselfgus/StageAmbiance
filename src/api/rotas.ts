/**
 * Rotas /api/* da tela (mesma origem; a sessão já foi conferida em index.ts). `caminho` vem sem a
 * base e começa com "/api/". Toda entrada é validada aqui; o trabalho é do núcleo (nucleo/consultas.ts)
 * e do AmbiAgent (agentes/acesso.ts). Erros saem como { erro, codigo? } (nucleo/falha.ts).
 */
import { ambi } from "../agentes/acesso";
import type { Comando, ResultadoComando } from "../agentes/comandos";
import type { ModoSala, PedidoAgente, PedidoPlanoEnvio } from "../contratos";
import type { Env } from "../env";
import { MAX_PEDACO } from "../nucleo/copia";
import * as nucleo from "../nucleo/consultas";
import { Falha, respostaDeErro } from "../nucleo/falha";
import { erroDe } from "../servicos";
import type { Contexto } from "./tipos";

const ID_RE = /^[A-Za-z0-9_-]{6,80}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,139}$/;
const CONSULTA_RE = /^\d{4}-\d{2}-\d{2}_\d+$/;
const NUMERO_RE = /^\d{1,6}$/;
const EXTENSOES_AUDIO = new Set(["m4a", "mp4", "aac", "mp3", "mpeg", "mpga", "wav", "ogg", "oga", "opus", "webm", "flac", "aiff", "aif"]);

const MAX_JSON = 64 * 1024;
const MAX_VOZ = 10 * 1024 * 1024;
const MAX_TEXTO_AGENTE = 4000;

const TELAS = new Set(["inicio", "consultas", "consulta"]);

function json(dados: unknown, status = 200): Response {
  return Response.json(dados, { status, headers: { "cache-control": "no-store" } });
}

function metodo(request: Request, esperado: string): void {
  if (request.method !== esperado) throw new Falha(405, "Método não permitido.");
}

function idValido(bruto: string): string {
  let id: string;
  try {
    id = decodeURIComponent(bruto);
  } catch {
    throw new Falha(400, "Consulta inválida.");
  }
  if (!ID_RE.test(id)) throw new Falha(400, "Consulta inválida.");
  return id;
}

/** Content-Length obrigatório, maior que zero e dentro do limite. */
function tamanhoDe(request: Request, max: number | null, mensagemGrande: string): number {
  const cl = request.headers.get("content-length");
  const n = cl === null || !/^\d{1,15}$/.test(cl.trim()) ? NaN : Number(cl);
  if (!Number.isSafeInteger(n) || n < 0) throw new Falha(411, "Falta o tamanho do envio.");
  if (n === 0 || !request.body) throw new Falha(400, "O envio chegou vazio.");
  if (max !== null && n > max) throw new Falha(413, mensagemGrande);
  return n;
}

/** Content-Length obrigatório e dentro do limite, antes de ler o corpo (0 vale: corpo vazio). */
function tamanhoDeclarado(request: Request, max: number, mensagemGrande: string): number {
  const cl = request.headers.get("content-length");
  const n = cl === null || !/^\d{1,15}$/.test(cl.trim()) ? NaN : Number(cl);
  if (!Number.isSafeInteger(n)) throw new Falha(411, "Falta o tamanho do envio.");
  if (n > max) throw new Falha(413, mensagemGrande);
  return n;
}

async function corpoJson(request: Request): Promise<Record<string, unknown>> {
  tamanhoDeclarado(request, MAX_JSON, "Pedido grande demais.");
  const bytes = await request.arrayBuffer();
  if (bytes.byteLength > MAX_JSON) throw new Falha(413, "Pedido grande demais.");
  const texto = new TextDecoder().decode(bytes);
  let v: unknown;
  try {
    v = JSON.parse(texto || "{}");
  } catch {
    throw new Falha(400, "Pedido inválido.");
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Falha(400, "Pedido inválido.");
  return v as Record<string, unknown>;
}

function contextoDe(tela: unknown, consultaId: unknown): PedidoAgente["contexto"] | undefined {
  if (tela === undefined || tela === null || tela === "") return undefined;
  if (typeof tela !== "string" || !TELAS.has(tela)) throw new Falha(400, "Tela inválida.");
  const ctx: NonNullable<PedidoAgente["contexto"]> = { tela: tela as NonNullable<PedidoAgente["contexto"]>["tela"] };
  if (consultaId !== undefined && consultaId !== null && consultaId !== "") {
    if (typeof consultaId !== "string" || !ID_RE.test(consultaId)) throw new Falha(400, "Consulta inválida.");
    ctx.consultaId = consultaId;
  }
  return ctx;
}

function dataValida(v: unknown): string | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string" || v.length > 40 || Number.isNaN(Date.parse(v))) throw new Falha(400, "Data da gravação inválida.");
  return new Date(v).toISOString();
}

/** O AmbiAgent não respondeu: mensagem curta, sem detalhe interno. */
async function doAgente<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof Falha) throw e;
    console.error(JSON.stringify({ evento: "agente_falhou", erro: erroDe(e) }));
    throw new Falha(502, "O assistente não respondeu. Tente de novo em instantes.");
  }
}

/**
 * Liberar e encerrar são do agente: o botão da tela é um pedido a ele (AmbiAgent.comando), como uma
 * resposta pronta em que basta tocar. Não há caminho que pule o agente.
 */
async function peloAgente(env: Env, c: Comando): Promise<ResultadoComando> {
  const r = await doAgente(async () => (await ambi(env)).comando(c, "tela"));
  if (!r.ok) throw new Falha(r.status ?? 502, r.texto, r.codigo);
  return r;
}

// ---------- consultas ----------

async function rotaConsulta(request: Request, env: Env, id: string, acao: string | undefined, resto: string[]): Promise<Response> {
  switch (acao) {
    case undefined:
      metodo(request, "GET");
      return json(await nucleo.resumoDe(env, id));
    case "abrir": {
      metodo(request, "POST");
      const b = await corpoJson(request);
      if (b.modo !== "ambiente" && b.modo !== "video") throw new Falha(400, "Escolha gravar o ambiente ou abrir a sala de vídeo.");
      // O toque em abrir pede ao agente para liberar (idempotente) e depois entra na sala.
      await peloAgente(env, { acao: "liberar", consultaId: id });
      return json(await nucleo.entrar(env, id, b.modo as ModoSala));
    }
    case "sessao": {
      metodo(request, "POST");
      const b = await corpoJson(request);
      if (typeof b.rtkSessionId !== "string" || !ID_RE.test(b.rtkSessionId)) throw new Falha(400, "Sessão da sala inválida.");
      return json(await nucleo.registrarSessao(env, id, b.rtkSessionId));
    }
    case "copia": {
      metodo(request, "PUT");
      const n = resto[0];
      if (resto.length !== 1 || !n || !NUMERO_RE.test(n)) throw new Falha(400, "Número do pedaço inválido.");
      const tipo = (request.headers.get("content-type") ?? "").toLowerCase();
      if (tipo && !tipo.startsWith("audio/webm") && !tipo.startsWith("application/octet-stream")) {
        throw new Falha(415, "O pedaço tem de ser áudio webm.");
      }
      tamanhoDe(request, MAX_PEDACO, "O pedaço passou de 25 MB.");
      const dados = await request.arrayBuffer();
      if (dados.byteLength > MAX_PEDACO) throw new Falha(413, "O pedaço passou de 25 MB.");
      return json(await nucleo.guardarPedaco(env, id, Number(n), dados));
    }
    case "encerrar": {
      metodo(request, "POST");
      const r = await peloAgente(env, { acao: "encerrar", consultaId: id });
      return json({ ok: true, texto: r.texto, ...(r.aviso ? { aviso: r.aviso } : {}) });
    }
    case "preparo":
      metodo(request, "GET");
      return json(await nucleo.preparo(env, id));
    case "documentos":
      metodo(request, "GET");
      return json(await nucleo.documentos(env, id));
    case "link":
      metodo(request, "GET");
      return json(await nucleo.linkPaciente(env, id));
    default:
      throw new Falha(404, "Não encontrado.");
  }
}

// ---------- envio de arquivo ----------

async function rotaPlano(request: Request, env: Env): Promise<Response> {
  metodo(request, "POST");
  const b = await corpoJson(request);
  const nome = typeof b.nomeArquivo === "string" ? b.nomeArquivo.trim() : "";
  if (!nome || nome.length > 255) throw new Falha(400, "Nome do arquivo inválido.");
  if (typeof b.tamanho !== "number" || !Number.isFinite(b.tamanho) || b.tamanho < 0) throw new Falha(400, "Tamanho do arquivo inválido.");
  const pedido: PedidoPlanoEnvio = { nomeArquivo: nome, tamanho: b.tamanho };
  const gravadoEm = dataValida(b.gravadoEm);
  if (gravadoEm) pedido.gravadoEm = gravadoEm;
  if (b.slug !== undefined && b.slug !== null && b.slug !== "") {
    if (typeof b.slug !== "string" || !SLUG_RE.test(b.slug)) throw new Falha(400, "Paciente inválido.");
    pedido.slug = b.slug;
  }
  return json(await nucleo.planoEnvio(env, pedido));
}

async function rotaEnvio(request: Request, env: Env, partes: string[]): Promise<Response> {
  metodo(request, "PUT");
  if (partes.length !== 3) throw new Falha(404, "Não encontrado.");
  let slug: string, consulta: string, arquivo: string;
  try {
    [slug, consulta, arquivo] = partes.map(decodeURIComponent) as [string, string, string];
  } catch {
    throw new Falha(400, "Endereço do envio inválido.");
  }
  if (!SLUG_RE.test(slug)) throw new Falha(400, "Paciente inválido.");
  if (!CONSULTA_RE.test(consulta)) throw new Falha(400, "Consulta inválida.");
  if (!arquivo || arquivo.length > 200 || /[/\\\u0000-\u001f]/.test(arquivo) || arquivo === "." || arquivo === "..") {
    throw new Falha(400, "Nome do arquivo inválido.");
  }
  const ext = arquivo.includes(".") ? arquivo.slice(arquivo.lastIndexOf(".") + 1).toLowerCase() : "";
  if (!EXTENSOES_AUDIO.has(ext)) throw new Falha(415, "Este arquivo não é de áudio. Envie m4a, mp3, wav, ogg, opus, webm, flac ou aac.");
  const tamanho = tamanhoDe(request, null, "");
  const url = new URL(request.url);
  const gravadoEm = dataValida(url.searchParams.get("gravadoEm") ?? url.searchParams.get("recordedAt"));
  const corpo = request.body;
  if (!corpo) throw new Falha(400, "O envio chegou vazio.");
  return json(await nucleo.enviarArquivo(env, { slug, consulta, arquivo, ...(gravadoEm ? { gravadoEm } : {}) }, corpo, tamanho));
}

// ---------- agente ----------

async function rotaAgente(request: Request, env: Env): Promise<Response> {
  metodo(request, "POST");
  const b = await corpoJson(request);
  const texto = typeof b.texto === "string" ? b.texto.trim() : "";
  if (!texto || texto.length > MAX_TEXTO_AGENTE) throw new Falha(400, "Escreva o pedido (até 4000 caracteres).");
  let contexto: PedidoAgente["contexto"];
  if (b.contexto !== undefined && b.contexto !== null) {
    if (typeof b.contexto !== "object" || Array.isArray(b.contexto)) throw new Falha(400, "Contexto inválido.");
    const c = b.contexto as Record<string, unknown>;
    contexto = contextoDe(c.tela, c.consultaId);
  }
  const pedido: PedidoAgente = contexto ? { texto, contexto } : { texto };
  return json(await doAgente(async () => (await ambi(env)).conversar(pedido)));
}

async function rotaVoz(request: Request, env: Env): Promise<Response> {
  metodo(request, "POST");
  const tipo = (request.headers.get("content-type") ?? "").toLowerCase().trim();
  if (!tipo.startsWith("audio/")) throw new Falha(415, "Mande o pedido em áudio.");
  tamanhoDe(request, MAX_VOZ, "O áudio passou de 10 MB.");
  const audio = await request.arrayBuffer();
  if (!audio.byteLength) throw new Falha(400, "O áudio chegou vazio.");
  if (audio.byteLength > MAX_VOZ) throw new Falha(413, "O áudio passou de 10 MB.");
  const url = new URL(request.url);
  const contexto = contextoDe(url.searchParams.get("tela"), url.searchParams.get("consultaId"));
  const mime = tipo.split(";")[0]!.trim();
  return json(await doAgente(async () => (await ambi(env)).ouvir(audio, mime, contexto)));
}

// ---------- roteador ----------

export async function rotearApi(request: Request, env: Env, ctx: Contexto, caminho: string): Promise<Response> {
  void ctx;
  try {
    if (!caminho.startsWith("/api/")) throw new Falha(404, "Não encontrado.");
    const partes = caminho.slice("/api/".length).split("/");
    const [raiz, ...resto] = partes;

    switch (raiz) {
      case "hoje":
        if (resto.length) break;
        metodo(request, "GET");
        return json(await nucleo.hoje(env));

      case "consultas": {
        const [segundo, acao, ...mais] = resto;
        if (!segundo) break;
        if (segundo === "nova" && acao === undefined) {
          metodo(request, "POST");
          const b = await corpoJson(request);
          if (typeof b.userId !== "string" || !ID_RE.test(b.userId)) throw new Falha(400, "Paciente inválido.");
          const r = await peloAgente(env, { acao: "liberar", userId: b.userId });
          if (!r.consulta) throw new Falha(502, "A consulta não foi criada. Tente de novo.");
          return json(r.consulta);
        }
        if (acao !== "copia" && mais.length) break;
        return await rotaConsulta(request, env, idValido(segundo), acao, mais);
      }

      case "pacientes": {
        if (resto.length) break;
        metodo(request, "GET");
        const q = (new URL(request.url).searchParams.get("q") ?? "").trim();
        if (q.length > 100) throw new Falha(400, "Busca longa demais.");
        return json(await nucleo.buscarPacientes(env, q));
      }

      case "envio":
        if (resto.length === 1 && resto[0] === "plano") return await rotaPlano(request, env);
        if (resto.length === 3) return await rotaEnvio(request, env, resto);
        break;

      case "agente":
        if (resto.length) break;
        return await rotaAgente(request, env);

      case "voz":
        if (resto.length) break;
        return await rotaVoz(request, env);

      case "sugestoes":
        if (resto.length) break;
        metodo(request, "GET");
        return json(await doAgente(async () => (await ambi(env)).sugestoes()));
    }
    throw new Falha(404, "Não encontrado.");
  } catch (e) {
    return respostaDeErro(e);
  }
}
