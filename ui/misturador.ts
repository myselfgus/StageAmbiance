// Mistura o microfone (e, na sala de vídeo, o áudio de quem está do outro lado) num só fluxo:
// ele alimenta a cópia de segurança e o desenho da onda. As fontes entram e saem sem parar a gravação.

type CtorAudio = typeof AudioContext;

export function novoContextoDeAudio(): AudioContext | null {
  const C: CtorAudio | undefined =
    window.AudioContext ?? (window as unknown as { webkitAudioContext?: CtorAudio }).webkitAudioContext;
  if (!C) return null;
  try {
    return new C();
  } catch {
    return null;
  }
}

/**
 * O contexto parou e precisa ser retomado. No Safari do iPhone, uma ligação ou a Siri deixam o
 * contexto "interrupted" (ou "suspended") e ninguém retoma: a cópia gravaria silêncio.
 */
export function precisaRetomar(estado: string): boolean {
  return estado !== "running" && estado !== "closed";
}

export class Misturador {
  readonly ctx: AudioContext;
  readonly destino: MediaStreamAudioDestinationNode;
  /** Só o microfone, para o nível ("estou sendo ouvido"). */
  private readonly analisadorMic: AnalyserNode;
  /** Tudo junto, para a onda da gravação. */
  private readonly analisadorTudo: AnalyserNode;
  private readonly fontes = new Map<string, { trilha: MediaStreamTrack; no: MediaStreamAudioSourceNode }>();
  private readonly buf: Uint8Array<ArrayBuffer>;
  private retomando: Promise<void> | null = null;
  private fechado = false;
  private readonly aoVoltar = () => {
    if (document.visibilityState === "visible") void this.retomar();
  };

  constructor(ctx: AudioContext) {
    this.ctx = ctx;
    this.destino = ctx.createMediaStreamDestination();
    this.analisadorMic = ctx.createAnalyser();
    this.analisadorMic.fftSize = 512;
    this.analisadorTudo = ctx.createAnalyser();
    this.analisadorTudo.fftSize = 512;
    this.buf = new Uint8Array(new ArrayBuffer(this.analisadorTudo.fftSize));
    ctx.onstatechange = () => {
      if (precisaRetomar(ctx.state)) void this.retomar();
    };
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", this.aoVoltar);
  }

  get fluxo(): MediaStream {
    return this.destino.stream;
  }

  /** Liga ou troca uma fonte. id "mic" é o microfone; os outros, participantes. */
  ligar(id: string, trilha: MediaStreamTrack | null | undefined): void {
    const atual = this.fontes.get(id);
    if (atual && trilha && atual.trilha.id === trilha.id) return;
    if (atual) {
      try {
        atual.no.disconnect();
      } catch {
        /* já desligada */
      }
      this.fontes.delete(id);
    }
    if (!trilha || trilha.readyState === "ended") return;
    try {
      const no = this.ctx.createMediaStreamSource(new MediaStream([trilha]));
      no.connect(this.destino);
      no.connect(this.analisadorTudo);
      if (id === "mic") no.connect(this.analisadorMic);
      this.fontes.set(id, { trilha, no });
    } catch {
      /* trilha que o navegador não aceita: a cópia segue com as outras */
    }
  }

  desligar(id: string): void {
    this.ligar(id, null);
  }

  temMic(): boolean {
    return this.fontes.has("mic");
  }

  /** 0..1 */
  nivel(deQuem: "mic" | "tudo" = "tudo"): number {
    const a = deQuem === "mic" ? this.analisadorMic : this.analisadorTudo;
    a.getByteTimeDomainData(this.buf);
    let soma = 0;
    for (let i = 0; i < this.buf.length; i++) {
      const v = ((this.buf[i] ?? 128) - 128) / 128;
      soma += v * v;
    }
    const rms = Math.sqrt(soma / this.buf.length);
    return Math.min(1, rms * 4.5);
  }

  /** Retoma o contexto parado (uma tentativa por vez). */
  retomar(): Promise<void> {
    if (this.fechado || !precisaRetomar(this.ctx.state)) return Promise.resolve();
    if (!this.retomando) {
      this.retomando = this.ctx
        .resume()
        .catch(() => {
          /* sem gesto do usuário ainda, ou a ligação continua: tenta de novo no próximo aviso */
        })
        .finally(() => {
          this.retomando = null;
        });
    }
    return this.retomando;
  }

  fechar(): void {
    this.fechado = true;
    this.ctx.onstatechange = null;
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", this.aoVoltar);
    for (const id of [...this.fontes.keys()]) this.desligar(id);
    void this.ctx.close().catch(() => {});
  }
}

/** Histórico do nível para a onda que anda (uma barra por amostra). */
export class Historico {
  private readonly valores: number[];
  constructor(tamanho: number) {
    this.valores = Array.from({ length: tamanho }, () => 0);
  }
  empurrar(v: number): number[] {
    this.valores.push(v);
    this.valores.shift();
    return this.valores;
  }
}

/** Mantém a tela acesa enquanto grava (onde o navegador deixa). */
export class TelaAcesa {
  private trava: WakeLockSentinel | null = null;
  private querida = false;
  private readonly aoVoltar = () => {
    if (this.querida && document.visibilityState === "visible") void this.pedir();
  };

  async ligar(): Promise<void> {
    this.querida = true;
    document.addEventListener("visibilitychange", this.aoVoltar);
    await this.pedir();
  }

  private async pedir(): Promise<void> {
    if (!("wakeLock" in navigator) || this.trava) return;
    try {
      this.trava = await navigator.wakeLock.request("screen");
      this.trava.addEventListener("release", () => {
        this.trava = null;
      });
    } catch {
      /* bateria fraca ou aba escondida: segue sem */
    }
  }

  desligar(): void {
    this.querida = false;
    document.removeEventListener("visibilitychange", this.aoVoltar);
    void this.trava?.release().catch(() => {});
    this.trava = null;
  }
}
