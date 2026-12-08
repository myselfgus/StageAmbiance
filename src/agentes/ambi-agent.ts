/**
 * AmbiAgent: o agente de voz e texto do profissional (um por profissional, nome env.PROFISSIONAL).
 * Chamado por RPC do próprio worker (agentes/acesso.ts), sem decorators. Ver AGENTS.md, "AmbiAgent".
 *
 * Guarda em SQLite: os turnos da conversa (só o texto do médico e do agente, com a origem: tela, MCP
 * ou DoctorAgent; cada conversa usa só os turnos da mesma origem) e as falas ao vivo das
 * consultas (só para os agentes; não são a transcrição da consulta). No estado: o cache das sugestões
 * e as consultas acompanhadas até os documentos ficarem prontos.
 */
import { Agent } from "agents";
import { generateText, stepCountIs } from "ai";
import type { AcaoTela, ConsultaResumo, PedidoAgente, RespostaAgente, Sugestao } from "../contratos";
import type { Env } from "../env";
import { hoje, preparo, resumoDe } from "../nucleo/consultas";
import { pedidoSugestoes, sistemaAmbi, type ContextoAmbi } from "../prompts";
import type { AmbiAgentRpc, FalaAoVivo } from "./acesso";
import {
  ACOMPANHAR_INTERVALO_S,
  FALAS_CONTEXTO,
  FALAS_GUARDADAS,
  FALAS_VALIDADE_MS,
  RE_CONSULTA_ID,
  SUGESTOES_VALIDADE_MS,
  TURNOS_CONTEXTO,
  acompanhadasValidas,
  agoraPorExtenso,
  cortar,
  escolherConsultaAtual,
  extrairJson,
  faltaColunaOrigem,
  juntarAcoes,
  montarContexto,
  origemDaTela,
  paraFala,
  separarApoio,
  sugestoesDeterministicas,
  ultimosTurnos,
  validarFala,
  validarSugestoes,
  type Acompanhada,
  ORIGENS_TURNO,
  type OrigemTurno,
  type Turno,
} from "./ambi-logica";
import { executarComando, rotuloDoComando, validarComando, type Comando, type ResultadoComando } from "./comandos";
import { criarFerramentas } from "./ferramentas";
import { modeloConversa, modeloRapido, OPCOES_GEMINI, transcrever } from "./modelo";

export interface EstadoAmbi {
  sugestoes?: { em: number; lista: Sugestao[] };
  acompanhando: Acompanhada[];
}

/** Turnos guardados (o contexto usa só os últimos TURNOS_CONTEXTO). */
const TURNOS_GUARDADOS = 400;

/** Tarefas A2A ficam 7 dias para tasks/get. */
const A2A_VALIDADE_MS = 7 * 24 * 3600_000;

const NAO_ENTENDI = "Não consegui ouvir. Pode repetir?";
const SEM_RESPOSTA = "Não consegui responder agora. Tente de novo em instantes.";

type Tela = ContextoAmbi["tela"];
type Canal = ContextoAmbi["canal"];

function log(evento: string, extra: Record<string, unknown> = {}) {
  console.error(JSON.stringify({ evento, ...extra }));
}

function erroTexto(e: unknown): string {
  return e instanceof Error ? `${e.name}: ${e.message}` : String(e);
}

export class AmbiAgent extends Agent<Env, EstadoAmbi> implements AmbiAgentRpc {
  override initialState: EstadoAmbi = { acompanhando: [] };

  private tabelasProntas = false;

  override onStart(): void {
    this.garantirTabelas();
  }

