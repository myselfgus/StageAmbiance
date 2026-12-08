// Estado compartilhado da tela: rota atual, consultas de hoje e navegação.
import type { ConsultaResumo, Hoje } from "../src/contratos";
import { api, mensagemDe } from "./api";
import { enderecoDaRota, mesmaRota, rotaDoCaminho, type Rota } from "./estado";

type Ouvinte = () => void;

/** Pedido para a tela da consulta fazer algo assim que abrir (vindo do agente ou das sugestões). */
export type Pendente = { consultaId: string; fazer: "gravar" | "sala" | "documentos" } | null;

class Contexto {
  rota: Rota = { tela: "inicio" };
  hoje: Hoje | null = null;
  erroHoje: string | null = null;
  /** Consultas que não estão em hoje (abertas por busca ou por endereço). */
  private extras = new Map<string, ConsultaResumo>();
  pendente: Pendente = null;
  /** "Gravar agora" no celular: escolher paciente e já gravar. */
  gravarAgora = false;
  private readonly ouvintesRota = new Set<Ouvinte>();
  private readonly ouvintesHoje = new Set<Ouvinte>();
  private carregando: Promise<void> | null = null;
  /** Fase marcada aqui (encerrou, gravando) que vale até o servidor alcançar, por alguns minutos. */
  private marcadas = new Map<string, { fase: ConsultaResumo["fase"]; situacao: string; ate: number }>();

  pastaBase(): string {
    return new URL(".", document.baseURI).pathname;
  }

  lerRota(): Rota {
    return rotaDoCaminho(location.pathname, this.pastaBase());
  }

  /** Muda de tela sem recarregar. Síncrono: o clique continua valendo como gesto (áudio, arquivo). */
  ir(r: Rota, o: { substituir?: boolean } = {}): void {
    const mudou = !mesmaRota(r, this.rota);
    this.rota = r;
    const url = new URL(enderecoDaRota(r), document.baseURI).href;
    if (o.substituir || !mudou) history.replaceState(null, "", url);
    else history.pushState(null, "", url);
    for (const f of [...this.ouvintesRota]) f();
  }

  aoMudarRota(f: Ouvinte): () => void {
    this.ouvintesRota.add(f);
    return () => this.ouvintesRota.delete(f);
  }

  aoMudarHoje(f: Ouvinte): () => void {
    this.ouvintesHoje.add(f);
    return () => this.ouvintesHoje.delete(f);
  }

  avisarHoje(): void {
    for (const f of [...this.ouvintesHoje]) {
      try {
        f();
      } catch {
        /* uma parte da tela não derruba as outras */
      }
    }
  }

  recarregarHoje(): Promise<void> {
    if (this.carregando) return this.carregando;
    this.carregando = api
      .hoje()
      .then((h) => {
        this.aplicarMarcadas(h.consultas);
        this.hoje = h;
        this.erroHoje = null;
      })
      .catch((e) => {
        this.erroHoje = mensagemDe(e);
      })
      .finally(() => {
        this.carregando = null;
        this.avisarHoje();
      });
    return this.carregando;
  }

  consultas(): ConsultaResumo[] {
    return this.hoje?.consultas ?? [];
  }

  consulta(id: string): ConsultaResumo | undefined {
    return this.consultas().find((c) => c.id === id) ?? this.extras.get(id);
  }

  guardarConsulta(c: ConsultaResumo): void {
    const lista = this.hoje?.consultas;
    const i = lista ? lista.findIndex((x) => x.id === c.id) : -1;
    if (lista && i >= 0) lista[i] = c;
    else this.extras.set(c.id, c);
    this.avisarHoje();
  }

  /** Muda a fase vista localmente (antes de o servidor mostrar a mudança). */
  marcarFase(id: string, fase: ConsultaResumo["fase"], situacao?: string): void {
    const c = this.consulta(id);
    if (!c) return;
    c.fase = fase;
    if (situacao) c.situacao = situacao;
    this.marcadas.set(id, { fase, situacao: c.situacao, ate: Date.now() + 3 * 60_000 });
    this.avisarHoje();
  }

  /** O servidor ainda mostra a fase antiga logo depois de gravar ou encerrar: segura a marcada. */
  private aplicarMarcadas(cs: ConsultaResumo[]): void {
    const ordem: ConsultaResumo["fase"][] = ["agendada", "aberta", "gravando", "sala", "preparo", "pronta"];
    const agora = Date.now();
    for (const c of cs) {
      const m = this.marcadas.get(c.id);
      if (!m) continue;
      if (m.ate < agora || c.fase === "falhou" || ordem.indexOf(c.fase) >= ordem.indexOf(m.fase)) {
        this.marcadas.delete(c.id);
        continue;
      }
      c.fase = m.fase;
      c.situacao = m.situacao;
    }
  }
}

export const app = new Contexto();
