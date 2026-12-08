/**
 * SalaAgent: um por sala (nome = meetingId). Põe dois participantes agente ocultos (preset
 * PRESET_AGENTE) na sala do RealtimeKit e guarda as falas finais ao vivo, só para os agentes.
 * Não é a transcrição da consulta (essa vem do WTM) e não aparece na tela.
 *
 * Como foi feito, pela documentação do Agent Participant (agents/get-started.md, agents/events.md):
 *  - WebSocket de saída por fetch https://api.realtime.cloudflare.com/agent-ws/v1?subscriptions=...
 *    com Upgrade: websocket, Authorization: Bearer <token do participante> e
 *    Sec-WebSocket-Protocol: realtimekit.v1; depois `connection.get` para guardar o connection_id.
 *  - Queda que não seja 1000: o agente fica 5 s na sala; retomamos com ?connection_id= (alarme de 1 s).
 *  - Fechar com 1000 tira o agente da sala na hora. Agente conectado mantém a sessão viva e é cobrado:
 *    por isso `desligar`, a vigia (sala vazia, limite de horas) e `finalizar` depois de session.ended.
 *  - Ping (`connection.ping`) a cada 20 s; sem resposta em 10 s, reconecta.
 *  - Só falas finais (`is_final: true`); a mesma fala pode chegar duas vezes (chave única no SQLite).
 *
 * Nada de texto de fala em log.
 */
import { Agent } from "agents";
import type { Env } from "../env";
import {
  adicionarParticipante,
  apagarParticipante,
  participanteDaSala,
  participantesDaSessao,
  presetExiste,
  sessaoAtiva,
} from "../rtk";
import { clientes } from "../servicos";
import { ambi, type FalaAoVivo, type SalaAgentRpc } from "./acesso";
import {
  ID_RE,
  NOME_AGENTE,
  SLUG_RE,
  SUBPROTOCOLO,
  acaoAoFechar,
  acaoAoRecusarUpgrade,
  chaveArquivo,
  chaveFala,
  classificarPapel,
  esperaReconexao,
  lerQuadro,
  momentoDaFala,
  montarJsonl,
  novoCustomId,
  papelSoPeloCustomId,
  pedido,
  pessoasNaSessao,
  urlConexao,
  type FalaFinal,
  type FalaGuardada,
  type MetaSala,
  type Papel,
  type RegrasPapel,
  type TipoAgente,
} from "./sala-logica";

const TIPOS: TipoAgente[] = ["profissional", "paciente"];
const VIGIA_S = 20;
const PING_SEM_RESPOSTA_MS = 10_000;
/** A cada 6 vigias (~2 min) confere se ainda há gente na sala. */
const CONFERIR_A_CADA = 6;
/** Duas conferências seguidas sem ninguém (~4 min): desliga. */
const VAZIA_LIMITE = 2;
/** Segurança: nenhuma consulta passa disso com os agentes na sala. */
const LIMITE_MS = 4 * 60 * 60_000;
/** Depois de session.ended, espera uma última fala atrasada antes de finalizar. */
const FINALIZAR_S = 30;
const MAX_FALAS = 2000;
/** Tempo máximo para o upgrade do WebSocket responder. */
const TEMPO_UPGRADE_MS = 10_000;

/** O que `ligar` recebeu; a conexão de verdade roda depois, agendada no próprio agente. */
export interface PedidoLigar {
  meetingId: string;
  consultaId: string;
  slug: string | null;
  pacienteNome: string;
}

/** O pedido guardado no estado: sem o nome do paciente (não é usado aqui). */
export type PedidoGuardado = Omit<PedidoLigar, "pacienteNome">;

export interface AgenteSala {
  tipo: TipoAgente;
  participantId: string;
  customId: string;
  /** Para retomar depois de queda (não é o participante nem a sessão). */
  connectionId: string | null;
  tentativas: number;
  /** false: não reconectar (sessão terminou, conexão substituída ou recusada). */
  ativo: boolean;
}

export interface EstadoSala {
  ligado: boolean;
  meetingId: string | null;
  consultaId: string | null;
  slug: string | null;
  pacienteUserId: string | null;
  sessaoId: string | null;
  ligadoEm: number | null;
  agentes: AgenteSala[];
  vigias: number;
  vazia: number;
  /** Falas de uma consulta que não foram para o R2 na última tentativa. */
  aGravar: MetaSala | null;
  /** Pedido de ligar ainda não atendido (ligarAgendado). desligar apaga. */
  pedido: PedidoGuardado | null;
}