  private garantirTabelas(): void {
    if (this.tabelasProntas) return;
    this.sql`CREATE TABLE IF NOT EXISTS ambi_turnos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      papel TEXT NOT NULL,
      texto TEXT NOT NULL,
      em INTEGER NOT NULL,
      origem TEXT NOT NULL DEFAULT 'tela'
    )`;
    // Tabela de antes da origem: os turnos antigos eram da tela.
    if (faltaColunaOrigem(this.sql<{ name: string }>`PRAGMA table_info(ambi_turnos)`)) {
      this.sql`ALTER TABLE ambi_turnos ADD COLUMN origem TEXT NOT NULL DEFAULT 'tela'`;
    }
    this.sql`CREATE INDEX IF NOT EXISTS ambi_turnos_origem ON ambi_turnos (origem, id)`;
    this.sql`CREATE TABLE IF NOT EXISTS ambi_falas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      consulta TEXT NOT NULL,
      meeting TEXT NOT NULL,
      em INTEGER NOT NULL,
      papel TEXT NOT NULL,
      nome TEXT NOT NULL,
      texto TEXT NOT NULL,
      recebida INTEGER NOT NULL
    )`;
    this.sql`CREATE INDEX IF NOT EXISTS ambi_falas_consulta ON ambi_falas (consulta, id)`;
    this.sql`CREATE TABLE IF NOT EXISTS a2a_tarefas (id TEXT PRIMARY KEY, json TEXT NOT NULL, em INTEGER NOT NULL)`;
    this.tabelasProntas = true;
  }

  // ---------- RPC (AmbiAgentRpc) ----------

  async conversar(pedido: PedidoAgente): Promise<RespostaAgente> {
    const texto = typeof pedido?.texto === "string" ? pedido.texto.trim() : "";
    if (!texto) return { texto: "Não entendi. Pode repetir?", acoes: [] };
    const r = await this.turno(texto, {
      tela: pedido.contexto?.tela ?? "inicio",
      consultaId: pedido.contexto?.consultaId,
      canal: "texto",
    });
    return { ...separarApoio(r.texto), acoes: r.acoes };
  }

  async ouvir(audio: ArrayBuffer, mime: string, contexto?: PedidoAgente["contexto"]): Promise<RespostaAgente & { ouvido: string }> {
    let ouvido = "";
    try {
      ouvido = await transcrever(this.env, audio, mime);
    } catch {
      return { texto: "Não consegui ouvir agora. Tente de novo ou digite.", acoes: [], ouvido: "" };
    }
    if (!ouvido) return { texto: NAO_ENTENDI, acoes: [], ouvido: "" };
    const r = await this.turno(ouvido, { tela: contexto?.tela ?? "inicio", consultaId: contexto?.consultaId, canal: "voz" });
    const { texto, apoio } = separarApoio(r.texto);
    return { texto: paraFala(texto) || SEM_RESPOSTA, ...(apoio ? { apoio: paraFala(apoio) } : {}), acoes: r.acoes, ouvido };
  }

  /**
   * Para o MCP e o DoctorAgent. `origem` é opcional (o contrato ainda não tem o campo): sem ela,
   * vale "mcp".
   */
  async perguntar(texto: string, origem: "mcp" | "doctor" = "mcp"): Promise<{ texto: string; acoes: AcaoTela[] }> {
    const t = typeof texto === "string" ? texto.trim() : "";
    if (!t) return { texto: "Não entendi. Pode repetir?", acoes: [] };
    return this.turno(t, { tela: origem === "doctor" ? "doctor" : "mcp", canal: "texto" });
  }

  async comando(c: Comando, origem: "tela" | "mcp" | "doctor" = "tela"): Promise<ResultadoComando> {
    const valido = validarComando(c);
    if (!valido) return { ok: false, texto: "Pedido inválido.", status: 400 };
    const o: OrigemTurno = ORIGENS_TURNO.includes(origem) ? origem : "tela";
    this.garantirTabelas();
    const r = await executarComando(this.env, valido);
    this.guardarTurno("medico", rotuloDoComando(valido, r.consulta?.pacienteNome), o);
    this.guardarTurno("agente", r.aviso ? `${r.texto} ${r.aviso}` : r.texto, o);
    if (r.ok) this.setState({ ...this.state, sugestoes: undefined });
    log("ambi_comando", { acao: valido.acao, origem: o, ok: r.ok, ...(r.status ? { status: r.status } : {}) });
    return r;
  }

