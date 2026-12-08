/**
 * Entrada do médico na sala com o preset próprio do Ambiance:
 *   ambiente → PRESET_VOZ (Voice), custom id "host-voz-<8 hex>"
 *   video    → PRESET_VIDEO,       custom id "host-video-<8 hex>"
 * O custom id começa com "host-" porque é assim que o SessaoWorkflow do dr-clientes reconhece o
 * médico. Isolado aqui para o núcleo não depender dos detalhes de rtk.ts. Devolve null quando o
 * preset não existe ou a API falhou: quem chama cai para TELE.entrarComoMedico.
 */
import type { ModoSala } from "../contratos";
import type { Env } from "../env";
import { adicionarParticipante, presetExiste } from "../rtk";

function aleatorio(): string {
  const b = new Uint8Array(4);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

const PREFIXO: Record<ModoSala, string> = { ambiente: "host-voz-", video: "host-video-" };

export function presetDo(env: Env, modo: ModoSala): string {
  return modo === "ambiente" ? env.PRESET_VOZ : env.PRESET_VIDEO;
}

export async function entrarComPreset(
  env: Env,
  meetingId: string,
  modo: ModoSala,
): Promise<{ authToken: string; participanteId: string } | null> {
  const preset = presetDo(env, modo);
  if (!preset) return null;
  try {
    if (!(await presetExiste(env, preset))) return null;
    const p = await adicionarParticipante(env, meetingId, {
      nome: env.PROFISSIONAL_NOME,
      preset,
      customId: `${PREFIXO[modo]}${aleatorio()}`,
    });
    return { authToken: p.token, participanteId: p.id };
  } catch (e) {
    console.error(JSON.stringify({ evento: "entrada_preset_falhou", modo, meetingId, erro: e instanceof Error ? e.message : String(e) }));
    return null;
  }
}
