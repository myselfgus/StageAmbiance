import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AcaoTela, ConsultaResumo } from "../src/contratos";
import type { Env } from "../src/env";
import { Falha } from "../src/nucleo/falha";
import { FERRAMENTAS } from "../src/prompts";

vi.mock("../src/nucleo/consultas", () => ({
  hoje: vi.fn(),
  resumoDe: vi.fn(),
  preparo: vi.fn(),
  documentos: vi.fn(),
  buscarPacientes: vi.fn(),
}));

import * as nucleo from "../src/nucleo/consultas";
import { criarFerramentas, type ContextoFerramentas } from "../src/agentes/ferramentas";

const n = vi.mocked(nucleo);

function consulta(p: Partial<ConsultaResumo> & { id: string }): ConsultaResumo {
  return {
    pacienteNome: "Marina Alves",
    iniciais: "MA",
    slug: "marina-alves",
    userId: "u1",
    inicio: "2026-12-06T13:30:00.000Z",
    hora: "10:30",
    modalidade: "presencial",
    fase: "aberta",
    situacao: "Agora",
    linkPaciente: "https://sala.exemplo/x",
    ...p,
  };
}

function ambiente() {
  const recall = vi.fn(async () => "Prefere consultas à tarde.");
  const consult = vi.fn(async () => ({ answer: "A nota fala de sono.", runId: "r1" }));
  const ferramenta = vi.fn(async () => ({ pacientes: [{ nome: "Marina", key: "patients/marina-alves/" }] }));
  const env = {
    CLIENTES: { recall },
    WSM: { consult },
    DOCTOR: { ferramenta },
  } as unknown as Env;
  return { env, recall, consult, ferramenta };
}

async function rodar(ctx: ContextoFerramentas, env: Env, nome: string, entrada: unknown): Promise<Record<string, unknown>> {
  const t = criarFerramentas(env, ctx)[nome];
  if (!t?.execute) throw new Error("sem execute: " + nome);
  return (await t.execute(entrada as never, { toolCallId: "t1", messages: [] } as never)) as Record<string, unknown>;
}

beforeEach(() => vi.clearAllMocks());

