import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentesFalsos, consulta, criarEnv, md5NoNode } from "./nucleo-falsos";

const ag = vi.hoisted(() => ({ ambi: null as unknown, falha: false }));
vi.mock("../src/agentes/acesso", () => ({
  ambi: vi.fn(async () => {
    if (ag.falha) throw new Error("DO fora");
    return ag.ambi;
  }),
  sala: vi.fn(async () => ({ ligar: vi.fn(), desligar: vi.fn(), falas: vi.fn() })),
}));
vi.mock("../src/rtk", () => ({ presetExiste: vi.fn(async () => false), adicionarParticipante: vi.fn() }));

import { executarComando } from "../src/agentes/comandos";
import { rotearApi } from "../src/api/rotas";
import type { Contexto } from "../src/api/tipos";

const CTX: Contexto = { email: "medico@exemplo.com", base: "", quadro: "DENY" };
const ORIGEM = "https://ambiance.exemplo";
let agentes: ReturnType<typeof agentesFalsos>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-06T14:00:00.000Z"));
  md5NoNode();
  agentes = agentesFalsos();
  ag.ambi = agentes.ambiAgente;
  ag.falha = false;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

type Init = { method?: string; body?: BodyInit | ReadableStream<Uint8Array> | null; headers?: Record<string, string> };

async function chamar(env: ReturnType<typeof criarEnv>["env"], caminho: string, init: Init = {}) {
  const pedido = new Request(ORIGEM + caminho, {
    method: init.method ?? "GET",
    headers: init.headers ?? {},
    ...(init.body !== undefined ? { body: init.body as BodyInit, duplex: "half" } : {}),
  } as RequestInit);
  const r = await rotearApi(pedido, env, CTX, new URL(pedido.url).pathname);
  const texto = await r.text();
  return { status: r.status, corpo: texto ? (JSON.parse(texto) as Record<string, unknown>) : null, headers: r.headers };
}

const postJson = (dados: unknown): Init => {
  const body = JSON.stringify(dados);
  return { method: "POST", body, headers: { "content-type": "application/json", "content-length": String(body.length) } };
};

describe("tamanho do corpo antes de ler", () => {
  it("rotas JSON exigem content-length e respeitam 64 KB", async () => {
    const f = criarEnv();
    const corpo = JSON.stringify({ modo: "ambiente" });
    const rotas = ["/api/consultas/cons-000001/abrir", "/api/consultas/cons-000001/sessao", "/api/consultas/nova", "/api/envio/plano", "/api/agente"];
    for (const rota of rotas) {
      const sem = await chamar(f.env, rota, { method: "POST", body: corpo, headers: { "content-type": "application/json" } });
      expect([rota, sem.status]).toEqual([rota, 411]);
      const lixo = await chamar(f.env, rota, { method: "POST", body: corpo, headers: { "content-type": "application/json", "content-length": "abc" } });
      expect([rota, lixo.status]).toEqual([rota, 411]);
      const grande = await chamar(f.env, rota, { method: "POST", body: corpo, headers: { "content-type": "application/json", "content-length": String(64 * 1024 + 1) } });
      expect([rota, grande.status]).toEqual([rota, 413]);
    }
    expect(f.AGENDA.abrirConsulta).not.toHaveBeenCalled();
    expect(agentes.ambiAgente.conversar).not.toHaveBeenCalled();
  });

  it("corpo maior que o declarado também é recusado depois de ler", async () => {
    const f = criarEnv();
    const corpo = JSON.stringify({ texto: "x".repeat(70 * 1024) });
    const r = await chamar(f.env, "/api/agente", { method: "POST", body: corpo, headers: { "content-type": "application/json", "content-length": "10" } });
    expect(r.status).toBe(413);
  });
});

describe("rotas e métodos", () => {
  it("404 e 405", async () => {
    const { env } = criarEnv();
    expect((await chamar(env, "/api/nada")).status).toBe(404);
    expect((await chamar(env, "/api/hoje/mais")).status).toBe(404);
    expect((await chamar(env, "/api/consultas/cons-000001/outra")).status).toBe(404);
    const r = await chamar(env, "/api/hoje", { method: "POST" });
    expect(r.status).toBe(405);
    expect(r.corpo).toEqual({ erro: "Método não permitido." });
  });

  it("GET hoje e consulta", async () => {
    const f = criarEnv();
    f.AGENDA.listAppointments.mockResolvedValue([consulta()]);
    const h = await chamar(f.env, "/api/hoje");
    expect(h.status).toBe(200);
    expect(h.headers.get("cache-control")).toBe("no-store");
    expect((h.corpo!.consultas as unknown[]).length).toBe(1);
    const c = await chamar(f.env, "/api/consultas/cons-000001");
    expect(c.corpo).toMatchObject({ id: "cons-000001", hora: "11:00", situacao: "Agora" });
  });

  it("valida o id da consulta", async () => {
    const { env } = criarEnv();
    expect((await chamar(env, "/api/consultas/abc")).status).toBe(400);
    expect((await chamar(env, "/api/consultas/a%2Fb%2Fcdef")).status).toBe(400);
    expect((await chamar(env, "/api/consultas/cons-000001/preparo")).status).toBe(200);
  });
});