  async a2aGuardar(tarefa: { id: string }): Promise<void> {
    if (!tarefa || typeof tarefa.id !== "string" || !tarefa.id || tarefa.id.length > 200) return;
    this.garantirTabelas();
    const agora = Date.now();
    const json = JSON.stringify(tarefa).slice(0, 200_000);
    this.sql`INSERT OR REPLACE INTO a2a_tarefas (id, json, em) VALUES (${tarefa.id}, ${json}, ${agora})`;
    this.sql`DELETE FROM a2a_tarefas WHERE em < ${agora - A2A_VALIDADE_MS}`;
  }

  async a2aLer(id: string): Promise<unknown | null> {
    if (typeof id !== "string" || !id || id.length > 200) return null;
    this.garantirTabelas();
    const l = this.sql<{ json: string }>`SELECT json FROM a2a_tarefas WHERE id = ${id}`;
    try {
      return l[0] ? JSON.parse(l[0].json) : null;
    } catch {
      return null;
    }
  }

  async sugestoes(): Promise<Sugestao[]> {
    const cache = this.state.sugestoes;
    const agora = Date.now();
    if (cache && agora - cache.em < SUGESTOES_VALIDADE_MS) return cache.lista;

    let consultas: ConsultaResumo[];
    try {
      consultas = (await hoje(this.env)).consultas;
    } catch (e) {
      log("ambi_sugestoes_sem_agenda", { erro: erroTexto(e) });
      // Sem agenda não guarda: tenta de novo no próximo pedido.
      return sugestoesDeterministicas([], agora);
    }

    let lista: Sugestao[] = [];
    try {
      lista = await this.sugestoesDoModelo(consultas);
    } catch (e) {
      log("ambi_sugestoes_modelo_erro", { erro: erroTexto(e) });
    }
    if (lista.length === 0) lista = sugestoesDeterministicas(consultas, agora);

    this.setState({ ...this.state, sugestoes: { em: agora, lista } });
    return lista;
  }

  async acompanhar(consultaId: string): Promise<void> {
    if (typeof consultaId !== "string" || !RE_CONSULTA_ID.test(consultaId)) return;
    const agora = Date.now();
    const lista = acompanhadasValidas(this.state.acompanhando ?? [], agora).filter((a) => a.consultaId !== consultaId);
    lista.push({ consultaId, desde: agora });
    this.setState({ ...this.state, acompanhando: lista, sugestoes: undefined });
    // Idempotente: um só intervalo para todas as consultas acompanhadas.
    await this.scheduleEvery(ACOMPANHAR_INTERVALO_S, "conferirAcompanhadas" as keyof this);
  }

  async falaAoVivo(meetingId: string, consultaId: string, fala: FalaAoVivo): Promise<void> {
    if (typeof consultaId !== "string" || !RE_CONSULTA_ID.test(consultaId)) return;
    const f = validarFala(fala);
    if (!f) return;
    this.garantirTabelas();
    const agora = Date.now();
    this.sql`INSERT INTO ambi_falas (consulta, meeting, em, papel, nome, texto, recebida)
      VALUES (${consultaId}, ${cortar(String(meetingId ?? ""), 120)}, ${f.em}, ${f.papel}, ${f.nome}, ${f.texto}, ${agora})`;
    this.sql`DELETE FROM ambi_falas WHERE recebida < ${agora - FALAS_VALIDADE_MS}`;
    this.sql`DELETE FROM ambi_falas WHERE consulta = ${consultaId} AND id NOT IN (
      SELECT id FROM ambi_falas WHERE consulta = ${consultaId} ORDER BY id DESC LIMIT ${FALAS_GUARDADAS}
    )`;
  }

  // ---------- agendado ----------

