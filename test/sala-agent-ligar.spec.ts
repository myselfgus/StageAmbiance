import { beforeEach, describe, expect, it, vi } from "vitest";

// SQLite de verdade (node:sqlite) e um Agent mínimo no lugar do pacote agents.
interface Banco {
  prepare(q: string): { all(...v: unknown[]): unknown[]; run(...v: unknown[]): unknown };
}
const sqlite = (await import("node:" + "sqlite")) as unknown as { DatabaseSync: new (arquivo: string) => Banco };

const g = vi.hoisted(() => ({
  agendados: [] as Array<{ quando: unknown; callback: string; payload: unknown; opcoes: unknown }>,
  banco: null as unknown,
}));

vi.mock("agents", () => ({
  Agent: class {
    env: unknown;
    state: unknown;
    name = "meet-000001";
    constructor(_ctx: unknown, env: unknown) {
      this.env = env;
    }
    setState(s: unknown) {
      this.state = s;
    }
    sql(strings: TemplateStringsArray, ...valores: unknown[]) {
      const q = strings.reduce((acc, s, i) => acc + s + (i < valores.length ? "?" : ""), "");
      const d = (g.banco as Banco).prepare(q);
      return /^\s*SELECT/i.test(q) ? d.all(...valores) : (d.run(...valores), []);
    }
    async schedule(quando: unknown, callback: string, payload: unknown, opcoes: unknown) {
      g.agendados.push({ quando, callback, payload, opcoes });
      return { id: String(g.agendados.length) };
    }
    async scheduleEvery(quando: unknown, callback: string) {
      g.agendados.push({ quando, callback, payload: undefined, opcoes: { every: true } });
      return { id: "every" };
    }
    async listSchedules() {
      return [];
    }
    async cancelSchedule() {
      return true;
    }
  },
}));
const rtk = vi.hoisted(() => ({
  presetExiste: vi.fn(async () => true),
  adicionarParticipante: vi.fn(async (_e: unknown, _m: string, p: { customId: string }) => ({ id: "par-" + p.customId, token: "tok-" + p.customId })),
  apagarParticipante: vi.fn(async () => undefined),
  participanteDaSala: vi.fn(async () => null),
  participantesDaSessao: vi.fn(async () => []),
  sessaoAtiva: vi.fn(async () => null),
}));
vi.mock("../src/rtk", () => rtk);
vi.mock("../src/agentes/acesso", () => ({ ambi: vi.fn() }));

import { SalaAgent, type EstadoSala } from "../src/agentes/sala-agent";

type AgenteTeste = SalaAgent & { state: EstadoSala; onStart(): Promise<void> };
const env = {
  TRANSCRICAO_AGENTES: "ligada",
  PRESET_AGENTE: "Ambiance_agente",
  PRESET_MEDICO: "Monochro",
  PRESET_PACIENTE: "Monochro_patient",
  PRESET_VOZ: "Ambiance_voz",
  PRESET_VIDEO: "Ambiance_video",
  CLIENTES: { porSlug: vi.fn(async () => ({ userId: "user-pac-1" })), byMeeting: vi.fn(async () => null) },
  COPIA: { head: vi.fn(async () => null), put: vi.fn(async () => ({})) },
};
const ENTRADA = { meetingId: "meet-000001", consultaId: "cons-000001", slug: "maria-souza", pacienteNome: "Maria Souza" };

function novo(): AgenteTeste {
  const a = new (SalaAgent as unknown as new (c: unknown, e: unknown) => AgenteTeste)({}, env);
  a.state = { ...(a as unknown as { initialState: EstadoSala }).initialState };
  return a;
}

beforeEach(() => {
  g.agendados = [];
  g.banco = new sqlite.DatabaseSync(":memory:");
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("SalaAgent.ligar não segura quem chamou", () => {
  it("guarda o pedido, agenda para já e responde sem chamar a API da sala", async () => {
    const a = novo();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const r = await a.ligar(ENTRADA);
    expect(r).toEqual({ ligado: true, pendente: true });
    expect(g.agendados).toEqual([{ quando: 0, callback: "ligarAgendado", payload: undefined, opcoes: { idempotent: true } }]);
    expect(rtk.presetExiste).not.toHaveBeenCalled();
    expect(rtk.adicionarParticipante).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    // O nome do paciente não fica no estado.
    expect(a.state.pedido).toEqual({ meetingId: "meet-000001", consultaId: "cons-000001", slug: "maria-souza" });
    vi.unstubAllGlobals();
  });

  it("desligada: responde ligado false sem agendar", async () => {
    const a = new (SalaAgent as unknown as new (c: unknown, e: unknown) => AgenteTeste)({}, { ...env, TRANSCRICAO_AGENTES: "desligada" });
    a.state = { ...(a as unknown as { initialState: EstadoSala }).initialState };
    expect((await a.ligar(ENTRADA)).ligado).toBe(false);
    expect(g.agendados).toEqual([]);
  });

  it("ligarAgendado conecta com tempo limite no upgrade do WebSocket", async () => {
    const a = novo();
    await a.ligar(ENTRADA);
    const sinais: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init: RequestInit) => {
        sinais.push(init.signal);
        throw new Error("sem rede");
      }),
    );
    await a.ligarAgendado();
    expect(rtk.adicionarParticipante).toHaveBeenCalledTimes(2);
    expect(sinais).toHaveLength(2);
    for (const s of sinais) expect(s).toBeInstanceOf(AbortSignal);
    expect(a.state.ligado).toBe(true);
    expect(a.state.pedido).toBeNull();
    // Falha de rede agenda reconexão, não trava.
    expect(g.agendados.some((x) => x.callback === "reconectar")).toBe(true);
    vi.unstubAllGlobals();
  });

  it("desligar antes de rodar apaga o pedido: o agendamento não põe ninguém na sala", async () => {
    const a = novo();
    await a.ligar(ENTRADA);
    await a.desligar();
    expect(a.state.pedido).toBeNull();
    await a.ligarAgendado();
    expect(rtk.adicionarParticipante).not.toHaveBeenCalled();
  });
});
