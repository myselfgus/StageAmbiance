// A consulta em andamento neste aparelho: entrar na sala (só áudio ou vídeo), mandar a sessão à API,
// manter a cópia de segurança e a tela acesa, e encerrar. A interface fica em telas/gravando.ts e
// telas/sala-video.ts; aqui só o que fala com a sala e com a API.
import RealtimeKitClient from "@cloudflare/realtimekit";
import type { ConsultaResumo, Entrada, ModoSala } from "../src/contratos";
import { api, ErroTela, mensagemDe } from "./api";
import { GravadorCopia, type EstadoCopia } from "./copia";
import { avisoDeSaida } from "./estado";
import { Misturador, novoContextoDeAudio, TelaAcesa } from "./misturador";
import { SomDaSala } from "./som-da-sala";

export type Reuniao = Awaited<ReturnType<typeof RealtimeKitClient.init>>;
export type Participante = Reuniao["participants"]["joined"] extends { toArray(): (infer P)[] } ? P : never;

type Etapa = "preparando" | "entrando" | "na_sala" | "encerrando" | "encerrada" | "caiu";


/** Frase para o médico a partir do erro da sala (códigos da documentação do SDK). */
export function mensagemDaSala(e: unknown): string {
  if (e instanceof ErroTela) return e.message;
  const codigo = String((e as { code?: unknown } | null)?.code ?? "");
  switch (codigo) {
    case "0004":
      return "O acesso à sala venceu. Feche e abra a consulta de novo.";
    case "0010":
      return "Este navegador não abre a sala. Use o Chrome, o Edge ou o Safari atualizados.";
    case "0011":
    case "0012":
    case "0014":
      return "A conexão com a sala falhou. Confira a internet e tente de novo.";
    case "1602":
      return "O navegador não deixou usar o microfone ou a câmera. Libere o acesso para esta página e tente de novo.";
    case "1603":
      return "Nenhum microfone encontrado. Conecte um microfone e tente de novo.";
    case "1604":
      return "Nenhuma câmera encontrada. A sala abre só com o microfone.";
    case "1605":
      return "O microfone ou a câmera está em uso por outro programa. Feche o outro programa e tente de novo.";
    case "1201":
      return "Você não tem permissão para encerrar a sala para todos.";
    default:
      return "Não deu para abrir a sala. Tente de novo.";
  }
}

/** Efeitos da sala (reduzir ruído, desfocar o fundo): pacotes oficiais, empacotados junto. */
function importarEfeito(qual: "ruido" | "fundo"): Promise<unknown> {
  return qual === "ruido" ? import("@cloudflare/realtimekit-noise-cancellation") : import("@cloudflare/realtimekit-virtual-background");
}

type Ouvinte = () => void;

export class Sessao {
  readonly consulta: ConsultaResumo;
  readonly modo: ModoSala;
  readonly entrada: Entrada;
  readonly reuniao: Reuniao;
  etapa: Etapa = "preparando";
  /** performance.now() de quando a gravação começou. */
  inicio: number | null = null;
  estadoCopia: EstadoCopia;
  erro: string | null = null;
  /** O servidor não recebeu o encerramento: tentar de novo só essa parte. */
  faltaEncerrar = false;
  misturador: Misturador | null;
  private copia: GravadorCopia | null = null;
  /** Toca o áudio de quem está do outro lado (o SDK sem UI Kit não toca sozinho). */
  private som: SomDaSala | null = null;
  private readonly tela = new TelaAcesa();
  private readonly ouvintes = new Set<Ouvinte>();
  private ruido: { enable(): Promise<void>; disable(): Promise<void>; enabled: boolean } | null = null;
  private fundo: { mw: unknown } | null = null;
  ruidoLigado = false;
  /** Última nota de conexão por participante ("eu" = este aparelho). */
  readonly qualidade = new Map<string, number>();
  fundoDesfocado = false;
  semAudioDoNavegador = false;

  private constructor(consulta: ConsultaResumo, modo: ModoSala, entrada: Entrada, reuniao: Reuniao, ctx: AudioContext | null) {
    this.consulta = consulta;
    this.modo = modo;
    this.entrada = entrada;
    this.reuniao = reuniao;
    // Cópia de segurança no navegador só em "Gravar o ambiente". Na sala de vídeo, a gravação do
    // RealtimeKit (só o áudio) é a de sempre, sem cópia a cada poucos minutos.
    const video = modo === "video" && !entrada.somenteAudio;
    if (video) ctx?.close().catch(() => {});
    this.misturador = ctx && !video ? new Misturador(ctx) : null;
    this.estadoCopia = { tipo: "guardando", primeiroEnvioMin: entrada.copiaMinutos || 5 };
  }