  /** Chamado pelo agendamento a cada 2 min (não é RPC de ninguém). */
  private async conferirAcompanhadas(): Promise<void> {
    const agora = Date.now();
    const antes = this.state.acompanhando ?? [];
    let lista = acompanhadasValidas(antes, agora);
    let mudouAlgo = lista.length !== antes.length;

    const resultados = await Promise.allSettled(lista.map((a) => preparo(this.env, a.consultaId)));
    const prontas = new Set<string>();
    resultados.forEach((r, i) => {
      const a = lista[i];
      if (!a) return;
      if (r.status === "rejected") {
        log("ambi_acompanhar_erro", { consultaId: a.consultaId, erro: erroTexto(r.reason) });
        return;
      }
      if (r.value.documentos === "prontos") prontas.add(a.consultaId);
      // Falhou: a página inicial precisa mostrar; continua conferindo (o núcleo ainda pode retomar).
      if (r.value.documentos === "falhou" || r.value.transcricao === "falhou") mudouAlgo = true;
    });
    if (prontas.size) {
      lista = lista.filter((a) => !prontas.has(a.consultaId));
      mudouAlgo = true;
    }

    if (mudouAlgo) this.setState({ ...this.state, acompanhando: lista, sugestoes: undefined });
    if (lista.length === 0) await this.pararAcompanhamento();
  }

  private async pararAcompanhamento(): Promise<void> {
    const agendas = await this.listSchedules({ type: "interval" });
    for (const s of agendas) if (s.callback === "conferirAcompanhadas") await this.cancelSchedule(s.id);
  }

  // ---------- turno ----------

  private async turno(
    texto: string,
    opcoes: { tela: Tela; canal: Canal; consultaId?: string },
  ): Promise<{ texto: string; acoes: AcaoTela[] }> {
    this.garantirTabelas();
    const pedido = cortar(texto, 4000);
    const origem = origemDaTela(opcoes.tela);
    const contexto = await this.contexto(opcoes);
    const acoes: AcaoTela[] = [];
    const ferramentas = criarFerramentas(this.env, {
      consultaAtualId: contexto.consultaAtual?.id,
      acoes,
      falasAoVivo: (id, limite) => this.lerFalas(id, limite),
    });

    let resposta = "";
    try {
      const r = await generateText({
        model: modeloConversa(this.env, { sessionAffinity: this.sessionAffinity }),
        instructions: sistemaAmbi(contexto),
        messages: [...ultimosTurnos(this.lerTurnos(origem)), { role: "user", content: pedido }],
        tools: ferramentas,
        stopWhen: stepCountIs(6),
        providerOptions: OPCOES_GEMINI,
        // A Vertex às vezes responde 429 (sem capacidade no momento): tenta de novo, como o DoctorAgent.
        maxRetries: 4,
        // Inclui o raciocínio do modelo; a resposta em si é curta (o prompt pede).
        maxOutputTokens: opcoes.canal === "voz" ? 2048 : 4096,
        timeout: 60_000,
      });
      resposta = paraFalaSeVoz(r.text, opcoes.canal);
    } catch (e) {
      log("ambi_turno_erro", { tela: opcoes.tela, canal: opcoes.canal, erro: erroTexto(e) });
      return { texto: SEM_RESPOSTA, acoes: [] };
    }

    if (!resposta) {
      // O modelo parou sem texto (ex.: só pediu ações). Diz o mínimo.
      resposta = acoes.length ? "Pronto. Confirme na tela." : SEM_RESPOSTA;
    }
    this.guardarTurno("medico", pedido, origem);
    this.guardarTurno("agente", resposta, origem);
    return { texto: resposta, acoes: juntarAcoes(acoes) };
  }