const INICIAL: EstadoSala = {
  ligado: false,
  meetingId: null,
  consultaId: null,
  slug: null,
  pacienteUserId: null,
  sessaoId: null,
  ligadoEm: null,
  agentes: [],
  vigias: 0,
  vazia: 0,
  aGravar: null,
  pedido: null,
};

type Resultado = "ok" | "tentar" | "parar";

function log(evento: string, dados: Record<string, unknown> = {}): void {
  console.error(JSON.stringify({ evento, ...dados }));
}

function erroCurto(e: unknown): string {
  return e instanceof Error ? e.message.slice(0, 200) : "erro";
}

export class SalaAgent extends Agent<Env, EstadoSala> implements SalaAgentRpc {
  override initialState: EstadoSala = INICIAL;

  // Só em memória: some quando o objeto é despejado. A vigia reconecta com o connection_id.
  private conexoes = new Map<TipoAgente, WebSocket>();
  private conectando = new Set<TipoAgente>();
  private pings = new Map<TipoAgente, number>();
  private filas = new Map<TipoAgente, Promise<void>>();
  private filaEnvio: Promise<void> = Promise.resolve();
  private desligando = false;
  private tabelasProntas = false;

  override async onStart(): Promise<void> {
    this.tabelas();
    // Acordou (despejo, deploy): se estava ligado, a vigia retoma as conexões.
    if (this.state.ligado) await this.scheduleEvery(VIGIA_S, "vigiar");
  }

  // ---------- RPC ----------

  /**
   * Grava o pedido e responde logo: pôr os agentes na sala (API da sala, WebSocket) leva segundos e
   * não pode segurar quem chamou (POST api/consultas/:id/sessao). A conexão roda em ligarAgendado,
   * agendado para já no próprio agente. `pendente: true` = pedido aceito, ainda conectando.
   */
  async ligar(entrada: PedidoLigar): Promise<{ ligado: boolean; pendente?: boolean; motivo?: string }> {
    const meetingId = entrada?.meetingId;
    const consultaId = entrada?.consultaId;
    const slug = entrada?.slug ?? null;
    if (typeof meetingId !== "string" || !ID_RE.test(meetingId)) throw new Error("ligar: meetingId inválido");
    if (typeof consultaId !== "string" || !ID_RE.test(consultaId)) throw new Error("ligar: consultaId inválido");
    if (slug !== null && (typeof slug !== "string" || !SLUG_RE.test(slug))) throw new Error("ligar: slug inválido");
    const nomeDaInstancia = this.nomeDaInstancia();
    if (nomeDaInstancia && nomeDaInstancia !== meetingId) throw new Error("ligar: esta sala é outra");

    this.tabelas();
    if (this.env.TRANSCRICAO_AGENTES !== "ligada") {
      return { ligado: false, motivo: "A transcrição ao vivo para os agentes está desligada." };
    }
    this.mudar({ pedido: { meetingId, consultaId, slug } });
    // Idempotente: vários pedidos antes de rodar viram uma execução, com o pedido mais novo.
    await this.schedule(0, "ligarAgendado", undefined, { idempotent: true });
    return { ligado: true, pendente: true };
  }

  /** Chamado pelo agendamento (não é RPC de ninguém): atende o pedido guardado por `ligar`. */
  async ligarAgendado(): Promise<void> {
    const p = this.state.pedido;
    if (!p) return;
    this.mudar({ pedido: null });
    try {
      const r = await this.ligarAgora(p);
      if (!r.ligado) log("sala_nao_ligou", { meetingId: p.meetingId, consultaId: p.consultaId, motivo: r.motivo ?? null });
    } catch (e) {
      log("sala_ligar_falhou", { meetingId: p.meetingId, consultaId: p.consultaId, erro: erroCurto(e) });
    }
  }