describe("abrir, nova, sessão, encerrar, link", () => {
  it("abrir pede ao agente para liberar e depois entra; exige o modo", async () => {
    const f = criarEnv();
    agentes.ambiAgente.comando.mockImplementation(((c: Parameters<typeof executarComando>[1]) => executarComando(f.env, c)) as never);
    expect((await chamar(f.env, "/api/consultas/cons-000001/abrir", postJson({ modo: "outro" }))).status).toBe(400);
    expect((await chamar(f.env, "/api/consultas/cons-000001/abrir", { method: "POST", body: "{x", headers: { "content-length": "2" } })).status).toBe(400);
    expect(agentes.ambiAgente.comando).not.toHaveBeenCalled();
    f.AGENDA.getAppointment.mockResolvedValueOnce(consulta()).mockResolvedValue(consulta({ session_opened_at: "2026-12-06T13:59:00.000Z" }));
    const r = await chamar(f.env, "/api/consultas/cons-000001/abrir", postJson({ modo: "ambiente" }));
    expect(r.status).toBe(200);
    expect(agentes.ambiAgente.comando).toHaveBeenCalledWith({ acao: "liberar", consultaId: "cons-000001" }, "tela");
    expect(f.AGENDA.abrirConsulta).toHaveBeenCalledWith({ appointmentId: "cons-000001" });
    expect(r.corpo).toMatchObject({ modo: "ambiente", somenteAudio: true, authToken: "token-medico", proximoPedaco: 1 });
  });

  it("abrir: se o agente não libera, não entra na sala", async () => {
    const f = criarEnv();
    agentes.ambiAgente.comando.mockResolvedValueOnce({ ok: false, texto: "Esta consulta foi cancelada.", status: 409 } as never);
    const r = await chamar(f.env, "/api/consultas/cons-000001/abrir", postJson({ modo: "video" }));
    expect(r.status).toBe(409);
    expect(r.corpo).toMatchObject({ erro: "Esta consulta foi cancelada." });
    expect(f.TELE.entrarComoMedico).not.toHaveBeenCalled();
    ag.falha = true;
    expect((await chamar(f.env, "/api/consultas/cons-000001/abrir", postJson({ modo: "video" }))).status).toBe(502);
  });

  it("nova consulta: valida o userId e pede ao agente para liberar pelo paciente", async () => {
    const f = criarEnv();
    agentes.ambiAgente.comando.mockImplementation(((c: Parameters<typeof executarComando>[1]) => executarComando(f.env, c)) as never);
    expect((await chamar(f.env, "/api/consultas/nova", postJson({ userId: "x" }))).status).toBe(400);
    const r = await chamar(f.env, "/api/consultas/nova", postJson({ userId: "user-000001" }));
    expect(r.status).toBe(200);
    expect(agentes.ambiAgente.comando).toHaveBeenCalledWith({ acao: "liberar", userId: "user-000001" }, "tela");
    expect(f.AGENDA.abrirConsulta).toHaveBeenCalledWith({ userId: "user-000001" });
    expect(r.corpo).toMatchObject({ id: "cons-000001", fase: "aberta" });
  });

  it("sessão valida o rtkSessionId", async () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValue(consulta({ session_opened_at: "2026-12-06T13:59:00.000Z" }));
    expect((await chamar(f.env, "/api/consultas/cons-000001/sessao", postJson({ rtkSessionId: "a b" }))).status).toBe(400);
    const r = await chamar(f.env, "/api/consultas/cons-000001/sessao", postJson({ rtkSessionId: "0f1e2d3c-aaaa-bbbb-cccc-1234567890ab" }));
    expect(r.corpo).toEqual({ gravando: true });
  });

  it("encerrar pelo agente; falha parcial devolve aviso; falha do agente não encerra", async () => {
    const f = criarEnv();
    agentes.ambiAgente.comando.mockImplementation(((c: Parameters<typeof executarComando>[1]) => executarComando(f.env, c)) as never);
    f.TELE.encerrarSessao.mockRejectedValue(new Error("x"));
    const r = await chamar(f.env, "/api/consultas/cons-000001/encerrar", { method: "POST" });
    expect(r.status).toBe(200);
    expect(agentes.ambiAgente.comando).toHaveBeenCalledWith({ acao: "encerrar", consultaId: "cons-000001" }, "tela");
    expect(r.corpo).toMatchObject({ ok: true });
    expect(typeof r.corpo!.aviso).toBe("string");
    f.AGENDA.encerrarConsulta.mockRejectedValueOnce(new Error("d1"));
    const r2 = await chamar(f.env, "/api/consultas/cons-000001/encerrar", { method: "POST" });
    expect(r2.status).toBe(502);
  });

  it("link do paciente", async () => {
    const f = criarEnv();
    expect((await chamar(f.env, "/api/consultas/cons-000001/link")).corpo).toEqual({ link: "https://tele.exemplo/sala/meet-000001" });
  });
});

