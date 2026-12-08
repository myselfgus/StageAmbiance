import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentesFalsos, consulta, criarEnv, type LinhaWtm } from "./nucleo-falsos";

vi.mock("../src/agentes/acesso", () => {
  const a = agentesFalsos();
  return { ambi: vi.fn(async () => a.ambiAgente), sala: vi.fn(async () => a.salaAgente) };
});
vi.mock("../src/rtk", () => ({ presetExiste: vi.fn(async () => false), adicionarParticipante: vi.fn() }));

import * as nucleo from "../src/nucleo/consultas";
import { LIMITE_TRANSCRICOES } from "../src/nucleo/preparo";
import { transcricaoDaConsulta, type LinhaTranscricao } from "../src/nucleo/transcricao";

const SLUG = "maria-aparecida-souza";
const TZ = "America/Sao_Paulo";

function linha(over: Partial<LinhaTranscricao> & { id: string; created_at: string }): LinhaTranscricao {
  return { patient_slug: SLUG, patient_name: null, consulta: "2026-12-06_1", status: "completed", wsm_run_id: null, error: null, completed_at: null, ...over };
}

function alvo(id: string, aberta: string, fechada: string, outras?: Array<{ id: string; session_closed_at: string | null }>) {
  return { slug: SLUG, fuso: TZ, consulta: { id, starts_at: aberta, session_opened_at: aberta, session_closed_at: fechada }, ...(outras ? { outras } : {}) };
}

describe("transcricaoDaConsulta", () => {
  // 09:00 e 11:00 em São Paulo (12:00 e 14:00 UTC), o mesmo paciente.
  const primeira = alvo("cons-a", "2026-12-06T12:00:00.000Z", "2026-12-06T12:50:00.000Z");
  const segunda = alvo("cons-b", "2026-12-06T14:00:00.000Z", "2026-12-06T14:50:00.000Z");
  const outras = [
    { id: "cons-a", session_closed_at: "2026-12-06T12:50:00.000Z" },
    { id: "cons-b", session_closed_at: "2026-12-06T14:50:00.000Z" },
  ];
  // A lista do wtm vem da mais nova para a mais velha.
  const linhas = [
    linha({ id: "tx-b", consulta: "2026-12-06_2", created_at: "2026-12-06T14:55:00.000Z" }),
    linha({ id: "tx-a", consulta: "2026-12-06_1", created_at: "2026-12-06T12:56:00.000Z" }),
  ];

  it("dois encerramentos no mesmo dia: cada consulta pega a sua", () => {
    expect(transcricaoDaConsulta(linhas, { ...primeira, outras })?.id).toBe("tx-a");
    expect(transcricaoDaConsulta(linhas, { ...segunda, outras })?.id).toBe("tx-b");
    // Sem a lista do dia, a ordem crescente já dá a primeira à primeira consulta.
    expect(transcricaoDaConsulta(linhas, primeira)?.id).toBe("tx-a");
  });

  it("a primeira consulta não pega a transcrição criada depois do encerramento da próxima", () => {
    const soDaSegunda = [linhas[0]!];
    expect(transcricaoDaConsulta(soDaSegunda, { ...primeira, outras })).toBeNull();
  });

  it("consulta da semana passada: só a pasta daquele dia, nunca a de hoje", () => {
    const antiga = alvo("cons-v", "2026-11-29T12:00:00.000Z", "2026-11-29T12:50:00.000Z");
    const lista = [
      linha({ id: "tx-hoje", consulta: "2026-12-06_1", created_at: "2026-12-06T12:56:00.000Z" }),
      linha({ id: "tx-velha", consulta: "2026-11-29_1", created_at: "2026-11-29T12:58:00.000Z" }),
    ];
    expect(transcricaoDaConsulta(lista, antiga)?.id).toBe("tx-velha");
    expect(transcricaoDaConsulta([lista[0]!], antiga)).toBeNull();
  });

  it("envio manual depois de uma que falhou: a primeira que não falhou", () => {
    const lista = [
      linha({ id: "tx-manual", consulta: "2026-12-06_1", created_at: "2026-12-06T18:00:00.000Z" }),
      linha({ id: "tx-falhou", consulta: "2026-12-06_1", status: "failed", created_at: "2026-12-06T12:56:00.000Z" }),
    ];
    expect(transcricaoDaConsulta(lista, primeira)?.id).toBe("tx-manual");
    // Reenvio de uma que já estava pronta não troca a escolhida.
    const comPronta = [lista[0]!, linha({ id: "tx-pronta", created_at: "2026-12-06T12:57:00.000Z" })];
    expect(transcricaoDaConsulta(comPronta, primeira)?.id).toBe("tx-pronta");
    // Todas falharam: a mais nova.
    const todas = [linha({ id: "f2", status: "failed", created_at: "2026-12-06T13:30:00.000Z" }), linha({ id: "f1", status: "failed", created_at: "2026-12-06T12:56:00.000Z" })];
    expect(transcricaoDaConsulta(todas, primeira)?.id).toBe("f2");
  });

  it("outro paciente, sem pasta ou antes do encerramento não contam", () => {
    const lista = [
      linha({ id: "tx-outro", patient_slug: "outro", created_at: "2026-12-06T12:56:00.000Z" }),
      linha({ id: "tx-sem", consulta: null, created_at: "2026-12-06T12:56:00.000Z" }),
      linha({ id: "tx-antes", created_at: "2026-12-06T12:40:00.000Z" }),
    ];
    expect(transcricaoDaConsulta(lista, primeira)).toBeNull();
  });

  it("dia da pasta é o da abertura no fuso (23h em São Paulo ainda é o mesmo dia)", () => {
    const noite = alvo("cons-n", "2026-12-07T02:00:00.000Z", "2026-12-07T02:40:00.000Z");
    expect(transcricaoDaConsulta([linha({ id: "tx-n", consulta: "2026-12-06_3", created_at: "2026-12-07T02:45:00.000Z" })], noite)?.id).toBe("tx-n");
  });
});

