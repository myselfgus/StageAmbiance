import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentesFalsos, consulta, criarEnv, md5NoNode } from "./nucleo-falsos";

const ag = vi.hoisted(() => ({ ambi: null as unknown }));
vi.mock("../src/agentes/acesso", () => ({
  ambi: vi.fn(async () => ag.ambi),
  sala: vi.fn(async () => ({ ligar: vi.fn(), desligar: vi.fn(), falas: vi.fn() })),
}));
vi.mock("../src/rtk", () => ({ presetExiste: vi.fn(async () => false), adicionarParticipante: vi.fn() }));

import { cartao, metodoCanonico, tratarA2A } from "../src/a2a";
import { executarComando, validarComando } from "../src/agentes/comandos";

let agentes: ReturnType<typeof agentesFalsos>;

beforeEach(() => {
  md5NoNode();
  agentes = agentesFalsos();
  ag.ambi = agentes.ambiAgente;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("comandos de liberar e encerrar", () => {
  it("valida o que vem de fora", () => {
    expect(validarComando({ acao: "liberar", consultaId: "cons-000001" })).toEqual({ acao: "liberar", consultaId: "cons-000001" });
    expect(validarComando({ acao: "liberar", pacienteId: "maria-souza" })).toEqual({ acao: "liberar", pacienteId: "maria-souza" });
    expect(validarComando({ acao: "liberar" })).toBeNull();
    expect(validarComando({ acao: "liberar", pacienteId: "Maria Souza" })).toBeNull();
    expect(validarComando({ acao: "encerrar" })).toBeNull();
    expect(validarComando({ acao: "encerrar", consultaId: "cons-000001" })).toEqual({ acao: "encerrar", consultaId: "cons-000001" });
    expect(validarComando({ acao: "apagar", consultaId: "cons-000001" })).toBeNull();
    expect(validarComando("liberar")).toBeNull();
  });

  it("liberar e encerrar dizem o que foi feito; falha volta como ok false, sem lançar", async () => {
    const f = criarEnv();
    const l = await executarComando(f.env, { acao: "liberar", consultaId: "cons-000001" });
    expect(l).toMatchObject({ ok: true });
    expect(l.texto).toMatch(/Liberei a consulta de Maria Aparecida Souza/);
    const e = await executarComando(f.env, { acao: "encerrar", consultaId: "cons-000001" });
    expect(e).toMatchObject({ ok: true });
    expect(e.texto).toMatch(/Encerrei a consulta/);
    expect(f.CLIENTES.sessaoEncerrada).toHaveBeenCalledWith({ appointmentId: "cons-000001" });
    f.AGENDA.encerrarConsulta.mockRejectedValueOnce(new Error("d1"));
    const falha = await executarComando(f.env, { acao: "encerrar", consultaId: "cons-000001" });
    expect(falha).toMatchObject({ ok: false, status: 502 });
    f.AGENDA.getAppointment.mockResolvedValueOnce(null);
    expect(await executarComando(f.env, { acao: "liberar", consultaId: "cons-000001" })).toMatchObject({ ok: false, status: 404 });
  });
});

describe("A2A", () => {
  const base = "https://s-ambiance.internal";
  const rpc = (corpo: unknown) =>
    new Request(`${base}/a2a`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(corpo) });
  const enviar = (parts: unknown[], method = "message/send") =>
    rpc({ jsonrpc: "2.0", id: 7, method, params: { message: { role: "user", messageId: "m-1", parts } } });

  it("cartão com as habilidades e os nomes da versão 1.0", async () => {
    const r = await tratarA2A(new Request(`${base}/a2a/.well-known/agent-card.json`), criarEnv().env, "/a2a/.well-known/agent-card.json");
    const c = (await r.json()) as ReturnType<typeof cartao>;
    expect(c).toMatchObject({ protocolVersion: "0.3.0", preferredTransport: "JSONRPC", capabilities: { streaming: true, pushNotifications: false } });
    expect((c.skills as Array<{ id: string }>).map((s) => s.id)).toEqual(["liberar_consulta", "encerrar_consulta", "conversar"]);
    expect(metodoCanonico("SendMessage")).toBe("message/send");
    expect(metodoCanonico("tasks/pushNotificationConfig/set")).toBe("push");
  });

  it("parte data com acao roda o comando do agente com origem doctor e guarda a tarefa", async () => {
    const { env } = criarEnv();
    agentes.ambiAgente.comando.mockResolvedValueOnce({ ok: true, texto: "Liberei a consulta de Maria.", consulta: undefined } as never);
    const r = await tratarA2A(enviar([{ kind: "data", data: { acao: "liberar", consultaId: "cons-000001" } }]), env, "/a2a");
    const j = (await r.json()) as { id: number; result: { kind: string; id: string; status: { state: string; message: { parts: Array<{ text: string }> } } } };
    expect(j.id).toBe(7);
    expect(j.result.kind).toBe("task");
    expect(j.result.status.state).toBe("completed");
    expect(j.result.status.message.parts[0]!.text).toBe("Liberei a consulta de Maria.");
    expect(agentes.ambiAgente.comando).toHaveBeenCalledWith({ acao: "liberar", consultaId: "cons-000001" }, "doctor");
    expect(agentes.ambiAgente.a2aGuardar).toHaveBeenCalledWith(expect.objectContaining({ id: j.result.id }));
  });

  it("comando que falha vira tarefa failed; texto vira conversa; stream manda a tarefa e o fim", async () => {
    const { env } = criarEnv();
    agentes.ambiAgente.comando.mockResolvedValueOnce({ ok: false, texto: "A agenda não encerrou a consulta.", status: 502 } as never);
    const f = (await (await tratarA2A(enviar([{ kind: "data", data: { acao: "encerrar", consultaId: "cons-000001" } }]), env, "/a2a")).json()) as {
      result: { status: { state: string } };
    };
    expect(f.result.status.state).toBe("failed");

    agentes.ambiAgente.perguntar.mockResolvedValueOnce({ texto: "A Marina está esperando.", acoes: [] } as never);
    const t = (await (await tratarA2A(enviar([{ kind: "text", text: "Quem está esperando?" }]), env, "/a2a")).json()) as {
      result: { status: { state: string } };
    };
    expect(t.result.status.state).toBe("completed");
    expect(agentes.ambiAgente.perguntar).toHaveBeenCalledWith("Quem está esperando?", "doctor");

    agentes.ambiAgente.perguntar.mockResolvedValueOnce({ texto: "Oi.", acoes: [] } as never);
    const s = await tratarA2A(enviar([{ kind: "text", text: "oi" }], "message/stream"), env, "/a2a");
    expect(s.headers.get("content-type")).toBe("text/event-stream");
    const eventos = (await s.text()).trim().split("\n\n");
    expect(eventos).toHaveLength(2);
    expect(eventos[1]).toMatch(/"final":true/);
  });

  it("erros do protocolo", async () => {
    const { env } = criarEnv();
    const code = async (req: Request) => ((await (await tratarA2A(req, env, "/a2a")).json()) as { error: { code: number } }).error.code;
    expect(await code(new Request(`${base}/a2a`, { method: "POST", body: "{x" }))).toBe(-32700);
    expect(await code(rpc({ jsonrpc: "1.0", id: 1, method: "message/send" }))).toBe(-32600);
    expect(await code(rpc({ jsonrpc: "2.0", id: 1, method: "nada" }))).toBe(-32601);
    expect(await code(enviar([{ kind: "data", data: { acao: "encerrar" } }]))).toBe(-32602);
    expect(await code(rpc({ jsonrpc: "2.0", id: 1, method: "tasks/get", params: { id: "t-1" } }))).toBe(-32001);
    agentes.ambiAgente.a2aLer.mockResolvedValueOnce({ id: "t-1" });
    expect(await code(rpc({ jsonrpc: "2.0", id: 1, method: "tasks/cancel", params: { id: "t-1" } }))).toBe(-32002);
    expect(await code(rpc({ jsonrpc: "2.0", id: 1, method: "tasks/pushNotificationConfig/set", params: {} }))).toBe(-32003);
    expect(await code(enviar([{ kind: "file", file: { uri: "x" } }]))).toBe(-32005);
  });
});

void consulta;