  /**
   * Abre a consulta na API e prepara a sala (sem entrar ainda).
   * `ctx` deve nascer no clique do médico: o celular só libera áudio com um gesto.
   */
  static async abrir(consulta: ConsultaResumo, modo: ModoSala, ctx: AudioContext | null): Promise<Sessao> {
    const entrada = await api.abrir(consulta.id, modo);
    const video = modo === "video" && !entrada.somenteAudio;
    let reuniao: Reuniao;
    try {
      reuniao = await RealtimeKitClient.init({
        authToken: entrada.authToken,
        defaults: {
          audio: true,
          video,
          // "noiseSupression" (com um s) é o nome que o SDK 2.2.0 lê de fato; a documentação escreve com dois.
          mediaConfiguration: { audio: { echoCancellation: true, noiseSupression: true, autoGainControl: true } },
          // Janela flutuante preparada desde o início na sala de vídeo (sem abrir). Onde o navegador
          // não tem suporte (Firefox, Safari), o SDK ignora e a sala abre do mesmo jeito.
          ...(video ? { pip: { autoInit: true, width: 1280, height: 720 } } : {}),
        },
      });
    } catch (e) {
      ctx?.close().catch(() => {});
      throw new Error(mensagemDaSala(e));
    }
    const s = new Sessao(entrada.consulta ?? consulta, modo, entrada, reuniao, ctx);
    s.escutar();
    return s;
  }

  aoMudar(f: Ouvinte): () => void {
    this.ouvintes.add(f);
    return () => this.ouvintes.delete(f);
  }

  avisar(): void {
    for (const f of [...this.ouvintes]) {
      try {
        f();
      } catch {
        /* uma tela fechada não derruba as outras */
      }
    }
  }

  get segundos(): number {
    return this.inicio === null ? 0 : (performance.now() - this.inicio) / 1000;
  }

  get video(): boolean {
    return this.modo === "video" && !this.entrada.somenteAudio;
  }

  /** Cópia de segurança no navegador (fatias no aparelho + envio a cada poucos minutos): só fora do vídeo. */
  get copiaLigada(): boolean {
    return !this.video;
  }

  private escutar(): void {
    const r = this.reuniao;
    r.self.on("audioUpdate", ({ audioEnabled, audioTrack }) => {
      this.misturador?.ligar("mic", audioEnabled ? audioTrack : null);
      this.avisar();
    });
    r.self.on("videoUpdate", () => this.avisar());
    r.self.on("screenShareUpdate", () => this.avisar());
    r.self.on("deviceUpdate", () => this.avisar());
    r.self.on("autoplayError", () => {
      this.semAudioDoNavegador = true;
      this.avisar();
    });
    r.self.on("mediaPermissionError", ({ kind }) => {
      this.erro =
        kind === "audio"
          ? "O navegador não deixou usar o microfone. Libere o microfone para esta página."
          : kind === "video"
            ? "O navegador não deixou usar a câmera. Libere a câmera para esta página."
            : "O navegador não deixou apresentar a tela.";
      this.avisar();
    });
    r.self.on("roomLeft", ({ state }) => {
      if (this.etapa === "encerrando" || this.etapa === "encerrada") return;
      const aviso = avisoDeSaida(state);
      if (aviso) {
        this.etapa = "caiu";
        this.erro = aviso;
        this.avisar();
      }
    });
    r.self.on("roomJoined", () => {
      if (this.etapa === "caiu") this.etapa = "na_sala";
      this.erro = null;
      this.avisar();
    });
    const p = r.participants;
    const ligarAudio = (part: Participante) => {
      if (!this.video) return;
      this.misturador?.ligar("p:" + part.id, part.audioEnabled ? part.audioTrack : null);
    };
    p.joined.on("participantJoined", (part) => {
      ligarAudio(part);
      this.avisar();
    });
    p.joined.on("participantLeft", (part) => {
      this.misturador?.desligar("p:" + part.id);
      this.avisar();
    });
    p.joined.on("audioUpdate", (part) => {
      ligarAudio(part);
      this.avisar();
    });
    p.joined.on("videoUpdate", () => this.avisar());
    p.joined.on("screenShareUpdate", () => this.avisar());
    p.joined.on("pinned", () => this.avisar());
    p.joined.on("unpinned", () => this.avisar());
    // Nota da conexão (0 a 10; abaixo de 5 é fraca, segundo a documentação do SDK). Só avisa quando muda de faixa.
    const nota = (id: string, score: number) => {
      const antes = this.qualidade.get(id);
      this.qualidade.set(id, score);
      if (antes === undefined || antes < 5 !== score < 5) this.avisar();
    };
    p.on("mediaScoreUpdate", ({ participantId, score, isScreenshare }) => {
      if (!isScreenshare) nota(participantId, score);
    });
    r.self.on("mediaScoreUpdate", ({ score, isScreenshare }) => {
      if (!isScreenshare) nota("eu", score);
    });
    p.waitlisted.on("participantJoined", () => this.avisar());
    p.waitlisted.on("participantLeft", () => this.avisar());
    r.chat.on("chatUpdate", () => this.avisar());
  }