  private async contexto(opcoes: { tela: Tela; canal: Canal; consultaId?: string }): Promise<ContextoAmbi> {
    let consultas: ConsultaResumo[] = [];
    try {
      consultas = (await hoje(this.env)).consultas;
    } catch (e) {
      log("ambi_contexto_sem_agenda", { erro: erroTexto(e) });
    }
    const id = opcoes.consultaId && RE_CONSULTA_ID.test(opcoes.consultaId) ? opcoes.consultaId : undefined;
    let atual = escolherConsultaAtual(consultas, id);
    if (!atual && id) {
      // Consulta de outro dia (ou a agenda falhou): busca direto.
      try {
        atual = await resumoDe(this.env, id);
      } catch {
        atual = null;
      }
    }
    return montarContexto({
      agora: new Date(),
      fuso: this.env.TIMEZONE || "America/Sao_Paulo",
      profissional: this.env.PROFISSIONAL_NOME,
      tela: opcoes.tela,
      canal: opcoes.canal,
      consultasHoje: consultas,
      consultaAtual: atual,
      falas: atual ? this.lerFalas(atual.id, FALAS_CONTEXTO) : [],
    });
  }

  private async sugestoesDoModelo(consultas: ConsultaResumo[]): Promise<Sugestao[]> {
    const emPreparo = consultas.filter((c) => c.fase === "preparo").slice(0, 4);
    const preparos: Record<string, Awaited<ReturnType<typeof preparo>>> = {};
    const r = await Promise.allSettled(emPreparo.map((c) => preparo(this.env, c.id)));
    r.forEach((x, i) => {
      const c = emPreparo[i];
      if (c && x.status === "fulfilled") preparos[c.id] = x.value;
    });
    const p = pedidoSugestoes({
      agora: agoraPorExtenso(new Date(), this.env.TIMEZONE || "America/Sao_Paulo"),
      profissional: this.env.PROFISSIONAL_NOME,
      consultas,
      preparos,
    });
    const g = await generateText({
      model: modeloRapido(this.env, { sessionAffinity: this.sessionAffinity }),
      instructions: p.sistema,
      prompt: p.usuario,
      providerOptions: OPCOES_GEMINI,
      maxRetries: 3,
      maxOutputTokens: 2048,
      timeout: 20_000,
    });
    return validarSugestoes(extrairJson(g.text), consultas);
  }

  // ---------- SQLite ----------

  /** Últimos turnos só desta origem: o que foi dito no MCP não entra na conversa da tela, e vice-versa. */
  private lerTurnos(origem: OrigemTurno): Turno[] {
    const linhas = this.sql<{ papel: string; texto: string }>`
      SELECT papel, texto FROM (
        SELECT id, papel, texto FROM ambi_turnos WHERE origem = ${origem} ORDER BY id DESC LIMIT ${TURNOS_CONTEXTO}
      ) ORDER BY id ASC`;
    return linhas.filter((l) => l.papel === "medico" || l.papel === "agente") as Turno[];
  }

  private guardarTurno(papel: Turno["papel"], texto: string, origem: OrigemTurno): void {
    this.sql`INSERT INTO ambi_turnos (papel, texto, em, origem) VALUES (${papel}, ${texto}, ${Date.now()}, ${origem})`;
    this.sql`DELETE FROM ambi_turnos WHERE id <= (SELECT MAX(id) FROM ambi_turnos) - ${TURNOS_GUARDADOS}`;
  }

  private lerFalas(consultaId: string, limite: number): FalaAoVivo[] {
    this.garantirTabelas();
    const n = Math.max(1, Math.min(FALAS_GUARDADAS, Math.floor(limite)));
    const linhas = this.sql<{ em: number; papel: string; nome: string; texto: string }>`
      SELECT em, papel, nome, texto FROM (
        SELECT id, em, papel, nome, texto FROM ambi_falas
        WHERE consulta = ${consultaId} AND recebida >= ${Date.now() - FALAS_VALIDADE_MS}
        ORDER BY id DESC LIMIT ${n}
      ) ORDER BY id ASC`;
    return linhas.map((l) => ({
      em: Number(l.em),
      papel: l.papel === "profissional" || l.papel === "paciente" ? l.papel : "outro",
      nome: l.nome,
      texto: l.texto,
    }));
  }
}

function paraFalaSeVoz(texto: string, canal: Canal): string {
  const limpo = texto.replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  return canal === "voz" ? paraFala(limpo) : limpo;
}
