// Fila da cópia de segurança: junta as fatias guardadas no aparelho em pedaços numerados e envia.
// Lógica pura (sem IndexedDB nem MediaRecorder), para testar em Node. O lado do navegador está em copia.ts.

export interface Fatia {
  /** Ordem dentro da consulta (cresce sempre, inclusive entre gravações). */
  seq: number;
  /** Segundos de gravação no fim desta fatia. */
  ate: number;
  blob: Blob;
  /** Primeira fatia de uma gravação (traz o cabeçalho do WebM): um pedaço sempre começa nela. */
  inicio?: boolean;
}

export interface MetaCopia {
  /** Próximo número de pedaço a usar. */
  proximo: number;
  /** Pedaço montado e ainda não confirmado: reenvia exatamente o mesmo conteúdo. */
  lote: { numero: number; ateSeq: number } | null;
  /** Até quantos segundos já foi confirmado. */
  enviadoAte: number;
  /** Última seq usada (para continuar a numeração das fatias). */
  ultimaSeq: number;
}

export interface ArmazemCopia {
  guardarFatia(consultaId: string, f: Fatia): Promise<void>;
  /** Fatias guardadas, em ordem de seq. */
  fatias(consultaId: string): Promise<Fatia[]>;
  apagarAte(consultaId: string, ateSeq: number): Promise<void>;
  lerMeta(consultaId: string): Promise<MetaCopia | null>;
  gravarMeta(consultaId: string, meta: MetaCopia): Promise<void>;
  apagarMeta(consultaId: string): Promise<void>;
  /** Consultas com fatias ou pedaço pendente. */
  consultasPendentes(): Promise<string[]>;
}

/** Resultado do envio de um pedaço. */
export type RespostaEnvio = { ok: true; numero: number } | { conflito: true; proximo: number };

export type Enviar = (consultaId: string, numero: number, blob: Blob) => Promise<RespostaEnvio>;

export type EstadoCopia =
  | { tipo: "guardando"; primeiroEnvioMin: number }
  | { tipo: "enviada"; ate: number }
  | { tipo: "enviando"; ate: number }
  | { tipo: "falhou"; ate: number; tentativa: number }
  | { tipo: "sem_suporte" }
  | { tipo: "encerrada"; pendente: boolean };

/** Espera entre tentativas: 2 s, 4 s, 8 s... até 60 s. */
export function esperaDaTentativa(tentativa: number): number {
  return Math.min(60_000, 2_000 * 2 ** Math.max(0, tentativa - 1));
}

