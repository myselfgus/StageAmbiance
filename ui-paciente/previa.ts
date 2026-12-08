// Prévia antes de entrar: câmera e microfone deste aparelho, sem a sala. Mostra o vídeo, mede o
// nível do microfone e guarda a escolha de aparelhos para levar à sala.
import { mensagemDaPrevia, nomeDoAparelho } from "./estado";

export interface Aparelho {
  id: string;
  nome: string;
}

export class Previa {
  fluxo: MediaStream | null = null;
  audio = true;
  video = true;
  camId: string | null = null;
  micId: string | null = null;
  cameras: Aparelho[] = [];
  mics: Aparelho[] = [];
  erro: string | null = null;
  private ctx: AudioContext | null = null;
  private analisador: AnalyserNode | null = null;
  private fonte: MediaStreamAudioSourceNode | null = null;
  private amostra: Uint8Array<ArrayBuffer> | null = null;
  private parado = false;

  /** Liga câmera e microfone. Sem câmera, segue só com o microfone. */
  async iniciar(): Promise<void> {
    this.parado = false;
    this.erro = null;
    this.desligarTrilhas();
    const audio: MediaTrackConstraints | boolean = this.micId ? { deviceId: { exact: this.micId } } : true;
    const video: MediaTrackConstraints | false = this.video
      ? { ...(this.camId ? { deviceId: { exact: this.camId } } : {}), width: { ideal: 640 }, height: { ideal: 480 } }
      : false;
    const md = navigator.mediaDevices;
    if (!md?.getUserMedia) {
      this.erro = "Este navegador não liga a câmera nem o microfone. Use o Chrome, o Edge ou o Safari atualizados.";
      return;
    }
    let fluxo: MediaStream | null = null;
    try {
      fluxo = await md.getUserMedia({ audio, video });
    } catch (e) {
      const nome = (e as { name?: string } | null)?.name ?? "";
      if (video && (nome === "NotFoundError" || nome === "OverconstrainedError" || nome === "NotReadableError")) {
        // Sem câmera (ou ocupada): o microfone sozinho já basta para entrar.
        try {
          fluxo = await md.getUserMedia({ audio, video: false });
          this.video = false;
        } catch (e2) {
          this.erro = mensagemDaPrevia((e2 as { name?: string } | null)?.name ?? "");
        }
      } else {
        this.erro = mensagemDaPrevia(nome);
      }
    }
    if (this.parado) {
      fluxo?.getTracks().forEach((t) => t.stop());
      return;
    }
    if (!fluxo) return;
    this.fluxo = fluxo;
    for (const t of fluxo.getAudioTracks()) t.enabled = this.audio;
    this.camId = fluxo.getVideoTracks()[0]?.getSettings().deviceId ?? this.camId;
    this.micId = fluxo.getAudioTracks()[0]?.getSettings().deviceId ?? this.micId;
    this.medir(fluxo);
    await this.listar();
  }

  async listar(): Promise<void> {
    try {
      const ds = await navigator.mediaDevices.enumerateDevices();
      this.cameras = ds.filter((d) => d.kind === "videoinput" && d.deviceId).map((d, i) => ({ id: d.deviceId, nome: nomeDoAparelho(d.label, "camera", i) }));
      this.mics = ds.filter((d) => d.kind === "audioinput" && d.deviceId).map((d, i) => ({ id: d.deviceId, nome: nomeDoAparelho(d.label, "microfone", i) }));
    } catch {
      this.cameras = [];
      this.mics = [];
    }
  }

  async trocarCamera(id: string): Promise<void> {
    this.camId = id;
    this.video = true;
    await this.iniciar();
  }

  async trocarMicrofone(id: string): Promise<void> {
    this.micId = id;
    await this.iniciar();
  }

  ligarMicrofone(ligar: boolean): void {
    this.audio = ligar;
    for (const t of this.fluxo?.getAudioTracks() ?? []) t.enabled = ligar;
  }

  /** Desligar a câmera solta o aparelho (a luz apaga); ligar pede de novo. */
  async ligarCamera(ligar: boolean): Promise<void> {
    this.video = ligar;
    if (!ligar) {
      for (const t of this.fluxo?.getVideoTracks() ?? []) {
        t.stop();
        this.fluxo?.removeTrack(t);
      }
      return;
    }
    await this.iniciar();
  }

  /** Nível do microfone, de 0 a 1. */
  nivel(): number {
    if (!this.analisador || !this.amostra || !this.audio) return 0;
    this.analisador.getByteTimeDomainData(this.amostra);
    let soma = 0;
    for (const v of this.amostra) {
      const x = (v - 128) / 128;
      soma += x * x;
    }
    return Math.min(1, Math.sqrt(soma / this.amostra.length) * 4);
  }

  /** O navegador só deixa o som andar depois de um toque. */
  retomar(): void {
    void this.ctx?.resume().catch(() => {});
  }

  private medir(fluxo: MediaStream): void {
    if (!fluxo.getAudioTracks().length) return;
    try {
      const C = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!C) return;
      this.ctx ??= new C();
      this.fonte?.disconnect();
      this.fonte = this.ctx.createMediaStreamSource(fluxo);
      this.analisador = this.ctx.createAnalyser();
      this.analisador.fftSize = 512;
      this.amostra = new Uint8Array(new ArrayBuffer(this.analisador.fftSize));
      this.fonte.connect(this.analisador);
    } catch {
      this.analisador = null;
    }
  }

  private desligarTrilhas(): void {
    this.fonte?.disconnect();
    this.fonte = null;
    for (const t of this.fluxo?.getTracks() ?? []) t.stop();
    this.fluxo = null;
  }

  /** Solta câmera e microfone (antes de a sala pegar os aparelhos). */
  parar(): void {
    this.parado = true;
    this.desligarTrilhas();
    this.analisador = null;
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
  }
}
