/**
 * Modelos do AmbiAgent.
 *   conversa   env.MODELO_AGENTE  Gemini na Vertex, como o DoctorAgent (generateText com ferramentas)
 *   rápido     env.MODELO_RAPIDO  Gemini na Vertex (sugestões em JSON)
 *   fala       env.MODELO_FALA    Whisper no Workers AI (a fala do médico para o agente, nunca a consulta)
 */
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import type { Env } from "../env";
import { VOCABULARIO_FALA } from "../prompts";
import { limparOuvido } from "./ambi-logica";
import { baseVertex, fetchVertex } from "./gemini-auth";

interface OpcoesModelo {
  /** Mantido para quem chama; o Gemini não usa. */
  sessionAffinity?: string;
}

function provedor(env: Env) {
  // apiKey é obrigatório no provedor; o fetchVertex tira esse cabeçalho e põe a autenticação real.
  return createGoogleGenerativeAI({ baseURL: baseVertex(env), apiKey: "vertex", fetch: fetchVertex(env) });
}

/** Opções do Google para a chamada: raciocínio baixo (a resposta de voz precisa vir rápido). */
export const OPCOES_GEMINI = { google: { thinkingConfig: { thinkingLevel: "low" as const } } };

/** Modelo da conversa (com ferramentas). */
export function modeloConversa(env: Env, _opcoes: OpcoesModelo = {}) {
  return provedor(env)(env.MODELO_AGENTE || "gemini-4-hydrogen");
}

/** Modelo rápido (sugestões da página inicial). */
export function modeloRapido(env: Env, _opcoes: OpcoesModelo = {}) {
  return provedor(env)(env.MODELO_RAPIDO || "gemini-4-hydrogen");
}

/** Base64 sem Buffer (roda no Worker e no Node). */
export function paraBase64(dados: ArrayBuffer): string {
  const bytes = new Uint8Array(dados);
  let bin = "";
  const passo = 0x8000;
  for (let i = 0; i < bytes.length; i += passo) {
    bin += String.fromCharCode(...bytes.subarray(i, i + passo));
  }
  return btoa(bin);
}

/** Tipo de entrada do Whisper turbo (a variável MODELO_FALA é string; o tipo vem do modelo padrão). */
type ModeloFala = "@cf/openai/whisper-large-v3-turbo";

/**
 * Transcreve a fala do médico (pt). Devolve "" quando não há fala reconhecível.
 * `mime` não vai para o modelo (ele lê o cabeçalho do arquivo); fica no log de erro.
 */
export async function transcrever(env: Env, audio: ArrayBuffer, mime: string): Promise<string> {
  if (audio.byteLength === 0) return "";
  try {
    const r = await env.AI.run(
      env.MODELO_FALA as ModeloFala,
      {
        audio: paraBase64(audio),
        task: "transcribe",
        language: "pt",
        vad_filter: true,
        condition_on_previous_text: false,
        initial_prompt: VOCABULARIO_FALA,
      },
      { gateway: { id: env.AI_GATEWAY } },
    );
    return limparOuvido(typeof r?.text === "string" ? r.text : "", VOCABULARIO_FALA);
  } catch (e) {
    console.error(
      JSON.stringify({ evento: "ambi_fala_erro", mime, bytes: audio.byteLength, erro: e instanceof Error ? e.message : String(e) }),
    );
    throw e;
  }
}
