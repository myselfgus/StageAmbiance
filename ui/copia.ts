// Cópia de segurança no navegador: grava o áudio misturado em fatias de 10 s, guarda cada fatia no
// IndexedDB e, a cada `copiaMinutos`, envia o acumulado como um pedaço numerado (PUT api/consultas/:id/copia/:n).
// Só apaga do aparelho o que o servidor confirmou. O que sobrar vai na próxima abertura.
import { api } from "./api";
import {
  ArmazemMemoria,
  CopiasDoAparelho,
  FilaCopia,
  textoCopia,
  type ArmazemCopia,
  type EstadoCopia,
  type Fatia,
  type MetaCopia,
} from "./copia-fila";

export { textoCopia, type EstadoCopia };

const BANCO = "ambiance-copia";
const VERSAO = 1;
const FATIA_MS = 10_000;

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((ok, erro) => {
    r.onsuccess = () => ok(r.result);
    r.onerror = () => erro(r.error);
  });
}

function fim(t: IDBTransaction): Promise<void> {
  return new Promise((ok, erro) => {
    t.oncomplete = () => ok();
    t.onerror = () => erro(t.error);
    t.onabort = () => erro(t.error);
  });
}

interface LinhaFatia {
  consultaId: string;
  seq: number;
  ate: number;
  blob: Blob;
  inicio?: boolean;
}

class ArmazemIdb implements ArmazemCopia {
  private constructor(private readonly db: IDBDatabase) {}

  static async abrir(): Promise<ArmazemIdb> {
    const r = indexedDB.open(BANCO, VERSAO);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains("fatias")) {
        const s = db.createObjectStore("fatias", { keyPath: ["consultaId", "seq"] });
        s.createIndex("consulta", "consultaId");
      }
      if (!db.objectStoreNames.contains("metas")) db.createObjectStore("metas");
    };
    return new ArmazemIdb(await req(r));
  }

  async guardarFatia(consultaId: string, f: Fatia): Promise<void> {
    const t = this.db.transaction("fatias", "readwrite");
    const linha: LinhaFatia = { consultaId, seq: f.seq, ate: f.ate, blob: f.blob, ...(f.inicio ? { inicio: true } : {}) };
    t.objectStore("fatias").put(linha);
    await fim(t);
  }

  async fatias(consultaId: string): Promise<Fatia[]> {
    const t = this.db.transaction("fatias", "readonly");
    const faixa = IDBKeyRange.bound([consultaId, -Infinity], [consultaId, Infinity]);
    const linhas = (await req(t.objectStore("fatias").getAll(faixa))) as LinhaFatia[];
    return linhas
      .map((l): Fatia => ({ seq: l.seq, ate: l.ate, blob: l.blob, ...(l.inicio ? { inicio: true } : {}) }))
      .sort((a, b) => a.seq - b.seq);
  }

  async apagarAte(consultaId: string, ateSeq: number): Promise<void> {
    const t = this.db.transaction("fatias", "readwrite");
    t.objectStore("fatias").delete(IDBKeyRange.bound([consultaId, -Infinity], [consultaId, ateSeq]));
    await fim(t);
  }

  async lerMeta(consultaId: string): Promise<MetaCopia | null> {
    const t = this.db.transaction("metas", "readonly");
    const m = (await req(t.objectStore("metas").get(consultaId))) as MetaCopia | undefined;
    return m ?? null;
  }

  async gravarMeta(consultaId: string, meta: MetaCopia): Promise<void> {
    const t = this.db.transaction("metas", "readwrite");
    t.objectStore("metas").put(meta, consultaId);
    await fim(t);
  }

  async apagarMeta(consultaId: string): Promise<void> {
    const t = this.db.transaction(["metas", "fatias"], "readwrite");
    t.objectStore("metas").delete(consultaId);
    t.objectStore("fatias").delete(IDBKeyRange.bound([consultaId, -Infinity], [consultaId, Infinity]));
    await fim(t);
  }

  async consultasPendentes(): Promise<string[]> {
    const t = this.db.transaction(["metas", "fatias"], "readonly");
    const ids = new Set<string>();
    const chaves = (await req(t.objectStore("fatias").index("consulta").getAllKeys())) as unknown as [string, number][];
    for (const k of chaves) if (Array.isArray(k) && typeof k[0] === "string") ids.add(k[0]);
    const metas = t.objectStore("metas");
    const nomes = (await req(metas.getAllKeys())) as string[];
    for (const id of nomes) {
      const m = (await req(metas.get(id))) as MetaCopia | undefined;
      if (m?.lote) ids.add(id);
    }
    return [...ids];
  }
}

let armazem: Promise<ArmazemCopia> | null = null;

/** IndexedDB quando existe; sem ele (aba privada em alguns navegadores), memória. */
function obterArmazem(): Promise<ArmazemCopia> {
  if (!armazem) {
    armazem = (typeof indexedDB !== "undefined" ? ArmazemIdb.abrir() : Promise.reject(new Error("sem IndexedDB"))).catch(
      () => new ArmazemMemoria() as ArmazemCopia,
    );
  }
  return armazem;
}

/** Uma fila por consulta, dividida entre o envio das sobras e o gravador. */
const copias = new CopiasDoAparelho({ armazem: obterArmazem, enviar: (id, n, b) => api.copia(id, n, b) });

/** Tipo que o navegador grava. Opus em WebM, como o servidor espera; Safari pode não ter. */
export function tipoDeGravacao(): string | null {
  if (typeof MediaRecorder === "undefined") return null;
  for (const t of ["audio/webm;codecs=opus", "audio/webm"]) {
    if (MediaRecorder.isTypeSupported(t)) return t;
  }
  return null;
}

