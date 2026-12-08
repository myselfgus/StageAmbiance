/**
 * Cópia de segurança do navegador: audiocalls/ambiance-copia/<consulta>/<n>.webm. O SessaoWorkflow do
 * dr-clientes junta os pedaços (ordem numérica, cabeçalho EBML) quando a gravação da sala falha.
 * Nunca grava por cima (put condicional): mesmo conteúdo = ok (reenvio); outro conteúdo = 409 com o
 * próximo número livre. Só aceita pedaço de consulta aberta (núcleo, guardarPedaco).
 */
import type { CopiaRecebida } from "../contratos";
import type { Env } from "../env";
import { Falha } from "./falha";

export const PREFIXO_COPIA = "ambiance-copia/";
export const MAX_PEDACO = 25 * 1024 * 1024;

export const chavePedaco = (consultaId: string, n: number) => `${PREFIXO_COPIA}${consultaId}/${n}.webm`;

/** Maior número já guardado + 1 (1 quando não há nenhum). */
export async function proximoPedaco(env: Env, consultaId: string): Promise<number> {
  const prefixo = `${PREFIXO_COPIA}${consultaId}/`;
  let maior = 0;
  let cursor: string | undefined;
  do {
    const pagina = await env.COPIA.list({ prefix: prefixo, cursor, limit: 1000 });
    for (const o of pagina.objects) {
      const m = /^(\d+)\.webm$/.exec(o.key.slice(prefixo.length));
      if (m) maior = Math.max(maior, Number(m[1]));
    }
    cursor = pagina.truncated ? pagina.cursor : undefined;
  } while (cursor);
  return maior + 1;
}

async function md5Hex(dados: ArrayBuffer): Promise<string> {
  const d = await crypto.subtle.digest("MD5", dados);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Maior número de pedaço aceito (5 min por pedaço dá mais de 160 horas). */
export const MAX_NUMERO_PEDACO = 2000;

/** MD5 do objeto já guardado: o etag (envio de uma parte só) ou, sem ele, o conteúdo. */
async function md5Guardado(env: Env, chave: string): Promise<string | null> {
  const h = await env.COPIA.head(chave);
  if (!h) return null;
  const etag = h.etag.replaceAll('"', "").toLowerCase();
  if (/^[0-9a-f]{32}$/.test(etag)) return etag;
  const o = await env.COPIA.get(chave);
  return o ? md5Hex(await o.arrayBuffer()) : null;
}

export async function guardar(env: Env, consultaId: string, numero: number, corpo: ArrayBuffer): Promise<CopiaRecebida> {
  if (!Number.isSafeInteger(numero) || numero < 0 || numero > MAX_NUMERO_PEDACO) throw new Falha(400, "Número do pedaço inválido.");
  if (!corpo.byteLength) throw new Falha(400, "O pedaço chegou vazio.");
  if (corpo.byteLength > MAX_PEDACO) throw new Falha(413, "O pedaço passou de 25 MB.");
  const chave = chavePedaco(consultaId, numero);
  const md5 = await md5Hex(corpo);
  // Só grava se ainda não existe: dois envios ao mesmo tempo não se sobrescrevem.
  const gravado = await env.COPIA.put(chave, corpo, {
    onlyIf: { etagDoesNotMatch: "*" },
    httpMetadata: { contentType: "audio/webm" },
    customMetadata: { appointmentId: consultaId, seq: String(numero), recebidoEm: new Date().toISOString() },
  });
  if (gravado) return { ok: true, numero };
  // Já existia: o mesmo conteúdo é reenvio; outro conteúdo é conflito.
  const existente = await md5Guardado(env, chave);
  if (existente === md5) return { ok: true, numero, repetido: true };
  if (existente === null) throw new Falha(503, "Não deu para guardar o pedaço agora. Tente de novo.");
  const proximo = Math.max(numero + 1, await proximoPedaco(env, consultaId));
  throw new Falha(409, "Já existe outro pedaço com este número.", "pedaco_existe", { proximo });
}
