import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ConsultaResumo, Documentos, Hoje, Preparo } from "../src/contratos";

vi.mock("../src/nucleo/consultas", () => ({
  hoje: vi.fn(),
  resumoDe: vi.fn(),
  preparo: vi.fn(),
  documentos: vi.fn(),
}));
vi.mock("../src/agentes/acesso", () => ({ ambi: vi.fn() }));

import { ambi } from "../src/agentes/acesso";
import type { Env } from "../src/env";
import { RECURSO_APP } from "../src/mcp/cartao";
import { criarServidorMcp, montarCartao } from "../src/mcp/servidor";
import * as nucleo from "../src/nucleo/consultas";
import { Falha } from "../src/nucleo/falha";

const env = {} as Env;

/** Palavras que não podem chegar ao Claude nem ao médico (regra 1). */
const PROIBIDO =
  /\b(wtm|wsm|clef|workers?|bucket|r2|jobs?|runs?|workflows?|presets?|slug|durable|realtimekit|gemini|whisper|llama|userId|sessaoworkflow|dr-clientes|dr-agenda)\b/i;

function resumo(fase: ConsultaResumo["fase"], extra: Partial<ConsultaResumo> = {}): ConsultaResumo {
  return {
    id: "ag_123456",
    pacienteNome: "Marina Alves",
    iniciais: "MA",
    slug: "marina-alves",
    userId: "u_999999",
    inicio: "2026-12-06T13:30:00.000Z",
    hora: "10:30",
    modalidade: "presencial",
    fase,
    situacao: "Agora",
    linkPaciente: "https://tele.exemplo/sala/abc",
    ...extra,
  };
}

const DOCS: Documentos = {
  consultaId: "ag_123456",
  prontos: true,
  documentos: [
    { tipo: "nota", titulo: "Nota SOAP", texto: "S — Melhora do sono." },
    { tipo: "receita", titulo: "Receita", texto: "Sertralina 100 mg." },
    { tipo: "transcricao", titulo: "Transcrição", texto: "Médico: Como foi?" },
  ],
};

const PREPARO: Preparo = { consultaId: "ag_123456", transcricao: "transcrevendo", documentos: "aguardando", texto: "Transcrevendo a consulta…" };

async function conectar() {
  const server = criarServidorMcp(env, "dr@x.com");
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "teste", version: "0.0.0" });
  await server.connect(a);
  await client.connect(b);
  return client;
}