  private async ligarAgora(entrada: PedidoGuardado): Promise<{ ligado: boolean; motivo?: string }> {
    const { meetingId, consultaId } = entrada;
    const slug = entrada.slug ?? null;
    this.tabelas();
    await this.gravarPendente();

    const st = this.state;
    if (st.ligado && st.meetingId === meetingId && st.consultaId === consultaId) {
      await this.garantirConexoes();
      return { ligado: true };
    }
    if (st.ligado) await this.desligar();

    try {
      if (!(await presetExiste(this.env, this.env.PRESET_AGENTE))) {
        return { ligado: false, motivo: "Os agentes ainda não foram preparados para a sala." };
      }
    } catch (e) {
      log("sala_preset_falhou", { meetingId, erro: erroCurto(e) });
      return { ligado: false, motivo: "Não deu para preparar os agentes agora." };
    }

    const pacienteUserId = await this.userIdDoPaciente(slug, meetingId);

    const agentes: AgenteSala[] = [];
    try {
      for (const tipo of TIPOS) {
        const customId = novoCustomId(tipo);
        const p = await adicionarParticipante(this.env, meetingId, { nome: NOME_AGENTE[tipo], preset: this.env.PRESET_AGENTE, customId });
        agentes.push({ tipo, participantId: p.id, customId, connectionId: null, tentativas: 0, ativo: true });
        this.sql`INSERT OR REPLACE INTO sala_tokens (tipo, token) VALUES (${tipo}, ${p.token})`;
      }
    } catch (e) {
      log("sala_participante_falhou", { meetingId, erro: erroCurto(e) });
      await this.apagarParticipantes(meetingId, agentes);
      this.sql`DELETE FROM sala_tokens`;
      return { ligado: false, motivo: "Não deu para pôr os agentes na sala agora." };
    }

    this.sql`DELETE FROM sala_pessoas`;
    this.sql`DELETE FROM sala_falas WHERE consulta = ${consultaId}`;
    this.setState({
      ...INICIAL,
      ligado: true,
      meetingId,
      consultaId,
      slug,
      pacienteUserId,
      ligadoEm: Date.now(),
      agentes,
      aGravar: this.state.aGravar,
      // Um pedido novo que chegou enquanto este conectava fica para a próxima execução.
      pedido: this.state.pedido,
    });
    await this.scheduleEvery(VIGIA_S, "vigiar");

    const r = await Promise.all(TIPOS.map((t) => this.conectar(t)));
    if (r.includes("parar")) {
      log("sala_agente_recusado", { meetingId, consultaId });
      await this.desligar();
      return { ligado: false, motivo: "Os agentes não conseguiram entrar na sala." };
    }
    log("sala_ligada", { meetingId, consultaId, slug });
    return { ligado: true };
  }

  async desligar(): Promise<void> {
    this.tabelas();
    const st = this.state;
    this.desligando = true;
    try {
      await this.pararAgendamentos();

      // 1000: o agente sai da sala na hora (com outro código ficaria 5 s, e a sessão viva).
      const abertas = [...this.conexoes.values()];
      this.conexoes.clear();
      this.pings.clear();
      for (const ws of abertas) {
        try {
          ws.close(1000, "agent_stopped");
        } catch {
          // já fechada
        }
      }
      await Promise.allSettled([...this.filas.values(), this.filaEnvio]);
      this.filas.clear();

      let aGravar = st.aGravar;
      if (st.meetingId && st.consultaId) {
        const meta: MetaSala = {
          meetingId: st.meetingId,
          consultaId: st.consultaId,
          slug: st.slug,
          sessao: st.sessaoId,
          inicio: st.ligadoEm,
          fim: Date.now(),
        };
        if (!(await this.gravarFalas(meta))) aGravar = meta;
        await this.apagarParticipantes(st.meetingId, st.agentes);
      }

      this.sql`DELETE FROM sala_tokens`;
      this.sql`DELETE FROM sala_pessoas`;
      this.setState({ ...INICIAL, aGravar });
      if (st.ligado) log("sala_desligada", { meetingId: st.meetingId, consultaId: st.consultaId });
    } finally {
      this.desligando = false;
    }
  }

  async falas(desde?: number): Promise<FalaAoVivo[]> {
    this.tabelas();
    const consulta = this.state.consultaId;
    if (!consulta) return [];
    const corte = typeof desde === "number" && Number.isFinite(desde) ? desde : 0;
    return this.sql<FalaAoVivo>`
      SELECT em, papel, nome, texto FROM sala_falas
      WHERE consulta = ${consulta} AND em > ${corte}
      ORDER BY em, id LIMIT ${MAX_FALAS}`.map((f) => ({ em: Number(f.em), papel: f.papel, nome: String(f.nome), texto: String(f.texto) }));
  }

  // ---------- agendamentos (chamados pelo alarme do SDK) ----------