function relogio(segundos: number): string {
  const s = Math.max(0, Math.floor(segundos));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const dois = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${dois(m)}:${dois(ss)}` : `${dois(m)}:${dois(ss)}`;
}

/** Texto do cartão "Cópia de segurança". */
export function textoCopia(e: EstadoCopia): string {
  switch (e.tipo) {
    case "guardando":
      return `Cópia de segurança no aparelho. Primeiro envio aos ${e.primeiroEnvioMin} minutos.`;
    case "enviando":
    case "enviada":
      return e.ate > 0
        ? `Cópia de segurança enviada até ${relogio(e.ate)}.`
        : "Cópia de segurança no aparelho. Enviando agora.";
    case "falhou":
      return e.ate > 0
        ? `Cópia de segurança enviada até ${relogio(e.ate)}. O resto fica no aparelho e vai quando a internet voltar.`
        : "Cópia de segurança no aparelho. Vai quando a internet voltar.";
    case "sem_suporte":
      return "Este navegador não guarda cópia de segurança. A gravação da sala segue normalmente.";
    case "encerrada":
      return e.pendente
        ? "Parte da cópia de segurança ficou no aparelho. Ela é enviada na próxima vez que você abrir o Ambiance."
        : "Cópia de segurança enviada.";
  }
}

export function metaInicial(proximo: number): MetaCopia {
  return { proximo, lote: null, enviadoAte: 0, ultimaSeq: 0 };
}

/**
 * Última seq do próximo pedaço. Um pedaço nunca junta duas gravações: termina antes da fatia que
 * começa a gravação seguinte, porque o servidor só reconhece o cabeçalho no começo de cada pedaço.
 */
export function fimDoLote(fatias: Fatia[]): number {
  for (let i = 1; i < fatias.length; i++) if (fatias[i]!.inicio) return fatias[i - 1]!.seq;
  return fatias[fatias.length - 1]!.seq;
}

interface OpcoesFila {
  consultaId: string;
  armazem: ArmazemCopia;
  enviar: Enviar;
  /** Avisa a tela quando muda o estado. */
  aoMudar?: (e: EstadoCopia) => void;
  /** Troca o relógio nos testes. */
  esperar?: (ms: number) => Promise<void>;
}

/**
 * Uma fila por consulta. `enviarPendentes` monta um pedaço com tudo o que está guardado,
 * envia, e só apaga do aparelho depois de confirmado. Um envio por vez.
 */
export class FilaCopia {
  readonly consultaId: string;
  private readonly armazem: ArmazemCopia;
  private readonly enviar: Enviar;
  private readonly esperar: (ms: number) => Promise<void>;
  private ocupada: Promise<boolean> | null = null;
  private meta: MetaCopia | null = null;
  private carregando: Promise<MetaCopia> | null = null;
  /** Muda quando o registro é apagado (leituras antigas são descartadas). */
  private geracao = 0;
  /** Gravações ativas desta consulta neste aparelho. */
  private gravacoes = 0;
  /** Quem acompanha o estado (o gravador da consulta, quando existe). */
  aoMudar: (e: EstadoCopia) => void;
  estado: EstadoCopia = { tipo: "guardando", primeiroEnvioMin: 5 };

  constructor(o: OpcoesFila) {
    this.consultaId = o.consultaId;
    this.armazem = o.armazem;
    this.enviar = o.enviar;
    this.aoMudar = o.aoMudar ?? (() => {});
    this.esperar = o.esperar ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /**
   * Carrega o que já existe; `proximoServidor` é o próximo número que o servidor ainda não tem.
   * A fila é uma só por consulta: chamar de novo reaproveita o registro já carregado (um envio em
   * curso continua com o mesmo).
   */
  async preparar(proximoServidor: number | null): Promise<MetaCopia> {
    const meta = await this.carregar();
    // O servidor sabe melhor qual número está livre, mas nunca volta atrás de um lote montado.
    if (proximoServidor !== null && !meta.lote && proximoServidor > meta.proximo) meta.proximo = proximoServidor;
    await this.armazem.gravarMeta(this.consultaId, meta);
    return meta;
  }

  private carregar(): Promise<MetaCopia> {
    if (this.meta) return Promise.resolve(this.meta);
    if (!this.carregando) {
      const geracao = this.geracao;
      const p: Promise<MetaCopia> = this.armazem
        .lerMeta(this.consultaId)
        .then((salvo) => {
          // O registro foi apagado durante a leitura: lê de novo.
          if (geracao !== this.geracao) return this.carregar();
          this.meta ??= salvo ?? metaInicial(1);
          return this.meta;
        })
        .finally(() => {
          if (this.carregando === p) this.carregando = null;
        });
      this.carregando = p;
    }
    return this.carregando;
  }

  /** Uma gravação desta consulta começou: nada do registro é apagado até ela parar. */
  comecarGravacao(): void {
    this.gravacoes += 1;
  }

  pararGravacao(): void {
    this.gravacoes = Math.max(0, this.gravacoes - 1);
  }

  get gravando(): boolean {
    return this.gravacoes > 0;
  }

  private mudar(e: EstadoCopia): void {
    this.estado = e;
    this.aoMudar(e);
  }

  async proximaSeq(): Promise<number> {
    const meta = this.meta ?? (await this.preparar(null));
    meta.ultimaSeq += 1;
    await this.armazem.gravarMeta(this.consultaId, meta);
    return meta.ultimaSeq;
  }

  /** `inicio`: primeira fatia de uma gravação nova. */
  async guardar(blob: Blob, ate: number, inicio = false): Promise<void> {
    if (blob.size === 0) return;
    const seq = await this.proximaSeq();
    await this.armazem.guardarFatia(this.consultaId, inicio ? { seq, ate, blob, inicio } : { seq, ate, blob });
  }

  /**
   * Envia o que está guardado. `tentativas` limita as novas tentativas (Infinity durante a gravação).
   * Devolve true se não sobrou nada no aparelho.
   */
  enviarPendentes(tentativas = Infinity): Promise<boolean> {
    if (this.ocupada) return this.ocupada.then(() => this.enviarPendentes(tentativas));
    const p = this.ciclo(tentativas).finally(() => {
      this.ocupada = null;
    });
    this.ocupada = p;
    return p;
  }

  private async ciclo(tentativas: number): Promise<boolean> {
    const meta = this.meta ?? (await this.preparar(null));
    for (;;) {
      const fatias = await this.armazem.fatias(this.consultaId);
      if (!meta.lote) {
        if (fatias.length === 0) return true;
        meta.lote = { numero: meta.proximo, ateSeq: fimDoLote(fatias) };
        await this.armazem.gravarMeta(this.consultaId, meta);
      }
      const lote = meta.lote;
      const doLote = fatias.filter((f) => f.seq <= lote.ateSeq);
      if (doLote.length === 0) {
        // As fatias desse lote já foram apagadas: o lote foi confirmado antes de recarregar.
        meta.lote = null;
        await this.armazem.gravarMeta(this.consultaId, meta);
        continue;
      }
      const ok = await this.enviarLote(meta, doLote, tentativas);
      if (!ok) return false;
    }
  }

  private async enviarLote(meta: MetaCopia, doLote: Fatia[], tentativas: number): Promise<boolean> {
    const lote = meta.lote!;
    const tipo = doLote[0]!.blob.type || "audio/webm";
    const blob = new Blob(
      doLote.map((f) => f.blob),
      { type: tipo },
    );
    const ate = doLote[doLote.length - 1]!.ate;
    // Pedaço que abre uma gravação: o tempo enviado recomeça (o "ate" é contado por gravação).
    const novaGravacao = doLote[0]!.inicio === true;
    let tentativa = 0;
    let conflitos = 0;
    this.mudar({ tipo: "enviando", ate: novaGravacao ? 0 : meta.enviadoAte });
    for (;;) {
      try {
        const r = await this.enviar(this.consultaId, lote.numero, blob);
        if ("conflito" in r) {
          conflitos += 1;
          if (conflitos > 20) throw new Error("numeração da cópia não fechou");
          // O número já tem outro conteúdo: usa o próximo livre e manda o mesmo pedaço.
          lote.numero = Math.max(r.proximo, lote.numero + 1);
          await this.armazem.gravarMeta(this.consultaId, meta);
          continue;
        }
        await this.armazem.apagarAte(this.consultaId, lote.ateSeq);
        meta.proximo = Math.max(meta.proximo, r.numero + 1, lote.numero + 1);
        meta.enviadoAte = novaGravacao ? ate : Math.max(meta.enviadoAte, ate);
        meta.lote = null;
        await this.armazem.gravarMeta(this.consultaId, meta);
        this.mudar({ tipo: "enviada", ate: meta.enviadoAte });
        return true;
      } catch {
        tentativa += 1;
        this.mudar({ tipo: "falhou", ate: meta.enviadoAte, tentativa });
        if (tentativa > tentativas) return false;
        await this.esperar(esperaDaTentativa(tentativa));
      }
    }
  }

  /**
   * Depois de tudo enviado, limpa o registro da consulta no aparelho. Nunca com gravação ativa nem
   * com envio em curso: a primeira fatia de uma gravação nova (a do cabeçalho) se perderia.
   */
  async limparSeVazia(): Promise<boolean> {
    if (this.gravando || this.ocupada) return false;
    const fatias = await this.armazem.fatias(this.consultaId);
    // Confere de novo depois de ler: uma gravação pode ter começado enquanto isso.
    if (fatias.length > 0 || this.meta?.lote || this.gravando || this.ocupada) return false;
    // Sem esperar nada entre a conferência e o pedido de apagar: quem chegar depois cria um registro novo.
    this.meta = null;
    this.carregando = null;
    this.geracao += 1;
    await this.armazem.apagarMeta(this.consultaId);
    return true;
  }
}

interface OpcoesCopias {
  armazem: () => Promise<ArmazemCopia>;
  enviar: Enviar;
  esperar?: (ms: number) => Promise<void>;
}

/**
 * As cópias guardadas neste aparelho: uma única FilaCopia por consulta (a das sobras e a do
 * gravador são a mesma) e o envio das sobras de cada consulta, que a gravação nova espera.
 */
export class CopiasDoAparelho {
  private readonly filas = new Map<string, FilaCopia>();
  private readonly sobras = new Map<string, Promise<void>>();
  /** Termina quando já se sabe quais consultas têm sobras. */
  private listagem: Promise<void> = Promise.resolve();

  constructor(private readonly o: OpcoesCopias) {}

  async fila(consultaId: string): Promise<FilaCopia> {
    const armazem = await this.o.armazem();
    let f = this.filas.get(consultaId);
    if (!f) {
      f = new FilaCopia({
        consultaId,
        armazem,
        enviar: this.o.enviar,
        ...(this.o.esperar ? { esperar: this.o.esperar } : {}),
      });
      this.filas.set(consultaId, f);
    }
    return f;
  }

  /** Na abertura: envia o que ficou no aparelho (página recarregada, internet caída). */
  enviarSobras(aoTerminar?: (consultaId: string, tudo: boolean) => void): Promise<void> {
    let soltar: () => void = () => {};
    this.listagem = new Promise<void>((ok) => (soltar = ok));
    return (async () => {
      try {
        const arm = await this.o.armazem();
        const ids = await arm.consultasPendentes();
        const envios = ids.map((id) => this.enviarDa(id, 4, aoTerminar));
        soltar();
        await Promise.all(envios);
      } catch {
        /* sem armazém: nada a enviar */
      } finally {
        soltar();
      }
    })();
  }

  /** Espera terminar o envio das sobras desta consulta (se houver). */
  async esperarSobras(consultaId: string): Promise<void> {
    await this.listagem;
    await this.sobras.get(consultaId)?.catch(() => {});
  }

  /**
   * Antes de encerrar uma consulta que caiu: espera as sobras dela e, se ainda sobrou algo no
   * aparelho, tenta mais uma vez.
   */
  async enviarSobrasDa(consultaId: string): Promise<void> {
    await this.esperarSobras(consultaId);
    const f = this.filas.get(consultaId);
    if (f?.gravando) return;
    let pendentes: string[];
    try {
      pendentes = await (await this.o.armazem()).consultasPendentes();
    } catch {
      return;
    }
    if (pendentes.includes(consultaId)) await this.enviarDa(consultaId, 3);
  }

  private enviarDa(consultaId: string, tentativas: number, aoTerminar?: (consultaId: string, tudo: boolean) => void): Promise<void> {
    const antes = this.sobras.get(consultaId) ?? Promise.resolve();
    const p = antes
      .catch(() => {})
      .then(async () => {
        let tudo = false;
        try {
          const fila = await this.fila(consultaId);
          await fila.preparar(null);
          tudo = await fila.enviarPendentes(tentativas);
          if (tudo) await fila.limparSeVazia();
        } catch {
          tudo = false;
        }
        aoTerminar?.(consultaId, tudo);
      });
    this.sobras.set(consultaId, p);
    void p.finally(() => {
      if (this.sobras.get(consultaId) === p) this.sobras.delete(consultaId);
    });
    return p;
  }
}

/** Armazém em memória (testes e navegador sem IndexedDB). */
export class ArmazemMemoria implements ArmazemCopia {
  private readonly dados = new Map<string, Fatia[]>();
  private readonly metas = new Map<string, MetaCopia>();

  async guardarFatia(id: string, f: Fatia): Promise<void> {
    const l = this.dados.get(id) ?? [];
    l.push(f);
    l.sort((a, b) => a.seq - b.seq);
    this.dados.set(id, l);
  }
  async fatias(id: string): Promise<Fatia[]> {
    return [...(this.dados.get(id) ?? [])];
  }
  async apagarAte(id: string, ateSeq: number): Promise<void> {
    this.dados.set(
      id,
      (this.dados.get(id) ?? []).filter((f) => f.seq > ateSeq),
    );
  }
  async lerMeta(id: string): Promise<MetaCopia | null> {
    const m = this.metas.get(id);
    return m ? (JSON.parse(JSON.stringify(m)) as MetaCopia) : null;
  }
  async gravarMeta(id: string, meta: MetaCopia): Promise<void> {
    this.metas.set(id, JSON.parse(JSON.stringify(meta)) as MetaCopia);
  }
  async apagarMeta(id: string): Promise<void> {
    this.metas.delete(id);
    this.dados.delete(id);
  }
  async consultasPendentes(): Promise<string[]> {
    const ids = new Set<string>();
    for (const [id, l] of this.dados) if (l.length) ids.add(id);
    for (const [id, m] of this.metas) if (m.lote) ids.add(id);
    return [...ids];
  }
}