describe("cópia de segurança", () => {
  const corpo = (n: number) => new Uint8Array(n).fill(7);

  it("valida número, tamanho e tipo", async () => {
    const { env } = criarEnv();
    const base = { method: "PUT", body: corpo(3), headers: { "content-type": "audio/webm", "content-length": "3" } };
    expect((await chamar(env, "/api/consultas/cons-000001/copia/x1", base)).status).toBe(400);
    expect((await chamar(env, "/api/consultas/cons-000001/copia/1", { ...base, method: "POST" })).status).toBe(405);
    expect((await chamar(env, "/api/consultas/cons-000001/copia/1", { ...base, headers: { "content-type": "audio/webm" } })).status).toBe(411);
    expect((await chamar(env, "/api/consultas/cons-000001/copia/1", { ...base, headers: { "content-type": "text/plain", "content-length": "3" } })).status).toBe(415);
    const grande = await chamar(env, "/api/consultas/cons-000001/copia/1", { ...base, headers: { "content-type": "audio/webm", "content-length": String(26 * 1024 * 1024) } });
    expect(grande.status).toBe(413);
  });

  it("novo, repetido e conflito", async () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValue(consulta({ session_opened_at: "2026-12-06T13:59:00.000Z" }));
    const put = (bytes: Uint8Array) => ({ method: "PUT", body: bytes, headers: { "content-type": "audio/webm;codecs=opus", "content-length": String(bytes.byteLength) } });
    expect((await chamar(f.env, "/api/consultas/cons-000001/copia/1", put(corpo(3)))).corpo).toEqual({ ok: true, numero: 1 });
    expect((await chamar(f.env, "/api/consultas/cons-000001/copia/1", put(corpo(3)))).corpo).toEqual({ ok: true, numero: 1, repetido: true });
    const r = await chamar(f.env, "/api/consultas/cons-000001/copia/1", put(corpo(4)));
    expect(r.status).toBe(409);
    expect(r.corpo).toEqual({ erro: "Já existe outro pedaço com este número.", codigo: "pedaco_existe", proximo: 2 });
  });
});

describe("envio de arquivo", () => {
  it("plano valida a entrada", async () => {
    const f = criarEnv();
    expect((await chamar(f.env, "/api/envio/plano", postJson({ nomeArquivo: "", tamanho: 1 }))).status).toBe(400);
    expect((await chamar(f.env, "/api/envio/plano", postJson({ nomeArquivo: "a.m4a", tamanho: -1 }))).status).toBe(400);
    expect((await chamar(f.env, "/api/envio/plano", postJson({ nomeArquivo: "a.m4a", tamanho: 1, slug: "Não Slug" }))).status).toBe(400);
    expect((await chamar(f.env, "/api/envio/plano", postJson({ nomeArquivo: "a.m4a", tamanho: 1, gravadoEm: "ontem" }))).status).toBe(400);
    f.wtm.plano = { status: 200, corpo: { plan: { patientSlug: "ana", candidates: [], consulta: "2026-12-06_1" } } };
    const r = await chamar(f.env, "/api/envio/plano", postJson({ nomeArquivo: "a.m4a", tamanho: 1, slug: "ana" }));
    expect(r.corpo).toMatchObject({ pronto: true, slug: "ana", consulta: "2026-12-06_1", arquivo: "a.m4a" });
  });

  it("envia o corpo em stream com o tamanho e a origem", async () => {
    const f = criarEnv();
    const bytes = new Uint8Array(70_000).fill(3);
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes.subarray(0, 30_000));
        c.enqueue(bytes.subarray(30_000));
        c.close();
      },
    });
    const r = await chamar(f.env, "/api/envio/ana-souza/2026-12-06_2/Ana%20Souza.m4a?gravadoEm=2026-12-06T12:00:00.000Z", {
      method: "PUT",
      body: stream,
      headers: { "content-length": "70000", "content-type": "audio/mp4" },
    });
    expect(r.status).toBe(200);
    expect(r.corpo).toEqual({ ok: true });
    const enviado = f.wtm.envio.recebidos[0]!;
    const url = new URL(enviado.url);
    expect(url.pathname).toBe("/api/audio/ana-souza/2026-12-06_2/Ana%20Souza.m4a");
    expect(url.searchParams.get("source")).toBe("enviar");
    expect(url.searchParams.get("recordedAt")).toBe("2026-12-06T12:00:00.000Z");
    expect(enviado.headers["content-length"]).toBe("70000");
    expect(enviado.headers["content-type"]).toBe("audio/mp4");
    expect(enviado.bytes).toBe(70_000);
  });

  it("valida slug, consulta, arquivo e tamanho", async () => {
    const { env } = criarEnv();
    const put = (caminho: string, headers: Record<string, string> = { "content-length": "2" }) =>
      chamar(env, caminho, { method: "PUT", body: new Uint8Array([1, 2]), headers });
    expect((await put("/api/envio/Ana/2026-12-06_1/a.m4a")).status).toBe(400);
    expect((await put("/api/envio/ana/2026-12-06/a.m4a")).status).toBe(400);
    expect((await put("/api/envio/ana/2026-12-06_1/a%2Fb.m4a")).status).toBe(400);
    expect((await put("/api/envio/ana/2026-12-06_1/a.txt")).status).toBe(415);
    expect((await put("/api/envio/ana/2026-12-06_1/a.m4a", {})).status).toBe(411);
    expect((await put("/api/envio/ana/2026-12-06_1/a.m4a?gravadoEm=xx")).status).toBe(400);
  });
});

