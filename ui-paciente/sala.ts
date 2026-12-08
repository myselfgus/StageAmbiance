// A sala do paciente neste aparelho: abrir com o RealtimeKit, entrar, mic, câmera, desfocar o fundo,
// janela flutuante e sair. Sem legendas, sem transcrição: nada de meeting.ai aqui.
import RealtimeKitClient from "@cloudflare/realtimekit";
import type { RespostaEntrar } from "../src/paciente/tipos";
import { mensagemDaSala, opcoesDoInit, pipSuportado, principal } from "./estado";
import { SomDaSala } from "../ui/som-da-sala";

export type Reuniao = Awaited<ReturnType<typeof RealtimeKitClient.init>>;
export type Participante = Reuniao["participants"]["joined"] extends { toArray(): (infer P)[] } ? P : never;

export type EtapaSala = "preparada" | "entrando" | "espera" | "na_sala" | "saiu";

export interface Escolhas {
  audio: boolean;
  video: boolean;
  micId: string | null;
  camId: string | null;
  desfocar: boolean;
}

type Ouvinte = () => void;

/** Desfocar o fundo: pacote oficial, empacotado junto (sem CDN), carregado na hora. */
function importarFundo(): Promise<unknown> {
  return import("@cloudflare/realtimekit-virtual-background");
}

interface Transformador {
  isSupported(): boolean;
  init(o: { meeting: Reuniao }): Promise<{ createBackgroundBlurVideoMiddleware(forca?: number): Promise<unknown> }>;
}

/** O navegador desfoca o fundo? Carrega o pacote para conferir. */
export async function desfoqueSuportado(): Promise<boolean> {
  try {
    const m = (await importarFundo()) as { default: Transformador };
    return m.default.isSupported();
  } catch {
    return false;
  }
}

export class SalaPaciente {
  readonly reuniao: Reuniao;
  etapa: EtapaSala = "preparada";
  /** Estado de saída do SDK ("left", "ended", "kicked", "rejected", "failed"...). */
  saida: string | null = null;
  erro: string | null = null;
  semSom = false;
  fundoDesfocado = false;
  readonly pip: boolean;
  /** A janela flutuante abriu sozinha (aba escondida) e deve fechar ao voltar. */
  pipSozinho = false;
  private fundo: unknown = null;
  /** Toca o áudio do médico e de quem mais estiver na sala (o SDK sem UI Kit não toca sozinho). */
  private som: SomDaSala | null = null;
  private readonly ouvintes = new Set<Ouvinte>();

  private constructor(reuniao: Reuniao, pip: boolean) {
    this.reuniao = reuniao;
    this.pip = pip;
  }

  /** Abre a sala (sem entrar). As escolhas da prévia vêm junto. */
  static async abrir(entrada: RespostaEntrar, e: Escolhas): Promise<{ sala: SalaPaciente; aviso: string | null }> {
    const pip = pipSuportado(window as unknown as Parameters<typeof pipSuportado>[0]);
    let reuniao: Reuniao;
    try {
      reuniao = await RealtimeKitClient.init(opcoesDoInit(entrada.authToken, { audio: e.audio, video: e.video, pip }));
    } catch (err) {
      throw new Error(mensagemDaSala(err));
    }
    let suportaPip = false;
    try {
      suportaPip = pip && reuniao.participants.pip.isSupported();
    } catch {
      suportaPip = false;
    }
    const s = new SalaPaciente(reuniao, suportaPip);
    s.escutar();
    await s.usarAparelhos(e);
    let aviso: string | null = null;
    if (e.desfocar && e.video) {
      const ok = await s.desfocarFundo(true);
      if (!ok) aviso = "Não deu para desfocar o fundo neste navegador. A consulta segue sem o desfoque.";
    }
    return { sala: s, aviso };
  }

  aoMudar(f: Ouvinte): () => void {
    this.ouvintes.add(f);
    return () => this.ouvintes.delete(f);
  }

  private avisar(): void {
    for (const f of [...this.ouvintes]) {
      try {
        f();
      } catch {
        /* uma parte da tela fechada não derruba as outras */
      }
    }
  }