  async vigiar(): Promise<void> {
    const st = this.state;
    if (!st.ligado) {
      await this.pararAgendamentos();
      return;
    }
    if (st.ligadoEm && Date.now() - st.ligadoEm > LIMITE_MS) {
      log("sala_limite_de_tempo", { meetingId: st.meetingId, consultaId: st.consultaId });
      await this.desligar();
      return;
    }

    for (const ag of st.agentes) {
      if (!ag.ativo) continue;
      const ws = this.conexoes.get(ag.tipo);
      if (!ws) {
        await this.conectar(ag.tipo);
        continue;
      }
      const enviado = this.pings.get(ag.tipo);
      if (enviado !== undefined && Date.now() - enviado > PING_SEM_RESPOSTA_MS) {
        // Sem resposta: fecha sem 1000 (o agente fica na graça de 5 s) e retoma.
        log("sala_ping_sem_resposta", { meetingId: st.meetingId, tipo: ag.tipo });
        this.conexoes.delete(ag.tipo);
        this.pings.delete(ag.tipo);
        try {
          ws.close(4000, "sem_resposta");
        } catch {
          // já fechada
        }
        await this.conectar(ag.tipo);
        continue;
      }
      if (enviado === undefined) {
        this.pings.set(ag.tipo, Date.now());
        try {
          ws.send(pedido("connection.ping", `ping-${Date.now()}`));
        } catch {
          // o close vai chegar
        }
      }
    }

    const vigias = st.vigias + 1;
    this.mudar({ vigias });
    if (vigias % CONFERIR_A_CADA === 0) await this.conferirSala();
  }

  async reconectar(payload: { tipo: TipoAgente }): Promise<void> {
    const tipo = payload?.tipo;
    if (tipo !== "profissional" && tipo !== "paciente") return;
    await this.conectar(tipo);
  }

  async finalizar(): Promise<void> {
    if (this.state.ligado) await this.desligar();
  }

  // ---------- conexão ----------

  private async conectar(tipo: TipoAgente): Promise<Resultado> {
    const st = this.state;
    const ag = st.agentes.find((a) => a.tipo === tipo);
    if (!st.ligado || !ag || !ag.ativo || this.desligando) return "parar";
    if (this.conexoes.has(tipo) || this.conectando.has(tipo)) return "ok";
    const token = this.sql<{ token: string }>`SELECT token FROM sala_tokens WHERE tipo = ${tipo}`[0]?.token;
    if (!token) return "parar";

    this.conectando.add(tipo);
    try {
      let r: Response;
      try {
        r = await fetch(urlConexao(tipo, ag.connectionId), {
          headers: { Upgrade: "websocket", Authorization: `Bearer ${token}`, "Sec-WebSocket-Protocol": SUBPROTOCOLO },
          signal: AbortSignal.timeout(TEMPO_UPGRADE_MS),
        });
      } catch (e) {
        log("sala_conexao_falhou", { meetingId: st.meetingId, tipo, erro: erroCurto(e) });
        await this.agendarReconexao(tipo);
        return "tentar";
      }

      const ws = r.webSocket;
      if (!ws) {
        let codigo: string | null = null;
        try {
          const corpo = (await r.json()) as { error?: { code?: unknown } };
          codigo = typeof corpo?.error?.code === "string" ? corpo.error.code : null;
        } catch {
          codigo = null;
        }
        const acao = acaoAoRecusarUpgrade(r.status);
        log("sala_upgrade_recusado", { meetingId: st.meetingId, tipo, status: r.status, codigo, acao });
        if (acao === "parar") {
          this.mudarAgente(tipo, { ativo: false });
          return "parar";
        }
        if (acao === "nova") this.mudarAgente(tipo, { connectionId: null });
        await this.agendarReconexao(tipo);
        return "tentar";
      }

      ws.accept();
      this.conexoes.set(tipo, ws);
      this.pings.delete(tipo);
      ws.addEventListener("message", (e) => this.enfileirar(tipo, e.data));
      ws.addEventListener("close", (e) => {
        void this.aoFechar(tipo, ws, e.code, e.reason);
      });
      ws.addEventListener("error", () => log("sala_conexao_erro", { meetingId: this.state.meetingId, tipo }));
      this.mudarAgente(tipo, { tentativas: 0 });
      ws.send(pedido("connection.get", "conexao"));
      return "ok";
    } finally {
      this.conectando.delete(tipo);
    }
  }

  private async garantirConexoes(): Promise<void> {
    for (const ag of this.state.agentes) if (ag.ativo) await this.conectar(ag.tipo);
  }

