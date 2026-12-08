// Falar com o Ambiance: grava o microfone enquanto o botão está apertado (ou entre dois toques),
// manda para api/voz e fala a resposta em voz alta quando o navegador sabe falar português.
import { novoContextoDeAudio } from "./misturador";

export type EstadoVoz = "parado" | "ouvindo" | "pensando" | "falando";

function tipoDoAudio(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  for (const t of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"]) {
    if (MediaRecorder.isTypeSupported(t)) return t;
  }
  return undefined;
}

export const vozSuportada = (): boolean =>
  typeof MediaRecorder !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

/** Uma gravação curta do microfone, com o nível para animar o ícone. */
export class Microfone {
  private fluxo: MediaStream | null = null;
  private gravador: MediaRecorder | null = null;
  private partes: Blob[] = [];
  private ctx: AudioContext | null = null;
  private analisador: AnalyserNode | null = null;
  private buf: Uint8Array<ArrayBuffer> | null = null;
  inicio = 0;

  get gravando(): boolean {
    return this.gravador?.state === "recording";
  }

  async comecar(): Promise<void> {
    this.fluxo = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    const tipo = tipoDoAudio();
    this.gravador = new MediaRecorder(this.fluxo, tipo ? { mimeType: tipo } : undefined);
    this.partes = [];
    this.gravador.ondataavailable = (e) => {
      if (e.data.size) this.partes.push(e.data);
    };
    this.gravador.start();
    this.inicio = performance.now();
    this.ctx = novoContextoDeAudio();
    if (this.ctx) {
      try {
        const fonte = this.ctx.createMediaStreamSource(this.fluxo);
        this.analisador = this.ctx.createAnalyser();
        this.analisador.fftSize = 512;
        this.buf = new Uint8Array(new ArrayBuffer(this.analisador.fftSize));
        fonte.connect(this.analisador);
      } catch {
        this.analisador = null;
      }
    }
  }

  /** 0..1 */
  nivel(): number {
    if (!this.analisador || !this.buf) return 0;
    this.analisador.getByteTimeDomainData(this.buf);
    let soma = 0;
    for (let i = 0; i < this.buf.length; i++) {
      const v = ((this.buf[i] ?? 128) - 128) / 128;
      soma += v * v;
    }
    return Math.min(1, Math.sqrt(soma / this.buf.length) * 5);
  }

  /** Para e devolve o áudio (null se ficou curto demais para ser fala). */
  async parar(): Promise<Blob | null> {
    const g = this.gravador;
    if (!g) return null;
    const pronto = new Promise<void>((ok) => g.addEventListener("stop", () => ok(), { once: true }));
    if (g.state !== "inactive") g.stop();
    await pronto;
    const duracao = performance.now() - this.inicio;
    this.fechar();
    if (duracao < 350 || this.partes.length === 0) return null;
    return new Blob(this.partes, { type: g.mimeType || "audio/webm" });
  }

  fechar(): void {
    for (const t of this.fluxo?.getTracks() ?? []) t.stop();
    this.fluxo = null;
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.analisador = null;
    this.gravador = null;
  }
}

/** Fala o texto em português do Brasil, se der. Chama `aoTerminar` no fim (ou na hora, se não der). */
export function falar(texto: string, aoComecar: () => void, aoTerminar: () => void): void {
  const s = window.speechSynthesis;
  if (!s || !texto.trim()) {
    aoTerminar();
    return;
  }
  try {
    s.cancel();
    const u = new SpeechSynthesisUtterance(texto);
    u.lang = "pt-BR";
    const vozes = s.getVoices();
    const v = vozes.find((x) => x.lang === "pt-BR") ?? vozes.find((x) => x.lang.toLowerCase().startsWith("pt"));
    if (v) u.voice = v;
    u.rate = 1.02;
    u.onstart = aoComecar;
    u.onend = aoTerminar;
    u.onerror = aoTerminar;
    s.speak(u);
  } catch {
    aoTerminar();
  }
}

export function calar(): void {
  try {
    window.speechSynthesis?.cancel();
  } catch {
    /* nada falando */
  }
}
