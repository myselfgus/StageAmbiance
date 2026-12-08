// Toca o áudio de quem está do outro lado da sala (e o som de uma tela apresentada).
//
// O SDK do RealtimeKit (Core, sem UI Kit) recebe as trilhas dos outros participantes mas NÃO as toca:
// quem usa o UI Kit tem o <rtk-participants-audio>, que faz isso; quem monta a tela à mão precisa
// fazer o mesmo (documentação "Build your own UI": sem ele, "you won't hear other participants").
// Esta classe é o equivalente enxuto do lib/audio.js do @cloudflare/realtimekit-ui 2.2.0: um único
// <audio> com um MediaStream onde entram e saem as trilhas de áudio de cada participante.

/** O que esta classe usa da reunião (o objeto do RealtimeKitClient.init). */
interface TrilhasDe {
  id: string;
  audioEnabled: boolean;
  audioTrack: MediaStreamTrack | null | undefined;
  screenShareEnabled?: boolean;
  screenShareTracks?: { audio?: MediaStreamTrack | null };
}

interface ListaComEventos {
  toArray(): TrilhasDe[];
  on(evento: string, f: (p: TrilhasDe) => void): unknown;
  off?(evento: string, f: (p: TrilhasDe) => void): unknown;
  removeListener?(evento: string, f: (p: TrilhasDe) => void): unknown;
}

export interface ReuniaoComSom {
  participants: { joined: unknown };
  self: { on(evento: string, f: (d: { device?: MediaDeviceInfo; preview?: boolean }) => void): unknown; getCurrentDevices(): { speaker?: { deviceId?: string } | null } };
}

export class SomDaSala {
  private readonly audio: HTMLAudioElement;
  private readonly fluxo = new MediaStream();
  /** chave lógica (audio-<id> / tela-<id>) → id da trilha */
  private readonly trilhaDe = new Map<string, string>();
  /** id da trilha → trilha e chaves que a usam (na reconexão, dois peers podem dividir a mesma) */
  private readonly donos = new Map<string, { trilha: MediaStreamTrack; chaves: Set<string> }>();
  private readonly lista: ListaComEventos;
  private aoBloquear: (() => void) | null = null;
  private fechado = false;

  constructor(reuniao: ReuniaoComSom, aoBloquear?: () => void) {
    this.aoBloquear = aoBloquear ?? null;
    this.audio = document.createElement("audio");
    this.audio.autoplay = true;
    this.audio.setAttribute("playsinline", "");
    this.audio.hidden = true;
    document.body.appendChild(this.audio);
    this.audio.srcObject = this.fluxo;
    this.lista = reuniao.participants.joined as ListaComEventos;

    for (const p of this.lista.toArray()) this.aoMudarAudio(p);
    this.lista.on("audioUpdate", this.aoMudarAudio);
    this.lista.on("participantJoined", this.aoMudarAudio);
    this.lista.on("screenShareUpdate", this.aoMudarTela);
    this.lista.on("participantLeft", this.aoSair);
    reuniao.self.on("deviceUpdate", ({ device, preview }) => {
      if (!preview && device?.kind === "audiooutput") void this.usarSaida(device.deviceId);
    });
    try {
      const falante = reuniao.self.getCurrentDevices().speaker?.deviceId;
      if (falante) void this.usarSaida(falante);
    } catch {
      /* fica a saída padrão */
    }
  }

  private readonly aoMudarAudio = (p: TrilhasDe) => {
    if (p.audioEnabled && p.audioTrack) this.por(`audio-${p.id}`, p.audioTrack);
    else this.tirar(`audio-${p.id}`);
  };

  private readonly aoMudarTela = (p: TrilhasDe) => {
    const t = p.screenShareEnabled ? p.screenShareTracks?.audio : null;
    if (t) this.por(`tela-${p.id}`, t);
    else this.tirar(`tela-${p.id}`);
  };

  private readonly aoSair = (p: TrilhasDe) => {
    this.tirar(`audio-${p.id}`);
    this.tirar(`tela-${p.id}`);
  };

  private por(chave: string, trilha: MediaStreamTrack): void {
    if (this.fechado) return;
    const atual = this.trilhaDe.get(chave);
    if (atual === trilha.id) {
      void this.tocar();
      return;
    }
    if (atual) this.tirar(chave);
    this.trilhaDe.set(chave, trilha.id);
    const d = this.donos.get(trilha.id);
    if (d) d.chaves.add(chave);
    else {
      this.donos.set(trilha.id, { trilha, chaves: new Set([chave]) });
      this.fluxo.addTrack(trilha);
    }
    void this.tocar();
  }

  private tirar(chave: string): void {
    const id = this.trilhaDe.get(chave);
    if (!id) return;
    this.trilhaDe.delete(chave);
    const d = this.donos.get(id);
    if (!d) return;
    d.chaves.delete(chave);
    if (d.chaves.size > 0) return;
    // O Chromium pode continuar tocando uma trilha removida: religa o fluxo depois de tirar.
    const religar = !this.audio.paused;
    if (religar) this.audio.srcObject = null;
    this.fluxo.removeTrack(d.trilha);
    this.donos.delete(id);
    if (religar && this.donos.size > 0) void this.tocar();
  }

  /** Toca (de novo). Se o navegador bloquear o som sem um toque, avisa quem criou. */
  async tocar(): Promise<boolean> {
    if (this.fechado) return false;
    this.audio.srcObject = this.fluxo;
    try {
      await this.audio.play();
      return true;
    } catch (e) {
      if ((e as { name?: string } | null)?.name === "NotAllowedError") this.aoBloquear?.();
      return false;
    }
  }

  private async usarSaida(id: string): Promise<void> {
    const a = this.audio as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
    try {
      await a.setSinkId?.(id);
    } catch {
      /* navegador sem escolha de alto-falante */
    }
  }

  fechar(): void {
    if (this.fechado) return;
    this.fechado = true;
    const tirarOuvinte = (ev: string, f: (p: TrilhasDe) => void) => {
      try {
        if (this.lista.off) this.lista.off(ev, f);
        else this.lista.removeListener?.(ev, f);
      } catch {
        /* sala já fechada */
      }
    };
    tirarOuvinte("audioUpdate", this.aoMudarAudio);
    tirarOuvinte("participantJoined", this.aoMudarAudio);
    tirarOuvinte("screenShareUpdate", this.aoMudarTela);
    tirarOuvinte("participantLeft", this.aoSair);
    for (const { trilha } of this.donos.values()) this.fluxo.removeTrack(trilha);
    this.donos.clear();
    this.trilhaDe.clear();
    this.audio.pause();
    this.audio.srcObject = null;
    this.audio.remove();
  }
}