describe("agente, voz, sugestões e pacientes", () => {
  it("agente valida o texto e o contexto", async () => {
    const { env } = criarEnv();
    expect((await chamar(env, "/api/agente", postJson({ texto: "  " }))).status).toBe(400);
    expect((await chamar(env, "/api/agente", postJson({ texto: "x".repeat(4001) }))).status).toBe(400);
    expect((await chamar(env, "/api/agente", postJson({ texto: "oi", contexto: { tela: "outra" } }))).status).toBe(400);
    const r = await chamar(env, "/api/agente", postJson({ texto: " abrir a Marina ", contexto: { tela: "consulta", consultaId: "cons-000001" } }));
    expect(r.corpo).toEqual({ texto: "Pronto.", acoes: [] });
    expect(agentes.ambiAgente.conversar).toHaveBeenCalledWith({ texto: "abrir a Marina", contexto: { tela: "consulta", consultaId: "cons-000001" } });
  });

  it("agente fora do ar: mensagem curta", async () => {
    const { env } = criarEnv();
    ag.falha = true;
    const r = await chamar(env, "/api/agente", postJson({ texto: "oi" }));
    expect(r.status).toBe(502);
    expect(r.corpo).toEqual({ erro: "O assistente não respondeu. Tente de novo em instantes." });
  });

  it("voz: tipo de áudio, tamanho e contexto da query", async () => {
    const { env } = criarEnv();
    const audio = new Uint8Array([1, 2, 3, 4]);
    expect((await chamar(env, "/api/voz", { method: "POST", body: audio, headers: { "content-type": "text/plain" } })).status).toBe(415);
    expect((await chamar(env, "/api/voz", { method: "POST", body: audio, headers: { "content-type": "audio/webm", "content-length": String(11 * 1024 * 1024) } })).status).toBe(413);
    expect((await chamar(env, "/api/voz?tela=x", { method: "POST", body: audio, headers: { "content-type": "audio/webm", "content-length": "4" } })).status).toBe(400);
    // Sem content-length: 411 antes de ler o áudio.
    expect((await chamar(env, "/api/voz", { method: "POST", body: audio, headers: { "content-type": "audio/webm" } })).status).toBe(411);
    expect(agentes.ambiAgente.ouvir).not.toHaveBeenCalled();
    const r = await chamar(env, "/api/voz?tela=consulta&consultaId=cons-000001", {
      method: "POST",
      body: audio,
      headers: { "content-type": "audio/webm;codecs=opus", "content-length": "4" },
    });
    expect(r.corpo).toMatchObject({ ouvido: "oi" });
    const [buf, mime, ctx] = agentes.ambiAgente.ouvir.mock.calls[0]!;
    expect(buf.byteLength).toBe(4);
    expect(mime).toBe("audio/webm");
    expect(ctx).toEqual({ tela: "consulta", consultaId: "cons-000001" });
  });

  it("sugestões e pacientes", async () => {
    const { env } = criarEnv();
    const s = await chamar(env, "/api/sugestoes");
    expect(Array.isArray(s.corpo)).toBe(true);
    expect((await chamar(env, `/api/pacientes?q=${"a".repeat(101)}`)).status).toBe(400);
    const p = await chamar(env, "/api/pacientes?q=maria");
    expect(p.corpo).toEqual([{ slug: "maria-aparecida-souza", nome: "Maria Aparecida Souza", userId: "user-000001" }]);
  });
});