  /** Entra na sala, avisa a API (a gravação começa) e liga a cópia de segurança. */
  async entrar(): Promise<void> {
    if (this.etapa !== "preparando") return;
    this.etapa = "entrando";
    // Nasce ainda no clique do médico: o navegador libera o som com o gesto. Na sala de vídeo quem
    // toca o som é a sala pronta (rtk-meeting); aqui só fora dela, para não tocar duas vezes.
    if (!this.video) {
      this.som ??= new SomDaSala(this.reuniao, () => {
        this.semAudioDoNavegador = true;
        this.avisar();
      });
      void this.som.tocar();
    }
    this.avisar();
    try {
      await this.misturador?.retomar();
      await this.reuniao.join();
      if (this.reuniao.self.roomState !== "joined") {
        await new Promise<void>((ok, erro) => {
          const t = window.setTimeout(() => erro(new Error("tempo")), 20_000);
          this.reuniao.self.once("roomJoined", () => {
            window.clearTimeout(t);
            ok();
          });
        });
      }
      if (!this.reuniao.self.audioEnabled) {
        try {
          await this.reuniao.self.enableAudio();
        } catch {
          /* aviso pelo mediaPermissionError */
        }
      }
      // O id da sessão identifica a gravação na agenda: sem ele, não segue.
      const idSessao = await this.idDaSessao();
      if (!idSessao) throw new ErroTela("A sala não informou a sessão. Feche e entre de novo.", 0, "sem_sessao");
      await api.sessao(this.consulta.id, idSessao);
    } catch (e) {
      this.etapa = "preparando";
      this.som?.fechar();
      this.som = null;
      this.erro = e instanceof ErroTela ? e.message : mensagemDaSala(e);
      try {
        await this.reuniao.leave();
      } catch {
        /* já fora */
      }
      this.avisar();
      throw new Error(this.erro);
    }
    this.etapa = "na_sala";
    this.inicio = performance.now();
    this.erro = null;
    const r = this.reuniao;
    if (this.misturador) {
      if (r.self.audioEnabled) this.misturador.ligar("mic", r.self.audioTrack);
      if (this.video) for (const part of r.participants.joined.toArray()) {
        if (part.audioEnabled) this.misturador.ligar("p:" + part.id, part.audioTrack);
      }
      this.copia = new GravadorCopia({
        consultaId: this.consulta.id,
        fluxo: this.misturador.fluxo,
        proximoPedaco: this.entrada.proximoPedaco,
        copiaMinutos: this.entrada.copiaMinutos || 5,
        aoMudar: (e) => {
          this.estadoCopia = e;
          this.avisar();
        },
      });
      try {
        await this.copia.comecar();
      } catch {
        this.estadoCopia = { tipo: "sem_suporte" };
      }
    } else {
      this.estadoCopia = { tipo: "sem_suporte" };
    }
    await this.tela.ligar();
    window.addEventListener("pagehide", this.aoSair);
    this.avisar();
  }