export const copiaSuportada = (): boolean => tipoDeGravacao() !== null;

interface OpcoesGravador {
  consultaId: string;
  fluxo: MediaStream;
  proximoPedaco: number;
  copiaMinutos: number;
  aoMudar: (e: EstadoCopia) => void;
}

/** A cópia de uma consulta em andamento. */
export class GravadorCopia {
  private fila: FilaCopia | null = null;
  private gravador: MediaRecorder | null = null;
  private inicio = 0;
  private intervalo = 0;
  private parado: Promise<void> | null = null;
  private gravacoes: Promise<void> = Promise.resolve();
  /** Esta gravação está marcada como ativa na fila. */
  private gravando = false;
  estado: EstadoCopia;

  constructor(private readonly o: OpcoesGravador) {
    this.estado = { tipo: "guardando", primeiroEnvioMin: o.copiaMinutos };
  }

  private mudar(e: EstadoCopia): void {
    // Antes do primeiro envio, "enviando" sem nada enviado ainda mostra a frase do começo.
    this.estado = e.tipo === "enviando" && e.ate === 0 ? { tipo: "guardando", primeiroEnvioMin: this.o.copiaMinutos } : e;
    this.o.aoMudar(this.estado);
  }

  async comecar(): Promise<void> {
    const tipo = tipoDeGravacao();
    if (!tipo) {
      this.mudar({ tipo: "sem_suporte" });
      return;
    }
    // A mesma fila das sobras desta consulta, se houver. A gravação começa já; os envios esperam as sobras.
    const fila = await copias.fila(this.o.consultaId);
    this.fila = fila;
    fila.comecarGravacao();
    this.gravando = true;
    fila.aoMudar = (e) => this.mudar(e);
    try {
      await fila.preparar(this.o.proximoPedaco);
    } catch (e) {
      this.soltarFila();
      throw e;
    }
    // Sobras de uma gravação anterior desta consulta vão antes, para manter a ordem.
    void this.enviarDepoisDasSobras();

    let g: MediaRecorder;
    try {
      g = new MediaRecorder(this.o.fluxo, { mimeType: tipo, audioBitsPerSecond: 32_000 });
    } catch (e) {
      this.soltarFila();
      throw e;
    }
    this.gravador = g;
    this.inicio = performance.now();
    let primeira = true;
    g.ondataavailable = (ev) => {
      const ate = (performance.now() - this.inicio) / 1000;
      const blob = ev.data;
      // A primeira fatia traz o cabeçalho: abre um pedaço novo, sem juntar com sobras de antes.
      const inicio = primeira && blob.size > 0;
      if (inicio) primeira = false;
      // Guarda em ordem, uma de cada vez.
      this.gravacoes = this.gravacoes.then(() => fila.guardar(blob, ate, inicio)).catch(() => {});
    };
    g.start(FATIA_MS);
    this.mudar({ tipo: "guardando", primeiroEnvioMin: this.o.copiaMinutos });
    this.intervalo = window.setInterval(
      () => {
        void this.gravacoes.then(() => this.enviarDepoisDasSobras());
      },
      Math.max(1, this.o.copiaMinutos) * 60_000,
    );
  }

  private async enviarDepoisDasSobras(tentativas = Infinity): Promise<boolean> {
    await copias.esperarSobras(this.o.consultaId);
    return this.fila ? this.fila.enviarPendentes(tentativas) : true;
  }

  /** A gravação desta consulta acabou: a fila pode voltar a ser limpa. */
  private soltarFila(): void {
    if (!this.gravando) return;
    this.gravando = false;
    this.fila?.pararGravacao();
  }

  /** Para o gravador e espera a última fatia ser guardada. */
  async parar(): Promise<void> {
    window.clearInterval(this.intervalo);
    const g = this.gravador;
    if (g && g.state !== "inactive" && !this.parado) {
      this.parado = new Promise<void>((ok) => {
        g.addEventListener("stop", () => ok(), { once: true });
        try {
          g.stop();
        } catch {
          ok();
        }
      });
    }
    await this.parado;
    await this.gravacoes;
    this.soltarFila();
  }

  /** Envia o resto (algumas tentativas) e diz se tudo saiu do aparelho. */
  async enviarResto(): Promise<boolean> {
    await this.parar();
    const fila = this.fila;
    if (!fila) return true;
    const tudo = await this.enviarDepoisDasSobras(3);
    if (tudo) await fila.limparSeVazia();
    this.mudar({ tipo: "encerrada", pendente: !tudo });
    // Daqui em diante, um envio das sobras desta consulta não mexe mais nesta tela.
    fila.aoMudar = () => {};
    return tudo;
  }

  /** Página fechando: só para o gravador (a última fatia fica no aparelho). */
  pararJa(): void {
    window.clearInterval(this.intervalo);
    try {
      if (this.gravador && this.gravador.state !== "inactive") this.gravador.stop();
    } catch {
      /* já parado */
    }
  }
}

/** Na abertura: envia sobras de consultas que ficaram no aparelho (página recarregada, internet caída). */
export function enviarSobras(aoTerminar?: (consultaId: string, tudo: boolean) => void): Promise<void> {
  if (typeof indexedDB === "undefined") return Promise.resolve();
  return copias.enviarSobras(aoTerminar);
}

/** Espera o envio das sobras desta consulta (e tenta de novo o que ainda estiver no aparelho). */
export function enviarSobrasDa(consultaId: string): Promise<void> {
  if (typeof indexedDB === "undefined") return Promise.resolve();
  return copias.enviarSobrasDa(consultaId);
}