  private async usarAparelhos(e: Escolhas): Promise<void> {
    const self = this.reuniao.self;
    try {
      if (e.micId) {
        const d = (await self.getAudioDevices()).find((x) => x.deviceId === e.micId);
        if (d) await self.setDevice(d);
      }
      if (e.camId && e.video) {
        const d = (await self.getVideoDevices()).find((x) => x.deviceId === e.camId);
        if (d) await self.setDevice(d);
      }
    } catch {
      /* segue com o aparelho padrão */
    }
  }

  private escutar(): void {
    const r = this.reuniao;
    r.self.on("roomJoined", () => {
      this.etapa = "na_sala";
      this.erro = null;
      this.avisar();
      void this.avisarNaSala();
    });
    r.self.on("waitlisted", () => {
      this.etapa = "espera";
      this.avisar();
    });
    r.self.on("roomLeft", ({ state }) => {
      this.etapa = "saiu";
      this.saida = state;
      this.pipSozinho = false;
      this.som?.fechar();
      this.som = null;
      this.avisar();
    });
    r.self.on("audioUpdate", () => this.avisar());
    r.self.on("videoUpdate", () => this.avisar());
    r.self.on("autoplayError", () => {
      this.semSom = true;
      this.avisar();
    });
    r.self.on("mediaPermissionError", ({ kind }) => {
      this.erro =
        kind === "audio"
          ? "O navegador não deixou usar o microfone. Libere o microfone para esta página."
          : "O navegador não deixou usar a câmera. Libere a câmera para esta página.";
      this.avisar();
    });
    const p = r.participants;
    p.joined.on("participantJoined", () => this.avisar());
    p.joined.on("participantLeft", () => this.avisar());
    p.joined.on("videoUpdate", () => this.avisar());
    p.joined.on("audioUpdate", () => this.avisar());
    if (this.pip) {
      p.pip.on("pipStarted", () => this.avisar());
      p.pip.on("pipEnded", () => {
        this.pipSozinho = false;
        this.avisar();
      });
    }
  }

