import { beforeEach, describe, expect, it, vi } from "vitest";

// SQLite de verdade (node:sqlite) no lugar do armazenamento do Durable Object.
interface Declaracao {
  all(...v: unknown[]): unknown[];
  run(...v: unknown[]): unknown;
}
interface Banco {
  prepare(q: string): Declaracao;
  exec(q: string): void;
}
const sqlite = (await import("node:" + "sqlite")) as unknown as { DatabaseSync: new (arquivo: string) => Banco };

const estado = vi.hoisted(() => ({ banco: null as unknown, chamadas: [] as Array<{ messages: Array<{ role: string; content: string }> }> }));

vi.mock("agents", () => ({
  Agent: class {
    env: unknown;
    state: unknown;
    sessionAffinity = "x";
    constructor(_ctx: unknown, env: unknown) {
      this.env = env;
      this.state = (this as { initialState?: unknown }).initialState;
    }
    setState(s: unknown) {
      this.state = s;
    }
    sql(strings: TemplateStringsArray, ...valores: unknown[]) {
      const q = strings.reduce((acc, s, i) => acc + s + (i < valores.length ? "?" : ""), "");
      const d = (estado.banco as Banco).prepare(q);
      return /^\s*(SELECT|PRAGMA)/i.test(q) ? d.all(...valores) : (d.run(...valores), []);
    }
  },
}));
vi.mock("ai", () => ({
  generateText: vi.fn(async (o: { messages: Array<{ role: string; content: string }> }) => {
    estado.chamadas.push({ messages: o.messages });
    return { text: `resposta ${estado.chamadas.length}` };
  }),
  stepCountIs: () => () => false,
}));
vi.mock("../src/agentes/modelo", () => ({ modeloConversa: () => ({}), modeloRapido: () => ({}), OPCOES_GEMINI: {}, transcrever: vi.fn() }));
vi.mock("../src/agentes/ferramentas", () => ({ criarFerramentas: () => ({}) }));
vi.mock("../src/nucleo/consultas", () => ({ hoje: vi.fn(async () => ({ dia: "2026-12-07", consultas: [], avisos: [] })), preparo: vi.fn(), resumoDe: vi.fn() }));

import { AmbiAgent } from "../src/agentes/ambi-agent";

type AgenteTeste = AmbiAgent & { onStart(): void };
const env = { TIMEZONE: "America/Sao_Paulo", PROFISSIONAL_NOME: "Dr. Gustavo" };

function novoAgente(): AgenteTeste {
  const a = new (AmbiAgent as unknown as new (c: unknown, e: unknown) => AgenteTeste)({}, env);
  a.onStart();
  return a;
}

const banco = () => estado.banco as Banco;
const usuario = (i: number) => estado.chamadas[i]!.messages.filter((m) => m.role === "user").map((m) => m.content);

beforeEach(() => {
  estado.banco = new sqlite.DatabaseSync(":memory:");
  estado.chamadas = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("AmbiAgent: histórico por origem", () => {
  it("cada conversa usa só os turnos da mesma origem", async () => {
    const a = novoAgente();
    await a.conversar({ texto: "pergunta da tela" });
    await a.perguntar("pergunta do mcp", "mcp");
    await a.perguntar("pergunta do doctor", "doctor");
    await a.conversar({ texto: "segunda da tela", contexto: { tela: "consultas" } });
    await a.perguntar("segunda do mcp");

    expect(usuario(3)).toEqual(["pergunta da tela", "segunda da tela"]);
    expect(usuario(4)).toEqual(["pergunta do mcp", "segunda do mcp"]);
    expect(usuario(2)).toEqual(["pergunta do doctor"]);
    const origens = banco().prepare("SELECT origem, papel FROM ambi_turnos ORDER BY id").all() as Array<{ origem: string; papel: string }>;
    expect(origens.map((o) => o.origem)).toEqual(["tela", "tela", "mcp", "mcp", "doctor", "doctor", "tela", "tela", "mcp", "mcp"]);
  });

  it("migra a tabela antiga: coluna origem com padrão 'tela'", async () => {
    banco().exec(`CREATE TABLE ambi_turnos (id INTEGER PRIMARY KEY AUTOINCREMENT, papel TEXT NOT NULL, texto TEXT NOT NULL, em INTEGER NOT NULL)`);
    banco().prepare("INSERT INTO ambi_turnos (papel, texto, em) VALUES (?, ?, ?)").run("medico", "antiga", 1);
    banco().prepare("INSERT INTO ambi_turnos (papel, texto, em) VALUES (?, ?, ?)").run("agente", "resposta antiga", 2);
    const a = novoAgente();
    const colunas = (banco().prepare("PRAGMA table_info(ambi_turnos)").all() as Array<{ name: string }>).map((c) => c.name);
    expect(colunas).toContain("origem");
    expect((banco().prepare("SELECT origem FROM ambi_turnos").all() as Array<{ origem: string }>).map((o) => o.origem)).toEqual(["tela", "tela"]);
    // Os turnos antigos entram na conversa da tela, não na do MCP.
    await a.perguntar("do mcp", "mcp");
    expect(usuario(0)).toEqual(["do mcp"]);
    await a.conversar({ texto: "da tela" });
    expect(usuario(1)).toEqual(["antiga", "da tela"]);
    // Rodar de novo não tenta acrescentar a coluna outra vez.
    expect(() => novoAgente()).not.toThrow();
  });
});
