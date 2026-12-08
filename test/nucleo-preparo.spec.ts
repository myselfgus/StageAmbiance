import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentesFalsos, consulta, criarEnv, type LinhaWtm } from "./nucleo-falsos";

vi.mock("../src/agentes/acesso", () => {
  const a = agentesFalsos();
  return { ambi: vi.fn(async () => a.ambiAgente), sala: vi.fn(async () => a.salaAgente) };
});
vi.mock("../src/rtk", () => ({ presetExiste: vi.fn(async () => false), adicionarParticipante: vi.fn() }));

import * as nucleo from "../src/nucleo/consultas";
import { Falha } from "../src/nucleo/falha";
import { mapearDocumentos, tipoDaTela } from "../src/nucleo/preparo";

const AGORA = new Date("2026-12-06T14:00:00.000Z");
const FECHADA = "2026-12-06T13:00:00.000Z";
const SLUG = "maria-aparecida-souza";

function encerrada() {
  return consulta({ session_opened_at: "2026-12-06T12:00:00.000Z", session_closed_at: FECHADA });
}

function job(over: Partial<LinhaWtm> = {}): LinhaWtm {
  return {
    id: "tx-novo",
    patient_slug: SLUG,
    patient_name: "Maria Aparecida Souza",
    consulta: "2026-12-06_1",
    status: "completed",
    wsm_run_id: null,
    created_at: "2026-12-06T13:10:00.000Z",
    completed_at: "2026-12-06T13:30:00.000Z",
    ...over,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(AGORA);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("preparo", () => {
  it("consulta ainda aberta", async () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValue(consulta({ session_opened_at: "2026-12-06T12:00:00.000Z" }));
    const p = await nucleo.preparo(f.env, "cons-000001");
    expect(p).toEqual({ consultaId: "cons-000001", transcricao: "aguardando", documentos: "aguardando", texto: "A consulta ainda não foi encerrada." });
    expect(f.WTM_HTTP.fetch).not.toHaveBeenCalled();
  });

  it("encerrada sem transcrição ainda: aguardando, e falhou depois de horas", async () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValue(encerrada());
    // Transcrição de uma consulta anterior do mesmo paciente não conta.
    f.wtm.transcricoes = [job({ id: "tx-velho", created_at: "2026-12-05T13:10:00.000Z" })];
    expect(await nucleo.preparo(f.env, "cons-000001")).toMatchObject({ transcricao: "aguardando", documentos: "aguardando", texto: "Transcrevendo a consulta…" });
    vi.setSystemTime(new Date("2026-12-06T17:00:00.000Z"));
    const p = await nucleo.preparo(f.env, "cons-000001");
    expect(p).toMatchObject({ transcricao: "falhou", documentos: "falhou" });
    expect(p.aviso).toMatch(/Enviar gravação/);
  });

  it("transcrevendo e transcrição que falhou", async () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValue(encerrada());
    f.wtm.transcricoes = [job({ status: "transcribing", completed_at: null })];
    expect(await nucleo.preparo(f.env, "cons-000001")).toMatchObject({ transcricao: "transcrevendo", documentos: "aguardando", texto: "Transcrevendo a consulta…" });
    f.wtm.transcricoes = [job({ status: "failed", completed_at: null })];
    expect(await nucleo.preparo(f.env, "cons-000001")).toMatchObject({ transcricao: "falhou", documentos: "falhou", texto: "A transcrição não ficou pronta." });
  });

  it("pronta há menos de 3 minutos e sem documentos: escrevendo, sem pedir", async () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValue(encerrada());
    f.wtm.transcricoes = [job({ completed_at: "2026-12-06T13:58:30.000Z" })];
    expect(await nucleo.preparo(f.env, "cons-000001")).toMatchObject({ transcricao: "pronta", documentos: "escrevendo", texto: "Escrevendo os documentos…" });
    expect(f.WSM.listRuns).toHaveBeenCalledWith({ patientId: SLUG });
    expect(f.WSM.start).not.toHaveBeenCalled();
  });

  it("pronta há 3 minutos e nenhum documento a caminho: pede os documentos (sem force)", async () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValue(encerrada());
    f.wtm.transcricoes = [job()];
    const p = await nucleo.preparo(f.env, "cons-000001");
    expect(f.WSM.start).toHaveBeenCalledWith({ patientId: SLUG, patientName: "Maria Aparecida Souza", sourceKey: "2026-12-06_1/wtm/transcricao.txt" });
    expect(p).toMatchObject({ transcricao: "pronta", documentos: "escrevendo" });
  });

  it("run achado pela pasta da consulta: escrevendo, prontos, falhou", async () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValue(encerrada());
    f.wtm.transcricoes = [job()];
    f.WSM.listRuns.mockResolvedValue([
      { runId: "wsm_outro", status: "complete", sourceKey: "2026-12-05_1/wtm/transcricao.txt", createdAt: "2026-12-05T10:00:00.000Z" },
      { runId: "wsm_este", status: "running", sourceKey: "2026-12-06_1/wtm/transcricao.txt", createdAt: "2026-12-06T13:31:00.000Z" },
    ]);
    expect(await nucleo.preparo(f.env, "cons-000001")).toMatchObject({ documentos: "escrevendo" });
    expect(f.WSM.start).not.toHaveBeenCalled();
    f.WSM.listRuns.mockResolvedValue([{ runId: "wsm_este", status: "complete", sourceKey: "2026-12-06_1/wtm/transcricao.txt", createdAt: "x" }]);
    expect(await nucleo.preparo(f.env, "cons-000001")).toEqual({
      consultaId: "cons-000001",
      transcricao: "pronta",
      documentos: "prontos",
      texto: "Documentos prontos.",
    });
    f.WSM.listRuns.mockResolvedValue([{ runId: "wsm_este", status: "errored", sourceKey: "2026-12-06_1/wtm/transcricao.txt", createdAt: "x" }]);
    expect(await nucleo.preparo(f.env, "cons-000001")).toMatchObject({ documentos: "falhou", texto: "Os documentos não ficaram prontos." });
  });

  it("run do próprio job: consulta o status dele", async () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValue(encerrada());
    f.wtm.transcricoes = [job({ wsm_run_id: "wsm_job" })];
    f.WSM.status.mockResolvedValue({ runId: "wsm_job", patientId: SLUG, status: "complete", error: null });
    expect(await nucleo.preparo(f.env, "cons-000001")).toMatchObject({ documentos: "prontos" });
    expect(f.WSM.status).toHaveBeenCalledWith({ patientId: SLUG, runId: "wsm_job" });
    expect(f.WSM.listRuns).not.toHaveBeenCalled();
  });

  it("sem paciente ligado e transcrição fora do ar", async () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValue(consulta({ ...encerrada(), user_id: null, meeting_id: null }));
    expect(await nucleo.preparo(f.env, "cons-000001")).toMatchObject({ transcricao: "falhou", texto: "A consulta não tem pasta do paciente." });
    f.AGENDA.getAppointment.mockResolvedValue(encerrada());
    f.wtm.falhar = true;
    await expect(nucleo.preparo(f.env, "cons-000001")).rejects.toMatchObject({ status: 502 });
  });

  it("textos da tela sem nome interno", async () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValue(encerrada());
    for (const t of [[], [job({ status: "failed" })], [job()]]) {
      f.wtm.transcricoes = t;
      const p = await nucleo.preparo(f.env, "cons-000001");
      expect(`${p.texto} ${p.aviso ?? ""}`).not.toMatch(/wtm|wsm|worker|bucket|job|run|workflow|slug/i);
    }
  });
});