describe("preparo e hoje com a transcrição certa", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-06T16:00:00.000Z"));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const job = (over: Partial<LinhaWtm> & { id: string }): LinhaWtm => ({
    patient_slug: SLUG,
    consulta: "2026-12-06_1",
    status: "completed",
    created_at: "2026-12-06T12:56:00.000Z",
    completed_at: "2026-12-06T13:10:00.000Z",
    ...over,
  });

  it("hoje: duas consultas do mesmo paciente, cada uma com o seu andamento", async () => {
    const f = criarEnv();
    f.AGENDA.listAppointments.mockResolvedValue([
      consulta({ id: "cons-aaaa01", starts_at: "2026-12-06T12:00:00.000Z", session_opened_at: "2026-12-06T12:00:00.000Z", session_closed_at: "2026-12-06T12:50:00.000Z" }),
      consulta({ id: "cons-bbbb02", starts_at: "2026-12-06T14:00:00.000Z", session_opened_at: "2026-12-06T14:00:00.000Z", session_closed_at: "2026-12-06T14:50:00.000Z" }),
    ]);
    // A da primeira só ficou pronta depois que a segunda encerrou; a da segunda ainda transcreve.
    f.wtm.transcricoes = [
      job({ id: "tx-b", consulta: "2026-12-06_2", status: "transcribing", created_at: "2026-12-06T14:56:00.000Z", completed_at: null }),
      job({ id: "tx-a", consulta: "2026-12-06_1", created_at: "2026-12-06T12:56:00.000Z" }),
    ];
    f.WSM.listRuns.mockResolvedValue([{ runId: "wsm_a", status: "complete", sourceKey: "2026-12-06_1/wtm/transcricao.txt", createdAt: "x" }]);
    const h = await nucleo.hoje(f.env);
    const porId = new Map(h.consultas.map((c) => [c.id, c]));
    expect(porId.get("cons-aaaa01")?.fase).toBe("pronta");
    expect(porId.get("cons-bbbb02")?.fase).toBe("preparo");
  });

  it("consulta da semana passada fora das 20 mais recentes: busca mais e acha", async () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValue(
      consulta({ starts_at: "2026-11-29T12:00:00.000Z", session_opened_at: "2026-11-29T12:00:00.000Z", session_closed_at: "2026-11-29T12:50:00.000Z" }),
    );
    const recentes = Array.from({ length: LIMITE_TRANSCRICOES }, (_, i) =>
      job({ id: `tx-r${i}`, consulta: `2026-12-0${(i % 5) + 1}_1`, created_at: `2026-12-0${(i % 5) + 1}T13:${String(i).padStart(2, "0")}:00.000Z` }),
    );
    f.wtm.transcricoes = [...recentes, job({ id: "tx-velha", consulta: "2026-11-29_1", created_at: "2026-11-29T12:58:00.000Z" })];
    f.WSM.listRuns.mockResolvedValue([{ runId: "wsm_v", status: "complete", sourceKey: "2026-11-29_1/wtm/transcricao.txt", createdAt: "x" }]);
    expect(await nucleo.preparo(f.env, "cons-000001")).toMatchObject({ transcricao: "pronta", documentos: "prontos" });
    const limites = f.WTM_HTTP.fetch.mock.calls.map(([u]) => new URL(String(u)).searchParams.get("limit")).filter(Boolean);
    expect(limites).toEqual(["20", "200"]);
  });

  it("antiga e nem a busca maior tem certeza: aguardando com aviso, nunca falhou", async () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValue(
      consulta({ starts_at: "2026-11-29T12:00:00.000Z", session_opened_at: "2026-11-29T12:00:00.000Z", session_closed_at: "2026-11-29T12:50:00.000Z" }),
    );
    f.wtm.transcricoes = Array.from({ length: 250 }, (_, i) => job({ id: `tx-${i}`, consulta: "2026-12-05_1", created_at: "2026-12-05T13:00:00.000Z" }));
    const p = await nucleo.preparo(f.env, "cons-000001");
    expect(p.transcricao).toBe("aguardando");
    expect(p.documentos).toBe("aguardando");
    expect(p.aviso).toMatch(/Enviar gravação/);
  });
});