  /**
   * O id da sessão pode demorar a existir depois de entrar: espera até 60 s, conferindo a cada
   * 500 ms e quando a sala avisa que a reunião começou (meetingStartTimeUpdate). Null se não veio.
   */
  private idDaSessao(): Promise<string | null> {
    const meta = this.reuniao.meta;
    const ler = (): string | null => {
      const id = meta.sessionId;
      return typeof id === "string" && id ? id : null;
    };
    const ja = ler();
    if (ja) return Promise.resolve(ja);
    return new Promise((ok) => {
      const fim = (id: string | null) => {
        window.clearInterval(intervalo);
        window.clearTimeout(limite);
        meta.off("meetingStartTimeUpdate", conferir);
        ok(id);
      };
      const conferir = () => {
        const id = ler();
        if (id) fim(id);
      };
      const intervalo = window.setInterval(conferir, 500);
      const limite = window.setTimeout(() => fim(ler()), 60_000);
      meta.on("meetingStartTimeUpdate", conferir);
    });
  }

  private readonly aoSair = () => {
    this.copia?.pararJa();
  };

  /**
   * Encerra: para a cópia e envia o resto, e então pede ao agente para encerrar (ele para a gravação,
   * tira todos da sala e manda o áudio à transcrição). Só sai da sala depois do sim do agente: se o
   * pedido falhar, a sala e a gravação na nuvem seguem, e um novo toque pede de novo.
   */
  async encerrar(): Promise<{ pendente: boolean }> {
    if (this.etapa === "encerrada") return { pendente: false };
    const voltar = this.etapa;
    this.etapa = "encerrando";
    this.avisar();
    let tudo = true;
    if (!this.faltaEncerrar) {
      await this.copia?.parar();
      tudo = this.copia ? await this.copia.enviarResto() : true;
    }
    try {
      await api.encerrar(this.consulta.id);
    } catch (e) {
      this.faltaEncerrar = true;
      this.etapa = voltar === "encerrando" ? "na_sala" : voltar;
      this.erro = mensagemDe(e);
      this.avisar();
      throw e;
    }
    this.faltaEncerrar = false;
    try {
      await this.reuniao.leave();
    } catch {
      /* o agente já tirou todos da sala */
    }
    this.tela.desligar();
    this.som?.fechar();
    this.som = null;
    window.removeEventListener("pagehide", this.aoSair);
    void this.ruido?.disable().catch(() => {});
    this.misturador?.fechar();
    this.misturador = null;
    this.etapa = "encerrada";
    this.avisar();
    return { pendente: !tudo };
  }

  /** Desiste antes de entrar (tela de preparo). */
  async desistir(): Promise<void> {
    this.etapa = "encerrada";
    this.som?.fechar();
    this.som = null;
    try {
      await this.reuniao.leave();
    } catch {
      /* não tinha entrado */
    }
    for (const t of [this.reuniao.self.audioTrack, this.reuniao.self.videoTrack]) {
      try {
        t?.stop();
      } catch {
        /* sem trilha */
      }
    }
    this.misturador?.fechar();
    this.misturador = null;
  }

  // ---------- Controles do médico ----------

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

  async alternarTela(): Promise<void> {
    const s = this.reuniao.self;
    if (s.screenShareEnabled) await s.disableScreenShare();
    else await s.enableScreenShare();
    this.avisar();
  }

  async dispositivos(): Promise<{ cameras: MediaDeviceInfo[]; mics: MediaDeviceInfo[]; falantes: MediaDeviceInfo[] }> {
    const s = this.reuniao.self;
    const [cameras, mics, falantes] = await Promise.all([
      s.getVideoDevices().catch(() => [] as MediaDeviceInfo[]),
      s.getAudioDevices().catch(() => [] as MediaDeviceInfo[]),
      s.getSpeakerDevices().catch(() => [] as MediaDeviceInfo[]),
    ]);
    return { cameras, mics, falantes };
  }

  atuais(): { audio?: string; video?: string; speaker?: string } {
    try {
      const d = this.reuniao.self.getCurrentDevices();
      return { audio: d.audio?.deviceId, video: d.video?.deviceId, speaker: d.speaker?.deviceId };
    } catch {
      return {};
    }
  }

  async usarDispositivo(d: MediaDeviceInfo): Promise<void> {
    await this.reuniao.self.setDevice(d);
    this.avisar();
  }

  async ativarSom(): Promise<void> {
    try {
      await this.reuniao.self.playAudio().catch(() => {});
      if (this.som && !(await this.som.tocar())) throw new Error("bloqueado");
      this.semAudioDoNavegador = false;
    } catch {
      /* segue com o aviso */
    }
    this.avisar();
  }