describe("documentos", () => {
  it("tipos do wsm viram tipos da tela", () => {
    expect(tipoDaTela("nota-soap")).toBe("nota");
    expect(tipoDaTela("prescricao")).toBe("receita");
    expect(tipoDaTela("prescrição")).toBe("receita");
    expect(tipoDaTela("solicitacao-exames")).toBe("exames");
    expect(tipoDaTela("atestado")).toBe("atestado");
    expect(tipoDaTela("encaminhamento")).toBe("encaminhamento");
    expect(tipoDaTela("laudo")).toBe("laudo");
    expect(tipoDaTela("relatório")).toBe("relatorio");
    expect(tipoDaTela("carta")).toBe("outro");
  });

  it("ordem: nota, receita, exames, ..., outros, transcrição por último; numera repetidos", () => {
    const docs = mapearDocumentos(
      [
        { type: "relatorio", key: "k1", ordinal: 5, text: "R" },
        { type: "prescricao", key: "k2", ordinal: 2, text: "P2" },
        { type: "nota-soap", key: "k3", ordinal: 0, text: "N" },
        { type: "carta", key: "k7", ordinal: 6, text: "C" },
        { type: "solicitacao-exames", key: "k4", ordinal: 3, text: "E" },
        { type: "prescricao", key: "k5", ordinal: 1, text: "P1" },
        { type: "atestado", key: "k6", ordinal: 4, text: "  " },
      ],
      "Médico: bom dia.",
    );
    expect(docs.map((d) => [d.tipo, d.titulo, d.texto])).toEqual([
      ["nota", "Nota SOAP", "N"],
      ["receita", "Receita 1", "P1"],
      ["receita", "Receita 2", "P2"],
      ["exames", "Pedido de exames", "E"],
      ["relatorio", "Relatório", "R"],
      ["outro", "Documento", "C"],
      ["transcricao", "Transcrição", "Médico: bom dia."],
    ]);
  });

  it("prontos: documentos do wsm e a transcrição", async () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValue(encerrada());
    f.wtm.transcricoes = [job({ wsm_run_id: "wsm_job" })];
    f.wtm.textos["tx-novo"] = "Médico: bom dia.";
    f.WSM.status.mockResolvedValue({ runId: "wsm_job", patientId: SLUG, status: "complete", error: null });
    f.WSM.result.mockResolvedValue({
      ready: true,
      runId: "wsm_job",
      patientId: SLUG,
      documents: [
        { type: "prescricao", key: "a", ordinal: 1, text: "Receita" },
        { type: "nota-soap", key: "b", ordinal: 0, text: "Nota" },
      ],
    });
    const d = await nucleo.documentos(f.env, "cons-000001");
    expect(d.prontos).toBe(true);
    expect(d.documentos.map((x) => x.tipo)).toEqual(["nota", "receita", "transcricao"]);
    expect(f.WSM.result).toHaveBeenCalledWith({ patientId: SLUG, runId: "wsm_job" });
    expect(f.WSM.start).not.toHaveBeenCalled();
  });

  it("ainda escrevendo: só a transcrição; aberta: nada", async () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValue(encerrada());
    f.wtm.transcricoes = [job()];
    f.wtm.textos["tx-novo"] = "Texto";
    const d = await nucleo.documentos(f.env, "cons-000001");
    expect(d).toEqual({ consultaId: "cons-000001", prontos: false, documentos: [{ tipo: "transcricao", titulo: "Transcrição", texto: "Texto" }] });
    f.AGENDA.getAppointment.mockResolvedValue(consulta());
    expect(await nucleo.documentos(f.env, "cons-000001")).toEqual({ consultaId: "cons-000001", prontos: false, documentos: [] });
  });
});