  private async aoFechar(tipo: TipoAgente, ws: WebSocket, codigo: number, motivo: string): Promise<void> {
    if (this.conexoes.get(tipo) !== ws) return; // conexão antiga, já trocada ou fechada por nós
    this.conexoes.delete(tipo);
    this.pings.delete(tipo);
    if (!this.state.ligado || this.desligando) return;

    const acao = acaoAoFechar(codigo, motivo);
    log("sala_conexao_fechou", { meetingId: this.state.meetingId, tipo, codigo, motivo: motivo.slice(0, 60), acao });
    switch (acao) {
      case "fim":
        // A sessão acabou. Não abre outra conexão: o agente sozinho manteria a sala viva.
        this.mudarAgente(tipo, { connectionId: null, ativo: false });
        if (!this.state.agentes.some((a) => a.ativo)) await this.agendarFinalizacao();
        return;
      case "parar":
        this.mudarAgente(tipo, { ativo: false });
        if (!this.state.agentes.some((a) => a.ativo)) await this.agendarFinalizacao();
        return;
      case "nova":
        this.mudarAgente(tipo, { connectionId: null });
        await this.agendarReconexao(tipo);
        return;
      case "retomar":
      case "retomar_com_espera":
        await this.agendarReconexao(tipo);
        return;
    }
  }

  private async agendarReconexao(tipo: TipoAgente): Promise<void> {
    const ag = this.state.agentes.find((a) => a.tipo === tipo);
    if (!ag || !this.state.ligado) return;
    const espera = esperaReconexao(ag.tentativas);
    this.mudarAgente(tipo, { tentativas: ag.tentativas + 1 });
    await this.schedule(espera, "reconectar", { tipo }, { idempotent: true });
  }

  private async agendarFinalizacao(): Promise<void> {
    await this.schedule(FINALIZAR_S, "finalizar", undefined, { idempotent: true });
  }

  private async pararAgendamentos(): Promise<void> {
    const nossos = new Set(["vigiar", "reconectar", "finalizar"]);
    for (const s of await this.listSchedules()) {
      if (nossos.has(s.callback)) await this.cancelSchedule(s.id);
    }
  }

  // ---------- eventos ----------

  /** Um quadro de cada vez, em ordem, por conexão (as falas chegam em ordem, events.md). */
  private enfileirar(tipo: TipoAgente, bruto: unknown): void {
    const anterior = this.filas.get(tipo) ?? Promise.resolve();
    const proxima = anterior
      .then(() => this.tratar(tipo, bruto))
      .catch((e) => log("sala_evento_falhou", { meetingId: this.state.meetingId, tipo, erro: e instanceof Error ? e.name : "erro" }));
    this.filas.set(tipo, proxima);
  }

  private async tratar(tipo: TipoAgente, bruto: unknown): Promise<void> {
    const q = lerQuadro(bruto);
    const st = this.state;
    switch (q.tipo) {
      case "conexao":
        if (q.requestId === "conexao") this.mudarAgente(tipo, { connectionId: q.connectionId });
        else this.pings.delete(tipo);
        return;
      case "resultado":
        if (q.requestId.startsWith("ping-")) this.pings.delete(tipo);
        if (q.erro) log("sala_pedido_recusado", { meetingId: st.meetingId, tipo, pedido: q.requestId.slice(0, 40), codigo: q.erro });
        return;
      case "sessao_iniciada":
        // Um segundo session.started marca lacuna: o que foi dito no intervalo não volta.
        if (st.sessaoId) log("sala_sessao_retomada", { meetingId: st.meetingId, tipo, sessao: q.sessaoId, anterior: st.sessaoId });
        if (q.sessaoId && q.sessaoId !== st.sessaoId) this.mudar({ sessaoId: q.sessaoId });
        return;
      case "sessao_encerrada":
        log("sala_sessao_encerrada", { meetingId: st.meetingId, tipo, sessao: q.sessaoId, motivo: q.motivo });
        await this.agendarFinalizacao();
        return;
      case "todos_removidos":
        await this.agendarFinalizacao();
        return;
      case "entrou":
        if (q.pessoa.participantId) {
          this.sql`INSERT OR REPLACE INTO sala_pessoas (participant_id, custom_id, preset)
                   VALUES (${q.pessoa.participantId}, ${q.pessoa.customId ?? null}, ${q.pessoa.preset ?? null})`;
        }
        return;
      case "fala":
        if (tipo === "profissional") await this.guardarFala(q.fala);
        return;
      default:
        return;
    }
  }