beforeEach(() => {
  vi.mocked(nucleo.hoje).mockReset();
  vi.mocked(nucleo.resumoDe).mockReset();
  vi.mocked(nucleo.preparo).mockReset();
  vi.mocked(nucleo.documentos).mockReset();
  vi.mocked(ambi).mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("servidor MCP", () => {
  it("lista as sete ferramentas, com o app só na ambiance_consulta", async () => {
    const client = await conectar();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      ["ambiance_abrir", "ambiance_consulta", "ambiance_documento", "ambiance_encerrar", "ambiance_hoje", "ambiance_liberar", "ambiance_perguntar"].sort(),
    );
    const liberar = tools.find((t) => t.name === "ambiance_liberar")!;
    expect(liberar.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true });
    const encerrar = tools.find((t) => t.name === "ambiance_encerrar")!;
    expect(encerrar.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    for (const t of tools.filter((x) => x.name !== "ambiance_liberar" && x.name !== "ambiance_encerrar")) {
      // ambiance_consulta (andamento) e ambiance_perguntar podem pedir a escrita dos documentos.
      const podeEscrever = t.name === "ambiance_consulta" || t.name === "ambiance_perguntar";
      expect([t.name, t.annotations?.readOnlyHint]).toEqual([t.name, !podeEscrever]);
      expect(t.annotations?.destructiveHint).toBe(false);
      if (t.name === "ambiance_consulta") expect(t.annotations?.idempotentHint).toBe(true);
      const ui = (t._meta as { ui?: { resourceUri?: string } } | undefined)?.ui;
      if (t.name === "ambiance_consulta") expect(ui?.resourceUri).toBe(RECURSO_APP);
      else expect(ui?.resourceUri).toBeUndefined();
      expect(JSON.stringify([t.title, t.description, t.inputSchema])).not.toMatch(PROIBIDO);
    }
  });

  it("serve o HTML do app com o tipo de app MCP e sem domínios externos", async () => {
    const client = await conectar();
    const r = await client.readResource({ uri: RECURSO_APP });
    const c = r.contents[0] as { mimeType?: string; text?: string; _meta?: { ui?: { csp?: Record<string, unknown> } } };
    expect(c.mimeType).toBe("text/html;profile=mcp-app");
    expect(c.text).toContain("<!doctype html>");
    expect(c._meta?.ui?.csp).toEqual({});
  });

  it("nenhuma saída contém nomes internos", async () => {
    vi.mocked(nucleo.hoje).mockResolvedValue({ dia: "2026-12-06", consultas: [resumo("pronta"), resumo("agendada", { id: "ag_222222" })], avisos: [] } as Hoje);
    vi.mocked(nucleo.resumoDe).mockResolvedValue(resumo("pronta"));
    vi.mocked(nucleo.documentos).mockResolvedValue(DOCS);
    vi.mocked(ambi).mockResolvedValue({
      perguntar: vi.fn(async () => ({ texto: "A Marina está pronta.", acoes: [{ tipo: "gravar_ambiente", consultaId: "ag_123456" }, { tipo: "enviar_gravacao" }] })),
    } as never);
    const client = await conectar();
    const saidas = [
      await client.callTool({ name: "ambiance_hoje", arguments: {} }),
      await client.callTool({ name: "ambiance_consulta", arguments: { consultaId: "ag_123456" } }),
      await client.callTool({ name: "ambiance_documento", arguments: { consultaId: "ag_123456", tipo: "receita" } }),
      await client.callTool({ name: "ambiance_documento", arguments: { consultaId: "ag_123456", tipo: "laudo" } }),
      await client.callTool({ name: "ambiance_abrir", arguments: { consultaId: "ag_123456" } }),
      await client.callTool({ name: "ambiance_perguntar", arguments: { texto: "Posso gravar a Marina?" } }),
    ];
    for (const s of saidas) {
      expect(s.isError).toBeFalsy();
      expect(JSON.stringify(s)).not.toMatch(PROIBIDO);
    }
    expect(JSON.stringify(saidas[4])).toContain("https://ambiance.exemplo.org/consulta/ag_123456");
    const perguntar = saidas[5] as { structuredContent?: { links?: Array<{ rotulo: string; link: string }> } };
    expect(perguntar.structuredContent?.links).toEqual([
      { rotulo: "Gravar o ambiente", link: "https://ambiance.exemplo.org/consulta/ag_123456" },
      { rotulo: "Enviar uma gravação", link: "https://ambiance.exemplo.org/" },
    ]);
  });

  it("erro inesperado vira mensagem genérica, sem detalhe interno", async () => {
    vi.mocked(nucleo.hoje).mockRejectedValue(new Error("WTM 500 no bucket wai-bucket (job 42)"));
    vi.mocked(nucleo.resumoDe).mockRejectedValue(new Falha(404, "Não achei essa consulta."));
    const client = await conectar();
    const a = await client.callTool({ name: "ambiance_hoje", arguments: {} });
    expect(a.isError).toBe(true);
    expect(JSON.stringify(a)).not.toMatch(PROIBIDO);
    expect(JSON.stringify(a)).toContain("Algo não funcionou");
    const b = await client.callTool({ name: "ambiance_abrir", arguments: { consultaId: "ag_123456" } });
    expect(b.isError).toBe(true);
    expect(JSON.stringify(b)).toContain("Não achei essa consulta.");
  });

  it("id de consulta inválido é recusado antes do núcleo", async () => {
    const client = await conectar();
    const r = await client.callTool({ name: "ambiance_consulta", arguments: { consultaId: "../x" } }).catch((e: unknown) => ({ isError: true, erro: e }));
    expect(r.isError).toBe(true);
    expect(nucleo.resumoDe).not.toHaveBeenCalled();
  });
});

describe("montarCartao", () => {
  it("gravando: sem andamento nem documentos", async () => {
    vi.mocked(nucleo.resumoDe).mockResolvedValue(resumo("sala"));
    const c = await montarCartao(env, "ag_123456");
    expect(c.estado).toBe("gravando");
    expect(nucleo.preparo).not.toHaveBeenCalled();
    expect(c).not.toHaveProperty("slug");
    expect(c).not.toHaveProperty("userId");
  });

  it("preparo: traz a frase do andamento", async () => {
    vi.mocked(nucleo.resumoDe).mockResolvedValue(resumo("preparo"));
    vi.mocked(nucleo.preparo).mockResolvedValue(PREPARO);
    const c = await montarCartao(env, "ag_123456");
    expect(c.estado).toBe("preparando");
    expect(c.textoPreparo).toBe("Transcrevendo a consulta…");
    expect(nucleo.documentos).not.toHaveBeenCalled();
  });

  it("preparo com documentos prontos: vira documentos", async () => {
    vi.mocked(nucleo.resumoDe).mockResolvedValue(resumo("preparo"));
    vi.mocked(nucleo.preparo).mockResolvedValue({ ...PREPARO, transcricao: "pronta", documentos: "prontos", texto: "Documentos prontos." });
    vi.mocked(nucleo.documentos).mockResolvedValue(DOCS);
    const c = await montarCartao(env, "ag_123456");
    expect(c.estado).toBe("documentos");
    expect(c.documentos.map((d) => d.titulo)).toEqual(["Nota SOAP", "Receita", "Transcrição"]);
  });

  it("andamento com falha: estado falhou com aviso", async () => {
    vi.mocked(nucleo.resumoDe).mockResolvedValue(resumo("preparo"));
    vi.mocked(nucleo.preparo).mockResolvedValue({ ...PREPARO, transcricao: "falhou", texto: "A transcrição não saiu.", aviso: "Envie a gravação de novo." });
    const c = await montarCartao(env, "ag_123456");
    expect(c.estado).toBe("falhou");
    expect(c.aviso).toBe("Envie a gravação de novo.");
  });

  it("documentos que não abrem: continua preparando, com aviso", async () => {
    vi.mocked(nucleo.resumoDe).mockResolvedValue(resumo("pronta"));
    vi.mocked(nucleo.documentos).mockRejectedValue(new Error("WSM result 502"));
    const c = await montarCartao(env, "ag_123456");
    expect(c.estado).toBe("preparando");
    expect(c.aviso).toBe("Os documentos não abriram agora. Tente de novo em instantes.");
  });
});