describe("gravações", () => {
  it("linhas do wtm com documentos conferidos", async () => {
    const f = criarEnv();
    f.wtm.transcricoes = [
      job({ id: "tx-a", wsm_run_id: "wsm_a" }),
      job({ id: "tx-b", status: "transcribing", patient_name: null }),
      job({ id: "tx-c", patient_slug: "outro" }),
    ];
    f.WSM.status.mockResolvedValue({ runId: "wsm_a", patientId: SLUG, status: "complete", error: null });
    const g = await nucleo.gravacoes(f.env, { slug: SLUG, limite: 5 });
    expect(g).toEqual([
      { slug: SLUG, consulta: "2026-12-06_1", quando: "2026-12-06T13:10:00.000Z", estado: "completed", temDocumentos: true, nome: "Maria Aparecida Souza" },
      { slug: SLUG, consulta: "2026-12-06_1", quando: "2026-12-06T13:10:00.000Z", estado: "transcribing", temDocumentos: false, nome: "" },
    ]);
    const url = new URL(f.WTM_HTTP.fetch.mock.calls[0]![0]);
    expect(url.searchParams.get("patient")).toBe(SLUG);
    expect(url.searchParams.get("limit")).toBe("5");
  });
});

describe("envio de arquivo", () => {
  it("plano decidido pelo wtm: pronto", async () => {
    const f = criarEnv();
    f.wtm.plano = { status: 200, corpo: { plan: { patientSlug: SLUG, candidates: [{ slug: SLUG, score: 100 }], consulta: "2026-12-06_2", duplicate: false } } };
    const p = await nucleo.planoEnvio(f.env, { nomeArquivo: "Maria Aparecida.m4a", tamanho: 1000, gravadoEm: "2026-12-06T13:00:00.000Z" });
    expect(p).toEqual({ pronto: true, slug: SLUG, pacienteNome: `Nome de ${SLUG}`, consulta: "2026-12-06_2", arquivo: "Maria Aparecida.m4a", candidatos: [] });
    const [, init] = f.WTM_HTTP.fetch.mock.calls[0]!;
    expect(JSON.parse(String(init!.body))).toEqual({ fileName: "Maria Aparecida.m4a", size: 1000, recordedAt: "2026-12-06T13:00:00.000Z", dateSource: "arquivo" });
  });

  it("sem decisão: candidatos, a sugestão primeiro, sem escolher pelo médico", async () => {
    const f = criarEnv();
    f.wtm.plano = {
      status: 200,
      corpo: { plan: { patientSlug: null, candidates: [{ slug: "ana-lima", score: 90 }, { slug: "ana-souza", score: 85 }], consulta: null, clef: { choice: "ana-souza", probability: 0.9 } } },
    };
    f.CLIENTES.porSlug.mockImplementation(async (s: string) => (s === "ana-lima" ? null : { userId: "u", slug: s, nome: "Ana Souza", email: "", whatsapp: "", fichaPreenchida: true, meetingId: null }));
    const p = await nucleo.planoEnvio(f.env, { nomeArquivo: "Ana.m4a", tamanho: 10 });
    expect(p.pronto).toBe(false);
    expect(p.slug).toBeNull();
    expect(p.candidatos).toEqual([
      { slug: "ana-souza", nome: "Ana Souza" },
      { slug: "ana-lima", nome: "Ana Lima" },
    ]);
    expect(p.aviso).toBe("Escolha o paciente desta gravação.");
  });

  it("duplicado não fica pronto; formato errado é 415", async () => {
    const f = criarEnv();
    f.wtm.plano = { status: 200, corpo: { plan: { patientSlug: SLUG, candidates: [], consulta: "2026-12-06_1", duplicate: true } } };
    const p = await nucleo.planoEnvio(f.env, { nomeArquivo: "a.m4a", tamanho: 10, slug: SLUG });
    expect(p.pronto).toBe(false);
    expect(p.aviso).toMatch(/mesmo tamanho/);
    f.wtm.plano = { status: 415, corpo: { error: "x" } };
    await expect(nucleo.planoEnvio(f.env, { nomeArquivo: "a.txt", tamanho: 10 })).rejects.toBeInstanceOf(Falha);
  });

  it("consulta já ocupada no envio vira 409 com código", async () => {
    const f = criarEnv();
    f.wtm.envio.status = 409;
    const corpo = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array([1, 2]));
        c.close();
      },
    });
    await expect(nucleo.enviarArquivo(f.env, { slug: SLUG, consulta: "2026-12-06_1", arquivo: "a.m4a" }, corpo, 2)).rejects.toMatchObject({
      status: 409,
      codigo: "consulta_ocupada",
    });
  });
});