  private async guardarFala(f: FalaFinal): Promise<void> {
    const st = this.state;
    if (!st.ligado || !st.meetingId || !st.consultaId) return;
    const papel = await this.papelDe(f);
    if (papel === "agente") return;
    const em = momentoDaFala(f, Date.now());
    const nome = f.falante.nome.slice(0, 120);
    const texto = f.texto.slice(0, 8000);
    const novas = this.sql<{ id: number }>`
      INSERT OR IGNORE INTO sala_falas (chave, consulta, em, papel, nome, texto, confianca, sessao)
      VALUES (${chaveFala(f)}, ${st.consultaId}, ${em}, ${papel}, ${nome}, ${texto}, ${f.confianca}, ${st.sessaoId})
      RETURNING id`;
    if (novas.length === 0) return; // repetida
    this.entregar(st.meetingId, st.consultaId, { em, papel, nome, texto });
  }

  /** Para o AmbiAgent, em ordem; falha não para a sala. */
  private entregar(meetingId: string, consultaId: string, fala: FalaAoVivo): void {
    this.filaEnvio = this.filaEnvio.then(async () => {
      try {
        await (await ambi(this.env)).falaAoVivo(meetingId, consultaId, fala);
      } catch (e) {
        log("sala_fala_nao_entregue", { meetingId, consultaId, erro: e instanceof Error ? e.name : "erro" });
      }
    });
  }

  private regras(): RegrasPapel {
    return {
      presetsMedico: [this.env.PRESET_MEDICO, this.env.PRESET_VOZ, this.env.PRESET_VIDEO].filter((p): p is string => !!p),
      presetPaciente: this.env.PRESET_PACIENTE,
      pacienteUserId: this.state.pacienteUserId,
    };
  }

  /** A fala traz o custom id, não o preset: o preset vem do participant.join ou da API (uma vez). */
  private async papelDe(f: FalaFinal): Promise<Papel | "agente"> {
    const r = this.regras();
    const direto = papelSoPeloCustomId(f.falante.customId, r.pacienteUserId);
    if (direto) return direto;
    const pid = f.falante.participantId;
    if (!pid) return classificarPapel({ customId: f.falante.customId }, r);

    const linha = this.sql<{ custom_id: string | null; preset: string | null }>`
      SELECT custom_id, preset FROM sala_pessoas WHERE participant_id = ${pid}`[0];
    if (linha) return classificarPapel({ customId: linha.custom_id ?? f.falante.customId, preset: linha.preset }, r);

    const meetingId = this.state.meetingId;
    if (!meetingId) return classificarPapel({ customId: f.falante.customId }, r);
    try {
      const p = await participanteDaSala(this.env, meetingId, pid);
      const customId = p?.customId ?? f.falante.customId;
      const preset = p?.preset ?? null;
      this.sql`INSERT OR REPLACE INTO sala_pessoas (participant_id, custom_id, preset) VALUES (${pid}, ${customId}, ${preset})`;
      return classificarPapel({ customId, preset }, r);
    } catch (e) {
      log("sala_papel_sem_preset", { meetingId, erro: erroCurto(e) });
      return classificarPapel({ customId: f.falante.customId }, r);
    }
  }

  // ---------- vigia da sala ----------

  /** Agente conectado mantém a sessão viva (e cobrada): sem gente na sala, desliga. */
  private async conferirSala(): Promise<void> {
    const st = this.state;
    if (!st.meetingId) return;
    let pessoas: number;
    try {
      const s = await sessaoAtiva(this.env, st.meetingId);
      pessoas = s ? pessoasNaSessao(await participantesDaSessao(this.env, s.id), this.regras()) : 0;
    } catch (e) {
      log("sala_conferencia_falhou", { meetingId: st.meetingId, erro: erroCurto(e) });
      return;
    }
    const vazia = pessoas === 0 ? this.state.vazia + 1 : 0;
    this.mudar({ vazia });
    if (vazia >= VAZIA_LIMITE) {
      log("sala_vazia", { meetingId: st.meetingId, consultaId: st.consultaId });
      await this.desligar();
    }
  }

  // ---------- R2 e participantes ----------

  private async gravarPendente(): Promise<void> {
    const meta = this.state.aGravar;
    if (!meta) return;
    if (await this.gravarFalas(meta)) this.mudar({ aGravar: null });
  }