  /** Reduzir ruído (pacote oficial, carregado na hora). Devolve false se não deu. */
  async reduzirRuido(ligar: boolean): Promise<boolean> {
    try {
      if (!this.ruido) {
        if (!ligar) return true;
        const m = (await importarEfeito("ruido")) as {
          RealtimeKitNoiseCancellation: { init(o: { meeting: Reuniao; autoManage?: boolean }): Promise<NonNullable<Sessao["ruido"]>> };
        };
        this.ruido = await m.RealtimeKitNoiseCancellation.init({ meeting: this.reuniao, autoManage: true });
      }
      if (ligar && !this.ruido.enabled && this.reuniao.self.audioEnabled) await this.ruido.enable();
      if (!ligar && this.ruido.enabled) await this.ruido.disable();
      this.ruidoLigado = ligar;
      this.avisar();
      return true;
    } catch {
      this.ruidoLigado = false;
      this.avisar();
      return false;
    }
  }

  /** Desfocar o fundo da câmera (pacote oficial, carregado na hora). */
  async desfocarFundo(ligar: boolean): Promise<boolean> {
    const s = this.reuniao.self;
    try {
      if (!ligar) {
        if (this.fundo) await s.removeVideoMiddleware(this.fundo.mw as Parameters<typeof s.removeVideoMiddleware>[0]);
        this.fundo = null;
        this.fundoDesfocado = false;
        this.avisar();
        return true;
      }
      if (this.fundo) return true;
      const m = (await importarEfeito("fundo")) as {
        default: {
          isSupported(): boolean;
          init(o: { meeting: Reuniao }): Promise<{ createBackgroundBlurVideoMiddleware(forca?: number): Promise<unknown> }>;
        };
      };
      const T = m.default;
      if (!T.isSupported()) return false;
      await s.setVideoMiddlewareGlobalConfig({ disablePerFrameCanvasRendering: true });
      const t = await T.init({ meeting: this.reuniao });
      const mw = await t.createBackgroundBlurVideoMiddleware(50);
      await s.addVideoMiddleware(mw as Parameters<typeof s.addVideoMiddleware>[0]);
      this.fundo = { mw };
      this.fundoDesfocado = true;
      this.avisar();
      return true;
    } catch {
      this.fundoDesfocado = false;
      this.avisar();
      return false;
    }
  }

  // ---------- Quem está na sala ----------

  /** Pessoas do outro lado (sem agentes nem gravador). */
  pessoas(): Participante[] {
    return this.reuniao.participants.joined.toArray().filter((p) => !p.flags?.hiddenParticipant && !p.flags?.recorder);
  }

  esperando(): { id: string; nome: string }[] {
    return this.reuniao.participants.waitlisted
      .toArray()
      .map((p) => ({ id: p.id, nome: (p as { name?: string }).name || "Paciente" }));
  }

  async deixarEntrar(id: string): Promise<void> {
    this.reuniao.participants.acceptWaitingRoomRequest(id);
    this.avisar();
  }

  async recusar(id: string): Promise<void> {
    await this.reuniao.participants.rejectWaitingRoomRequest(id);
    this.avisar();
  }

  conexaoBoa(id: string): boolean | null {
    const n = this.qualidade.get(id);
    return n === undefined ? null : n >= 5;
  }

  /** Quem vai no palco: fixado, depois quem apresenta a tela, depois o primeiro. */
  principal(): Participante | null {
    const ps = this.pessoas();
    return ps.find((p) => p.isPinned) ?? ps.find((p) => p.screenShareEnabled) ?? ps[0] ?? null;
  }
}

// ---------- A sessão deste aparelho (uma por vez) ----------

let atual: Sessao | null = null;
const ouvintesGlobais = new Set<Ouvinte>();

export function sessaoAtual(): Sessao | null {
  return atual && atual.etapa !== "encerrada" ? atual : null;
}

export function definirSessao(s: Sessao | null): void {
  atual = s;
  for (const f of [...ouvintesGlobais]) f();
}

export function aoMudarSessao(f: Ouvinte): () => void {
  ouvintesGlobais.add(f);
  return () => ouvintesGlobais.delete(f);
}

/** Consulta deste aparelho em andamento (gravando ou na sala). */
export function emAndamento(consultaId: string): ModoSala | null {
  const s = sessaoAtual();
  if (!s || s.consulta.id !== consultaId) return null;
  if (s.etapa === "preparando") return s.modo === "video" ? "video" : null;
  return s.modo;
}

export { novoContextoDeAudio };
