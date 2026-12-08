// A sala pronta da Cloudflare (UI Kit do RealtimeKit, <rtk-meeting>): a mesma que o dr-teleconsulta usa
// (RtkMeeting, showSetupScreen=false, textos em português). Ela cuida de tudo dentro da sala: vídeo,
// áudio dos outros participantes (rtk-participants-audio), sala de espera, controles, conversa e
// janela flutuante. O Ambiance só entra na sala, avisa a API e encerra.
import { registrarTodos } from "./rtk-componentes";
import * as kit from "@cloudflare/realtimekit-ui/components/index";
import { RTK_PT } from "./rtk-pt";

type ComTraducao = { useLanguage(l: Record<string, string>): unknown };

let definido = false;

/** Monta o <rtk-meeting> para uma reunião já iniciada (RealtimeKitClient.init), dentro ou não da sala. */
export function montarSalaPronta(reuniao: unknown): HTMLElement {
  if (!definido) {
    registrarTodos();
    definido = true;
  }
  const el = document.createElement("rtk-meeting") as unknown as HTMLElement & Record<string, unknown>;
  el.setAttribute("mode", "fill");
  el.showSetupScreen = false;
  try {
    el.t = (kit as unknown as ComTraducao).useLanguage(RTK_PT);
  } catch {
    /* fica em inglês */
  }
  el.meeting = reuniao;
  el.className = "sala-pronta";
  return el;
}