  /** Grava as falas da consulta em COPIA (audiocalls) e limpa. true = nada a gravar ou gravado. */
  private async gravarFalas(meta: MetaSala): Promise<boolean> {
    const linhas = this.sql<{ em: number; papel: string; nome: string; texto: string; confianca: number | null; sessao: string | null }>`
      SELECT em, papel, nome, texto, confianca, sessao FROM sala_falas
      WHERE consulta = ${meta.consultaId} ORDER BY em, id`;
    if (linhas.length === 0) return true;
    const falas: FalaGuardada[] = linhas.map((l) => ({
      em: Number(l.em),
      papel: l.papel as Papel,
      nome: String(l.nome),
      texto: String(l.texto),
      confianca: l.confianca === null ? null : Number(l.confianca),
      sessao: l.sessao,
    }));
    try {
      let chave = chaveArquivo(meta.consultaId, meta.sessao, meta.fim, this.env.TIMEZONE);
      // Nunca sobrescreve: a mesma sessão ligada duas vezes ganha -2, -3...
      for (let i = 1; i < 20 && (await this.env.COPIA.head(chave)); i++) {
        chave = chaveArquivo(meta.consultaId, meta.sessao, meta.fim, this.env.TIMEZONE, i);
      }
      await this.env.COPIA.put(chave, montarJsonl(meta, falas), {
        httpMetadata: { contentType: "application/x-ndjson; charset=utf-8" },
        customMetadata: { consulta: meta.consultaId, meeting: meta.meetingId, origem: "sala-agent" },
      });
      this.sql`DELETE FROM sala_falas WHERE consulta = ${meta.consultaId}`;
      log("sala_falas_gravadas", { meetingId: meta.meetingId, consultaId: meta.consultaId, chave, falas: falas.length });
      return true;
    } catch (e) {
      log("sala_falas_nao_gravadas", { meetingId: meta.meetingId, consultaId: meta.consultaId, erro: erroCurto(e) });
      return false;
    }
  }

  private async apagarParticipantes(meetingId: string, agentes: AgenteSala[]): Promise<void> {
    for (const ag of agentes) {
      try {
        await apagarParticipante(this.env, meetingId, ag.participantId);
      } catch (e) {
        log("sala_participante_nao_apagado", { meetingId, tipo: ag.tipo, erro: erroCurto(e) });
      }
    }
  }

  private async userIdDoPaciente(slug: string | null, meetingId: string): Promise<string | null> {
    try {
      if (slug) {
        const p = await clientes(this.env).porSlug(slug);
        if (p?.userId) return p.userId;
      }
      return (await clientes(this.env).byMeeting(meetingId))?.userId ?? null;
    } catch (e) {
      log("sala_paciente_sem_cadastro", { meetingId, slug, erro: erroCurto(e) });
      return null;
    }
  }

  // ---------- estado e tabelas ----------

  private mudar(p: Partial<EstadoSala>): void {
    this.setState({ ...this.state, ...p });
  }

  private mudarAgente(tipo: TipoAgente, p: Partial<AgenteSala>): void {
    this.mudar({ agentes: this.state.agentes.map((a) => (a.tipo === tipo ? { ...a, ...p } : a)) });
  }

  private nomeDaInstancia(): string | null {
    try {
      return this.name || null;
    } catch {
      return null;
    }
  }

  private tabelas(): void {
    if (this.tabelasProntas) return;
    // Token fora do estado: o estado do Agent pode ser enviado a clientes conectados.
    this.sql`CREATE TABLE IF NOT EXISTS sala_tokens (tipo TEXT PRIMARY KEY, token TEXT NOT NULL)`;
    this.sql`CREATE TABLE IF NOT EXISTS sala_pessoas (participant_id TEXT PRIMARY KEY, custom_id TEXT, preset TEXT)`;
    this.sql`CREATE TABLE IF NOT EXISTS sala_falas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chave TEXT NOT NULL UNIQUE,
      consulta TEXT NOT NULL,
      em INTEGER NOT NULL,
      papel TEXT NOT NULL,
      nome TEXT NOT NULL,
      texto TEXT NOT NULL,
      confianca REAL,
      sessao TEXT)`;
    this.sql`CREATE INDEX IF NOT EXISTS sala_falas_consulta ON sala_falas (consulta, em)`;
    this.tabelasProntas = true;
  }
}