  /**
   * Conta ao Ambiance que o paciente está na sala: com a consulta liberada, a gravação começa com a
   * primeira pessoa que entra. Espera o id da sessão até 60 s. Falha não atrapalha a consulta.
   */
  private async avisarNaSala(): Promise<void> {
    const meta = this.reuniao.meta;
    let id: string | null = null;
    for (let i = 0; i < 120 && !id; i++) {
      const v = meta.sessionId;
      if (typeof v === "string" && v) id = v;
      else await new Promise((ok) => window.setTimeout(ok, 500));
    }
    if (!id) return;
    try {
      await fetch("api/na-sala", {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ rtkSessionId: id }),
        cache: "no-store",
        credentials: "same-origin",
      });
    } catch {
      /* a gravação também começa quando o médico entra */
    }
  }

  /** Entra. Volta quando entrou ou caiu na sala de espera da própria sala. */
  async entrar(): Promise<"na_sala" | "espera"> {
    const self = this.reuniao.self;
    this.etapa = "entrando";
    // O som do médico é tocado pela sala pronta (rtk-meeting), montada quando o paciente entra.
    this.avisar();
    try {
      await this.reuniao.join();
      if (self.roomState !== "joined" && self.roomState !== "waitlisted") {
        await new Promise<void>((ok, erro) => {
          const t = window.setTimeout(() => erro(new Error("tempo")), 25_000);
          const fim = () => {
            window.clearTimeout(t);
            ok();
          };
          self.once("roomJoined", fim);
          self.once("waitlisted", fim);
        });
      }
    } catch (e) {
      this.etapa = "preparada";
      this.som?.fechar();
      this.som = null;
      this.erro = mensagemDaSala(e);
      try {
        await this.reuniao.leave();
      } catch {
        /* não tinha entrado */
      }
      this.avisar();
      throw new Error(this.erro);
    }
    this.etapa = self.roomState === "waitlisted" ? "espera" : "na_sala";
    this.avisar();
    return this.etapa === "espera" ? "espera" : "na_sala";
  }

  async sair(): Promise<void> {
    this.saida = "left";
    try {
      if (this.pip && this.reuniao.participants.pip.isActive) this.reuniao.participants.pip.disable();
    } catch {
      /* já fechada */
    }
    try {
      await this.reuniao.leave();
    } catch {
      /* a sala já tinha caído */
    }
    this.etapa = "saiu";
    this.som?.fechar();
    this.som = null;
    this.soltar();
    this.avisar();
  }

  /** Solta câmera e microfone depois de sair. */
  soltar(): void {
    for (const t of [this.reuniao.self.audioTrack, this.reuniao.self.videoTrack]) {
      try {
        t?.stop();
      } catch {
        /* sem trilha */
      }
    }
  }

  async alternarMic(): Promise<void> {
    const s = this.reuniao.self;
    if (s.audioEnabled) await s.disableAudio();
    else await s.enableAudio();
    this.avisar();
  }

  async alternarCamera(): Promise<void> {
    const s = this.reuniao.self;
    if (s.videoEnabled) await s.disableVideo();
    else await s.enableVideo();
    this.avisar();
  }

  async ativarSom(): Promise<void> {
    try {
      await this.reuniao.self.playAudio().catch(() => {});
      if (this.som && !(await this.som.tocar())) throw new Error("bloqueado");
      this.semSom = false;
    } catch {
      /* segue com o botão */
    }
    this.avisar();
  }

  async desfocarFundo(ligar: boolean): Promise<boolean> {
    const s = this.reuniao.self;
    try {
      if (!ligar) {
        if (this.fundo) await s.removeVideoMiddleware(this.fundo as Parameters<typeof s.removeVideoMiddleware>[0]);
        this.fundo = null;
        this.fundoDesfocado = false;
        this.avisar();
        return true;
      }
      if (this.fundo) return true;
      const m = (await importarFundo()) as { default: Transformador };
      if (!m.default.isSupported()) return false;
      await s.setVideoMiddlewareGlobalConfig({ disablePerFrameCanvasRendering: true });
      const t = await m.default.init({ meeting: this.reuniao });
      const mw = await t.createBackgroundBlurVideoMiddleware(50);
      await s.addVideoMiddleware(mw as Parameters<typeof s.addVideoMiddleware>[0]);
      this.fundo = mw;
      this.fundoDesfocado = true;
      this.avisar();
      return true;
    } catch {
      this.fundoDesfocado = false;
      this.avisar();
      return false;
    }
  }

  // ---------- Janela flutuante ----------

  pipAtiva(): boolean {
    try {
      return this.pip && this.reuniao.participants.pip.isActive;
    } catch {
      return false;
    }
  }

  private prepararPip(): boolean {
    const pip = this.reuniao.participants.pip;
    if (!pip.initComplete) pip.init({ width: 1280, height: 720 });
    return pip.initComplete;
  }

  /** Abre ou fecha (pelo botão). Devolve false se o navegador recusou. */
  alternarPip(): boolean {
    if (!this.pip) return false;
    const pip = this.reuniao.participants.pip;
    try {
      this.pipSozinho = false;
      if (pip.isActive) pip.disable();
      else if (this.prepararPip()) pip.enable();
      else return false;
      return true;
    } catch {
      return false;
    } finally {
      window.setTimeout(() => this.avisar(), 300);
    }
  }

  /** Aba escondida na sala: abre sozinha; ao voltar, fecha se abriu assim. O navegador pode recusar. */
  aoTrocarAba(oculta: boolean): void {
    if (!this.pip || this.etapa !== "na_sala") return;
    const pip = this.reuniao.participants.pip;
    try {
      if (oculta) {
        if (!pip.isActive && this.prepararPip()) {
          pip.enable();
          this.pipSozinho = true;
        }
      } else if (this.pipSozinho) {
        this.pipSozinho = false;
        if (pip.isActive) pip.disable();
      }
    } catch {
      this.pipSozinho = false;
    }
    window.setTimeout(() => this.avisar(), 300);
  }

  // ---------- Quem está na sala ----------

  medico(): Participante | null {
    return principal(this.reuniao.participants.joined.toArray());
  }
}