describe("criarFerramentas", () => {
  it("uma ferramenta por nome, com descrição", () => {
    const { env } = ambiente();
    const t = criarFerramentas(env, { acoes: [] });
    expect(Object.keys(t).sort()).toEqual([...FERRAMENTAS].sort());
    for (const nome of FERRAMENTAS) expect(typeof t[nome]?.description).toBe("string");
  });

  it("consultas_hoje: enxuto, sem link nem userId", async () => {
    const { env } = ambiente();
    n.hoje.mockResolvedValue({ dia: "2026-12-06", consultas: [consulta({ id: "consulta-1" })], avisos: [] });
    const r = await rodar({ acoes: [] }, env, "consultas_hoje", {});
    expect(r).toEqual({
      dia: "2026-12-06",
      consultas: [{ consultaId: "consulta-1", paciente: "Marina Alves", pacienteId: "marina-alves", hora: "10:30", modalidade: "presencial", fase: "aberta", situacao: "Agora" }],
    });
  });

  it("falha do núcleo vira { erro } com a mensagem; erro inesperado vira texto genérico", async () => {
    const { env } = ambiente();
    n.resumoDe.mockRejectedValueOnce(new Falha(404, "Consulta não encontrada."));
    expect(await rodar({ acoes: [] }, env, "consulta", { consultaId: "consulta-1" })).toEqual({ erro: "Consulta não encontrada." });
    const espia = vi.spyOn(console, "error").mockImplementation(() => {});
    n.hoje.mockRejectedValueOnce(new Error("binding caiu"));
    const r = await rodar({ acoes: [] }, env, "consultas_hoje", {});
    expect(r.erro).toMatch(/Tente de novo/);
    expect(String(r.erro)).not.toMatch(/binding/);
    espia.mockRestore();
  });

  it("consulta em preparo traz o andamento", async () => {
    const { env } = ambiente();
    n.resumoDe.mockResolvedValue(consulta({ id: "consulta-1", fase: "preparo" }));
    n.preparo.mockResolvedValue({ consultaId: "consulta-1", transcricao: "pronta", documentos: "escrevendo", texto: "Escrevendo os documentos…" });
    const r = await rodar({ acoes: [] }, env, "consulta", { consultaId: "consulta-1" });
    expect(r.preparo).toEqual({ transcricao: "pronta", documentos: "escrevendo", texto: "Escrevendo os documentos…" });
  });

  it("documentos: filtra por tipo e corta textos longos", async () => {
    const { env } = ambiente();
    n.documentos.mockResolvedValue({
      consultaId: "consulta-1",
      prontos: true,
      documentos: [
        { tipo: "nota", titulo: "Nota SOAP", texto: "S: ..." },
        { tipo: "transcricao", titulo: "Transcrição", texto: "x".repeat(50_000) },
      ],
    });
    const so = await rodar({ acoes: [] }, env, "documentos", { consultaId: "consulta-1", tipo: "nota" });
    expect(so).toEqual({ prontos: true, documentos: [{ tipo: "nota", titulo: "Nota SOAP", texto: "S: ..." }] });
    const todos = await rodar({ acoes: [] }, env, "documentos", { consultaId: "consulta-1" });
    expect(JSON.stringify(todos).length).toBeLessThanOrEqual(6100);
  });

  it("memoria_paciente: pela consulta acha a pasta e chama a memória", async () => {
    const { env, recall } = ambiente();
    n.resumoDe.mockResolvedValue(consulta({ id: "consulta-1" }));
    const r = await rodar({ acoes: [] }, env, "memoria_paciente", { consultaId: "consulta-1", pergunta: "horário preferido" });
    expect(recall).toHaveBeenCalledWith("marina-alves", "horário preferido");
    expect(r).toEqual({ memoria: "Prefere consultas à tarde." });
    expect(await rodar({ acoes: [] }, env, "memoria_paciente", { pergunta: "x y" })).toHaveProperty("erro");
  });

  it("perguntar_documentacao: resposta resumida, sem ids", async () => {
    const { env, consult } = ambiente();
    const r = await rodar({ acoes: [] }, env, "perguntar_documentacao", { pacienteId: "marina-alves", pergunta: "o que diz a nota?" });
    expect(consult).toHaveBeenCalledWith({ patientId: "marina-alves", message: "o que diz a nota?" });
    expect(r).toEqual({ resposta: "A nota fala de sono." });
  });

  it("falas_ao_vivo: só da consulta atual", async () => {
    const { env } = ambiente();
    expect(await rodar({ acoes: [] }, env, "falas_ao_vivo", {})).toHaveProperty("erro");
    const falasAoVivo = vi.fn(() => [{ em: 1, papel: "paciente" as const, nome: "", texto: "Dormi mal." }]);
    const r = await rodar({ acoes: [], consultaAtualId: "consulta-1", falasAoVivo }, env, "falas_ao_vivo", { limite: 10 });
    expect(falasAoVivo).toHaveBeenCalledWith("consulta-1", 10);
    expect(r).toEqual({ falas: ["Paciente: Dormi mal."] });
  });

  it("pedir_tela: não executa nada, só empurra ação válida e sem repetir", async () => {
    const { env } = ambiente();
    const acoes: AcaoTela[] = [];
    const ctx = { acoes };
    expect(await rodar(ctx, env, "pedir_tela", { tipo: "abrir_sala", consultaId: "consulta-1" })).toMatchObject({ ok: true });
    expect(await rodar(ctx, env, "pedir_tela", { tipo: "abrir_sala", consultaId: "consulta-1" })).toMatchObject({ ok: true });
    expect(await rodar(ctx, env, "pedir_tela", { tipo: "abrir_sala" })).toHaveProperty("erro");
    expect(await rodar(ctx, env, "pedir_tela", { tipo: "ir_para_consultas", consultaId: "consulta-1" })).toMatchObject({ ok: true });
    expect(acoes).toEqual([{ tipo: "abrir_sala", consultaId: "consulta-1" }, { tipo: "ir_para_consultas" }]);
    await rodar(ctx, env, "pedir_tela", { tipo: "enviar_gravacao" });
    expect(await rodar(ctx, env, "pedir_tela", { tipo: "copiar_link", consultaId: "consulta-1" })).toHaveProperty("erro");
    expect(acoes).toHaveLength(3);
  });

  it("consultorio: lista fechada no esquema e na execução; saída sem caminhos", async () => {
    const { env, ferramenta } = ambiente();
    const t = criarFerramentas(env, { acoes: [] }).consultorio;
    const esquema = t?.inputSchema as { safeParse?: (x: unknown) => { success: boolean } };
    expect(esquema.safeParse?.({ ferramenta: "agenda_criar", argumentos: {} }).success).toBe(false);
    expect(esquema.safeParse?.({ ferramenta: "agenda", argumentos: { dia: "2026-12-06" } }).success).toBe(true);
    expect(esquema.safeParse?.({ ferramenta: "agenda", outro: 1 }).success).toBe(false);

    const r = await rodar({ acoes: [] }, env, "consultorio", { ferramenta: "pacientes", argumentos: { q: "Mar" } });
    expect(ferramenta).toHaveBeenCalledWith("pacientes", { q: "Mar" });
    expect(r).toEqual({ pacientes: [{ nome: "Marina" }] });

    ferramenta.mockClear();
    const proibida = await rodar({ acoes: [] }, env, "consultorio", { ferramenta: "agenda_apagar" });
    expect(proibida).toHaveProperty("erro");
    expect(ferramenta).not.toHaveBeenCalled();
  });

  it("consultorio: só ações de leitura chegam ao consultório", async () => {
    const { env, ferramenta } = ambiente();
    const recusa = { erro: "Essa consulta ao consultório não está disponível aqui." };
    const pedir = (f: string, argumentos?: Record<string, unknown>) =>
      rodar({ acoes: [] }, env, "consultorio", { ferramenta: f, ...(argumentos ? { argumentos } : {}) });

    // Receitas: emitir, documento, excluir e certificado não passam.
    for (const acao of ["emitir", "documento", "excluir", "certificado"]) {
      expect(await pedir("receitas", { acao, pacienteId: "marina-alves" })).toEqual(recusa);
    }
    // Memória: registrar não passa.
    expect(await pedir("memoria_paciente", { acao: "registrar", pacienteId: "marina-alves", nota: "x" })).toEqual(recusa);
    // pacientes e agenda não têm acao.
    expect(await pedir("pacientes", { acao: "criar", nome: "X" })).toEqual(recusa);
    expect(await pedir("agenda", { acao: "apagar", id: "a1" })).toEqual(recusa);
    // Sem acao onde há ações, ou acao fora da lista, também não passa.
    expect(await pedir("pasta_paciente", { pacienteId: "marina-alves" })).toEqual(recusa);
    expect(await pedir("pasta_paciente", { acao: "escrever", pacienteId: "marina-alves" })).toEqual(recusa);
    expect(await pedir("receitas")).toEqual(recusa);
    expect(ferramenta).not.toHaveBeenCalled();

    // Leituras passam; memória perde o campo nota.
    await pedir("receitas", { acao: "listar", pacienteId: "marina-alves" });
    expect(ferramenta).toHaveBeenLastCalledWith("receitas", { acao: "listar", pacienteId: "marina-alves" });
    await pedir("memoria_paciente", { acao: "consultar", pacienteId: "marina-alves", nota: "gravar isto" });
    expect(ferramenta).toHaveBeenLastCalledWith("memoria_paciente", { acao: "consultar", pacienteId: "marina-alves" });
    await pedir("pasta_paciente", { acao: "ler_sessao", pacienteId: "marina-alves" });
    expect(ferramenta).toHaveBeenLastCalledWith("pasta_paciente", { acao: "ler_sessao", pacienteId: "marina-alves" });
    await pedir("agenda", { dia: "2026-12-07" });
    expect(ferramenta).toHaveBeenLastCalledWith("agenda", { dia: "2026-12-07" });
    expect(ferramenta).toHaveBeenCalledTimes(4);
  });

  it("buscar_paciente: no máximo 8, com id e nome", async () => {
    const { env } = ambiente();
    n.buscarPacientes.mockResolvedValue(Array.from({ length: 10 }, (_, i) => ({ slug: `p-${i}`, nome: `P ${i}`, userId: null })));
    const r = await rodar({ acoes: [] }, env, "buscar_paciente", { nome: "P" + " x" });
    expect((r.pacientes as unknown[]).length).toBe(8);
    expect(r.mais).toBe(2);
  });
});
