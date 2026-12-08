import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentesFalsos, consulta, criarEnv, md5NoNode } from "./nucleo-falsos";

const ag = vi.hoisted(() => ({ ambi: null as unknown, sala: null as unknown, ambiFalha: false, salaFalha: false }));
vi.mock("../src/agentes/acesso", () => ({
  ambi: vi.fn(async () => {
    if (ag.ambiFalha) throw new Error("ambi fora");
    return ag.ambi;
  }),
  sala: vi.fn(async () => {
    if (ag.salaFalha) throw new Error("sala fora");
    return ag.sala;
  }),
}));
const rtk = vi.hoisted(() => ({ presetExiste: vi.fn(), adicionarParticipante: vi.fn() }));
vi.mock("../src/rtk", () => rtk);

import { diaNoFuso, horaNoFuso, intervaloDoDia } from "../src/nucleo/datas";
import * as nucleo from "../src/nucleo/consultas";
import { faseAntesDoFim, iniciais } from "../src/nucleo/consultas";
import { Falha } from "../src/nucleo/falha";

// 06/12/2026 11:00 em São Paulo.
const AGORA = new Date("2026-12-06T14:00:00.000Z");
let agentes: ReturnType<typeof agentesFalsos>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(AGORA);
  md5NoNode();
  agentes = agentesFalsos();
  ag.ambi = agentes.ambiAgente;
  ag.sala = agentes.salaAgente;
  ag.ambiFalha = false;
  ag.salaFalha = false;
  rtk.presetExiste.mockReset();
  rtk.adicionarParticipante.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function falhaDe(p: Promise<unknown>): Promise<Falha> {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(Falha);
    return e as Falha;
  }
  throw new Error("esperava Falha");
}

describe("datas em São Paulo", () => {
  it("hora e dia no fuso", () => {
    expect(horaNoFuso("2026-12-06T13:30:00.000Z", "America/Sao_Paulo")).toBe("10:30");
    expect(horaNoFuso("2026-12-07T02:59:00.000Z", "America/Sao_Paulo")).toBe("23:59");
    expect(diaNoFuso("2026-12-07T02:59:00.000Z", "America/Sao_Paulo")).toBe("2026-12-06");
    expect(horaNoFuso("não é data", "America/Sao_Paulo")).toBe("");
  });

  it("intervalo do dia vai da meia-noite à meia-noite", () => {
    expect(intervaloDoDia(new Date("2026-12-07T02:30:00.000Z"), "America/Sao_Paulo")).toEqual({
      dia: "2026-12-06",
      de: "2026-12-06T03:00:00.000Z",
      ate: "2026-12-07T03:00:00.000Z",
    });
  });
});

describe("fase e situação antes do fim", () => {
  const agora = AGORA.getTime();
  it("agendada: agora, mais tarde, passou do horário", () => {
    expect(faseAntesDoFim(consulta({ starts_at: "2026-12-06T14:25:00.000Z" }), agora)).toEqual({ fase: "agendada", situacao: "Agora" });
    expect(faseAntesDoFim(consulta({ starts_at: "2026-12-06T13:35:00.000Z" }), agora)).toEqual({ fase: "agendada", situacao: "Agora" });
    expect(faseAntesDoFim(consulta({ starts_at: "2026-12-06T16:00:00.000Z" }), agora)).toEqual({ fase: "agendada", situacao: "Mais tarde" });
    expect(faseAntesDoFim(consulta({ starts_at: "2026-12-06T12:00:00.000Z" }), agora).situacao).toBe("Passou do horário");
    expect(faseAntesDoFim(consulta({ status: "no_show" }), agora).situacao).toBe("Não realizada");
  });

  it("aberta, gravando (presencial) e sala (online)", () => {
    const aberta = { session_opened_at: "2026-12-06T13:58:00.000Z" };
    expect(faseAntesDoFim(consulta(aberta), agora).fase).toBe("aberta");
    expect(faseAntesDoFim(consulta({ ...aberta, rtk_session_id: "sess-1", modality: "presencial" }), agora).fase).toBe("gravando");
    expect(faseAntesDoFim(consulta({ ...aberta, rtk_session_id: "sess-1", modality: "online" }), agora).fase).toBe("sala");
  });

  it("iniciais", () => {
    expect(iniciais("Maria Aparecida de Souza")).toBe("MS");
    expect(iniciais("joão")).toBe("JO");
    expect(iniciais("")).toBe("?");
  });
});

describe("hoje", () => {
  it("lista as consultas do dia com fase, hora, modalidade e situação", async () => {
    const f = criarEnv();
    f.AGENDA.listAppointments.mockResolvedValue([
      consulta({ id: "cons-tarde1", starts_at: "2026-12-06T19:00:00.000Z", user_id: "user-b" }),
      consulta({ id: "cons-cancel", status: "cancelled" }),
      consulta({ id: "cons-ontem1", starts_at: "2026-12-06T02:00:00.000Z" }),
      consulta({
        id: "cons-pronta",
        starts_at: "2026-12-06T11:00:00.000Z",
        modality: "presencial",
        session_opened_at: "2026-12-06T11:00:00.000Z",
        session_closed_at: "2026-12-06T11:50:00.000Z",
      }),
      consulta({ id: "cons-agora1", starts_at: "2026-12-06T14:10:00.000Z", user_id: "user-c", join_url: null }),
    ]);
    f.CLIENTES.get.mockImplementation(async (u: string) => ({ user_id: u, slug: `pac-${u}`, nome: `Nome ${u}`, email: "", whatsapp: "", meeting_id: null }));
    f.wtm.transcricoes = [
      { id: "tx-1", patient_slug: "pac-user-000001", consulta: "2026-12-06_1", status: "completed", wsm_run_id: "wsm_a", created_at: "2026-12-06T11:55:00.000Z", completed_at: "2026-12-06T12:00:00.000Z" },
    ];
    f.WSM.status.mockResolvedValue({ runId: "wsm_a", patientId: "pac-user-000001", status: "complete", error: null });

    const h = await nucleo.hoje(f.env);
    expect(h.dia).toBe("2026-12-06");
    expect(h.avisos).toEqual([]);
    expect(h.consultas.map((c) => c.id)).toEqual(["cons-pronta", "cons-agora1", "cons-tarde1"]);
    const [pronta, agora, tarde] = h.consultas;
    expect(pronta).toMatchObject({ fase: "pronta", situacao: "Documentos prontos", hora: "08:00", modalidade: "presencial", slug: "pac-user-000001" });
    expect(agora).toMatchObject({ fase: "agendada", situacao: "Agora", hora: "11:10", modalidade: "online", linkPaciente: null, iniciais: "MS" });
    expect(tarde).toMatchObject({ situacao: "Mais tarde", linkPaciente: "https://tele.exemplo/sala/meet-000001" });
    expect(f.AGENDA.listAppointments).toHaveBeenCalledWith({ from: "2026-12-06T03:00:00.000Z", to: "2026-12-07T03:00:00.000Z" });
    // Só a consulta encerrada pede transcrições; a lista não pede documentos.
    expect(f.WTM_HTTP.fetch).toHaveBeenCalledTimes(1);
    expect(f.WSM.start).not.toHaveBeenCalled();
  });

  it("encerradas: transcrevendo e escrevendo, uma leitura por paciente", async () => {
    const f = criarEnv();
    const fechada = { session_opened_at: "2026-12-06T11:00:00.000Z", session_closed_at: "2026-12-06T12:00:00.000Z" };
    f.AGENDA.listAppointments.mockResolvedValue([
      consulta({ id: "cons-trans1", starts_at: "2026-12-06T11:00:00.000Z", ...fechada }),
      consulta({ id: "cons-escre1", starts_at: "2026-12-06T12:00:00.000Z", user_id: "user-2", session_opened_at: "2026-12-06T12:00:00.000Z", session_closed_at: "2026-12-06T13:00:00.000Z" }),
    ]);
    f.CLIENTES.get.mockImplementation(async (u: string) => ({ user_id: u, slug: u === "user-2" ? "pac-dois" : "pac-um", nome: "X", email: "", whatsapp: "", meeting_id: null }));
    f.wtm.transcricoes = [
      { id: "tx-1", patient_slug: "pac-um", consulta: "2026-12-06_1", status: "transcribing", created_at: "2026-12-06T12:05:00.000Z" },
      { id: "tx-2", patient_slug: "pac-dois", consulta: "2026-12-06_1", status: "completed", created_at: "2026-12-06T13:05:00.000Z", completed_at: "2026-12-06T13:20:00.000Z" },
    ];
    const h = await nucleo.hoje(f.env);
    expect(h.consultas.map((c) => [c.fase, c.situacao])).toEqual([
      ["preparo", "Transcrevendo"],
      ["preparo", "Escrevendo os documentos"],
    ]);
    expect(f.WTM_HTTP.fetch).toHaveBeenCalledTimes(2);
    expect(f.WSM.start).not.toHaveBeenCalled();
  });

  it("cadastro fora do ar: encerrada não vira falha", async () => {
    const f = criarEnv();
    f.AGENDA.listAppointments.mockResolvedValue([consulta({ session_opened_at: "2026-12-06T11:00:00.000Z", session_closed_at: "2026-12-06T12:00:00.000Z" })]);
    f.CLIENTES.get.mockRejectedValue(new Error("fora"));
    const h = await nucleo.hoje(f.env);
    expect(h.consultas[0]).toMatchObject({ fase: "preparo", situacao: "Encerrada", pacienteNome: "Maria Aparecida Souza" });
    expect(h.avisos).toEqual(["O cadastro dos pacientes não respondeu; alguns nomes podem faltar."]);
  });

  it("agenda fora do ar: lista vazia com aviso", async () => {
    const f = criarEnv();
    f.AGENDA.listAppointments.mockRejectedValue(new Error("fora"));
    const h = await nucleo.hoje(f.env);
    expect(h.consultas).toEqual([]);
    expect(h.avisos).toEqual(["A agenda não respondeu. Tente de novo em instantes."]);
  });

  it("transcrição fora do ar: mostra a consulta como encerrada e avisa", async () => {
    const f = criarEnv();
    f.AGENDA.listAppointments.mockResolvedValue([consulta({ session_opened_at: "2026-12-06T11:00:00.000Z", session_closed_at: "2026-12-06T12:00:00.000Z" })]);
    f.wtm.falhar = true;
    const h = await nucleo.hoje(f.env);
    expect(h.consultas[0]).toMatchObject({ fase: "preparo", situacao: "Encerrada" });
    expect(h.avisos).toHaveLength(1);
    expect(h.avisos[0]).not.toMatch(/wtm|wsm|worker|job/i);
  });
});

describe("liberar", () => {
  it("pelo horário: abre na agenda, configura a sala e diz se já estava liberada", async () => {
    const f = criarEnv();
    const r = await nucleo.liberar(f.env, { consultaId: "cons-000001" });
    expect(f.AGENDA.abrirConsulta).toHaveBeenCalledWith({ appointmentId: "cons-000001" });
    expect(f.TELE.configurarSala).toHaveBeenCalledWith("meet-000001");
    expect(r.jaEstava).toBe(false);
    expect(r.consulta.fase).toBe("aberta");
    f.AGENDA.getAppointment.mockResolvedValueOnce(consulta({ session_opened_at: "2026-12-06T13:55:00.000Z" }));
    expect((await nucleo.liberar(f.env, { consultaId: "cons-000001" })).jaEstava).toBe(true);
  });

  it("horário sem paciente: liga ao paciente pedido, ou abre numa sala avulsa", async () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValue(consulta({ user_id: null, meeting_id: null }));
    await nucleo.liberar(f.env, { consultaId: "cons-000001", slug: "joana" });
    expect(f.CLIENTES.porSlug).toHaveBeenCalledWith("joana");
    expect(f.AGENDA.abrirConsulta).toHaveBeenLastCalledWith({ appointmentId: "cons-000001", userId: "user-x" });
    await nucleo.liberar(f.env, { consultaId: "cons-000001" });
    expect(f.TELE.createInternalMeeting).toHaveBeenCalledTimes(1);
    expect(f.AGENDA.abrirConsulta).toHaveBeenLastCalledWith({
      appointmentId: "cons-000001",
      meetingId: "avulsa-000001",
      joinUrl: "https://tele.exemplo/sala/avulsa-000001",
    });
  });

  it("só pelo paciente: usa o horário de hoje dele; sem horário, cria consulta sem horário", async () => {
    const f = criarEnv();
    f.AGENDA.listAppointments.mockResolvedValueOnce([consulta({ id: "cons-hoje-1", user_id: "user-000001" })]);
    await nucleo.liberar(f.env, { userId: "user-000001" });
    expect(f.AGENDA.abrirConsulta).toHaveBeenLastCalledWith({ appointmentId: "cons-hoje-1" });
    f.AGENDA.listAppointments.mockResolvedValueOnce([consulta({ id: "cons-velha", user_id: "user-000001", session_closed_at: "2026-12-06T12:00:00.000Z" })]);
    await nucleo.liberar(f.env, { userId: "user-000001" });
    expect(f.AGENDA.abrirConsulta).toHaveBeenLastCalledWith({ userId: "user-000001" });
  });

  it("sem alvo, cancelada e paciente de outro horário", async () => {
    const f = criarEnv();
    expect((await falhaDe(nucleo.liberar(f.env, {}))).status).toBe(400);
    f.AGENDA.abrirConsulta.mockRejectedValueOnce(new Error("consulta cancelada"));
    expect((await falhaDe(nucleo.liberar(f.env, { consultaId: "cons-000001" }))).status).toBe(409);
    f.AGENDA.abrirConsulta.mockRejectedValueOnce(new Error("consulta de outro paciente"));
    expect((await falhaDe(nucleo.liberar(f.env, { consultaId: "cons-000001", userId: "user-999999" }))).message).toBe("Este horário é de outro paciente.");
  });
});

describe("gravar quando o paciente entra", () => {
  it("consulta liberada: liga a gravação e guarda a sessão; não liberada: nada", async () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValueOnce(consulta({ session_opened_at: "2026-12-06T13:55:00.000Z" }));
    expect(await nucleo.gravarAoEntrar(f.env, "cons-000001", "sess-000001")).toEqual({ gravando: true });
    expect(f.TELE.iniciarGravacao).toHaveBeenCalledWith("meet-000001");
    expect(f.AGENDA.registrarSessao).toHaveBeenCalledWith("cons-000001", { rtkSessionId: "sess-000001", recordingId: "rec-000001" });
    expect(await nucleo.gravarAoEntrar(f.env, "cons-000001", "sess-000001")).toEqual({ gravando: false });
    expect(f.TELE.iniciarGravacao).toHaveBeenCalledTimes(1);
  });
});

describe("entrar (médico)", () => {
  // entrar só serve para consulta já liberada pelo agente.
  const envAberto = () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValue(consulta({ session_opened_at: "2026-12-06T13:55:00.000Z" }));
    return f;
  };
  it("vídeo com o preset de vídeo: participante host-video-*, com o próximo pedaço da cópia", async () => {
    const f = envAberto();
    await f.COPIA.put("ambiance-copia/cons-000001/1.webm", new Uint8Array([1]));
    await f.COPIA.put("ambiance-copia/cons-000001/2.webm", new Uint8Array([2]));
    await f.COPIA.put("ambiance-copia/outra-cons/9.webm", new Uint8Array([3]));
    rtk.presetExiste.mockResolvedValue(true);
    rtk.adicionarParticipante.mockResolvedValue({ id: "part-v", token: "token-video" });
    const e = await nucleo.entrar(f.env, "cons-000001", "video");
    expect(f.AGENDA.abrirConsulta).not.toHaveBeenCalled();
    expect(rtk.presetExiste).toHaveBeenCalledWith(f.env, "Ambiance_video");
    const [, meetingId, p] = rtk.adicionarParticipante.mock.calls[0]!;
    expect(meetingId).toBe("meet-000001");
    expect(p).toMatchObject({ nome: "Dr. Gustavo Mendes e Silva", preset: "Ambiance_video" });
    expect(p.customId).toMatch(/^host-video-[0-9a-f]{8}$/);
    expect(e).toMatchObject({ modo: "video", meetingId: "meet-000001", authToken: "token-video", somenteAudio: false, proximoPedaco: 3, copiaMinutos: 5 });
    expect(e.consulta.fase).toBe("aberta");
    expect(f.TELE.entrarComoMedico).not.toHaveBeenCalled();
  });

  it("vídeo sem o preset ou com falha: entra como médico", async () => {
    const f = envAberto();
    rtk.presetExiste.mockResolvedValueOnce(false);
    expect(await nucleo.entrar(f.env, "cons-000001", "video")).toMatchObject({ authToken: "token-medico", somenteAudio: false });
    expect(rtk.adicionarParticipante).not.toHaveBeenCalled();
    rtk.presetExiste.mockResolvedValueOnce(true);
    rtk.adicionarParticipante.mockRejectedValueOnce(new Error("rtk indisponível"));
    expect((await nucleo.entrar(f.env, "cons-000001", "video")).authToken).toBe("token-medico");
    expect(f.TELE.entrarComoMedico).toHaveBeenCalledTimes(2);
  });

  it("ambiente com o preset Voice: participante host-voz-*", async () => {
    const f = envAberto();
    rtk.presetExiste.mockResolvedValue(true);
    rtk.adicionarParticipante.mockResolvedValue({ id: "part-1", token: "token-voz" });
    const e = await nucleo.entrar(f.env, "cons-000001", "ambiente");
    expect(rtk.presetExiste).toHaveBeenCalledWith(f.env, "Ambiance_voz");
    const [, meetingId, p] = rtk.adicionarParticipante.mock.calls[0]!;
    expect(meetingId).toBe("meet-000001");
    expect(p).toMatchObject({ nome: "Dr. Gustavo Mendes e Silva", preset: "Ambiance_voz" });
    expect(p.customId).toMatch(/^host-voz-[0-9a-f]{8}$/);
    expect(e).toMatchObject({ authToken: "token-voz", somenteAudio: true, proximoPedaco: 1 });
    expect(f.TELE.entrarComoMedico).not.toHaveBeenCalled();
  });

  it("ambiente sem o preset: entra como médico, só com microfone", async () => {
    const f = envAberto();
    rtk.presetExiste.mockResolvedValue(false);
    const e = await nucleo.entrar(f.env, "cons-000001", "ambiente");
    expect(rtk.adicionarParticipante).not.toHaveBeenCalled();
    expect(e).toMatchObject({ authToken: "token-medico", somenteAudio: true });
  });

  it("ambiente com falha da sala Voice: cai para a entrada de sempre", async () => {
    const f = envAberto();
    rtk.presetExiste.mockResolvedValue(true);
    rtk.adicionarParticipante.mockRejectedValue(new Error("rtk indisponível"));
    const e = await nucleo.entrar(f.env, "cons-000001", "ambiente");
    expect(e).toMatchObject({ authToken: "token-medico", somenteAudio: true });
    expect(f.TELE.entrarComoMedico).toHaveBeenCalledWith("meet-000001");
  });

  it("consulta não liberada e sala que não abre", async () => {
    const f = envAberto();
    rtk.presetExiste.mockResolvedValue(false);
    f.AGENDA.getAppointment.mockResolvedValueOnce(consulta());
    const nl = await falhaDe(nucleo.entrar(f.env, "cons-000001", "video"));
    expect(nl.status).toBe(409);
    expect(nl.codigo).toBe("nao_liberada");
    f.TELE.entrarComoMedico.mockRejectedValueOnce(new Error("api"));
    const falha = await falhaDe(nucleo.entrar(f.env, "cons-000001", "video"));
    expect(falha.status).toBe(502);
    expect(falha.message).toBe("A sala não abriu. Tente de novo em instantes.");
  });
});

describe("cópia de segurança", () => {
  const abertaAgora = () => consulta({ session_opened_at: "2026-12-06T13:58:00.000Z" });

  it("guarda novo, aceita repetido, recusa outro conteúdo com o próximo número", async () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValue(abertaAgora());
    const a = new Uint8Array([1, 2, 3]).buffer;
    expect(await nucleo.guardarPedaco(f.env, "cons-000001", 1, a)).toEqual({ ok: true, numero: 1 });
    expect(f.COPIA.objetos.has("ambiance-copia/cons-000001/1.webm")).toBe(true);
    expect(await nucleo.guardarPedaco(f.env, "cons-000001", 1, new Uint8Array([1, 2, 3]).buffer)).toEqual({ ok: true, numero: 1, repetido: true });
    await f.COPIA.put("ambiance-copia/cons-000001/4.webm", new Uint8Array([9]));
    const falha = await falhaDe(nucleo.guardarPedaco(f.env, "cons-000001", 1, new Uint8Array([7]).buffer));
    expect(falha.status).toBe(409);
    expect(falha.codigo).toBe("pedaco_existe");
    expect(falha.extra).toEqual({ proximo: 5 });
    // Não gravou por cima.
    expect([...f.COPIA.objetos.get("ambiance-copia/cons-000001/1.webm")!.dados]).toEqual([1, 2, 3]);
  });

  it("recusa pedaço vazio", async () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValue(abertaAgora());
    expect((await falhaDe(nucleo.guardarPedaco(f.env, "cons-000001", 1, new ArrayBuffer(0)))).status).toBe(400);
  });

  it("exige consulta existente e aberta", async () => {
    const f = criarEnv();
    const a = new Uint8Array([1]).buffer;
    f.AGENDA.getAppointment.mockResolvedValueOnce(null);
    expect((await falhaDe(nucleo.guardarPedaco(f.env, "cons-000001", 1, a))).status).toBe(404);
    f.AGENDA.getAppointment.mockResolvedValueOnce(consulta());
    const naoAberta = await falhaDe(nucleo.guardarPedaco(f.env, "cons-000001", 1, a));
    expect([naoAberta.status, naoAberta.codigo]).toEqual([409, "consulta_nao_aberta"]);
    f.AGENDA.getAppointment.mockResolvedValueOnce(consulta({ session_opened_at: "2026-12-06T13:00:00.000Z", session_closed_at: "2026-12-06T13:50:00.000Z" }));
    const encerrada = await falhaDe(nucleo.guardarPedaco(f.env, "cons-000001", 1, a));
    expect([encerrada.status, encerrada.codigo]).toEqual([409, "consulta_encerrada"]);
    expect(f.COPIA.objetos.size).toBe(0);
  });

  it("número do pedaço até 2000", async () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValue(abertaAgora());
    const a = new Uint8Array([1]).buffer;
    expect(await nucleo.guardarPedaco(f.env, "cons-000001", 2000, a)).toEqual({ ok: true, numero: 2000 });
    expect((await falhaDe(nucleo.guardarPedaco(f.env, "cons-000001", 2001, a))).status).toBe(400);
    expect(f.AGENDA.getAppointment).toHaveBeenCalledTimes(1);
  });

  it("dois envios ao mesmo tempo: o put condicional não grava por cima", async () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValue(abertaAgora());
    // Outro envio grava o mesmo número entre a conferência e o put.
    f.COPIA.antesDoPut = async (chave) => {
      f.COPIA.antesDoPut = undefined;
      await f.COPIA.put(chave, new Uint8Array([5, 5]));
    };
    const falha = await falhaDe(nucleo.guardarPedaco(f.env, "cons-000001", 1, new Uint8Array([7]).buffer));
    expect([falha.status, falha.codigo, falha.extra]).toEqual([409, "pedaco_existe", { proximo: 2 }]);
    expect([...f.COPIA.objetos.get("ambiance-copia/cons-000001/1.webm")!.dados]).toEqual([5, 5]);
    // Mesmo conteúdo chegando no meio: repetido, sem erro.
    f.COPIA.antesDoPut = async (chave) => {
      f.COPIA.antesDoPut = undefined;
      await f.COPIA.put(chave, new Uint8Array([8]));
    };
    expect(await nucleo.guardarPedaco(f.env, "cons-000001", 2, new Uint8Array([8]).buffer)).toEqual({ ok: true, numero: 2, repetido: true });
  });
});

describe("sessão", () => {
  const aberta = consulta({ session_opened_at: "2026-12-06T13:58:00.000Z" });

  it("liga a gravação e guarda a sessão na agenda", async () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValue(aberta);
    expect(await nucleo.registrarSessao(f.env, "cons-000001", "sess-000001")).toEqual({ gravando: true });
    expect(f.TELE.iniciarGravacao).toHaveBeenCalledWith("meet-000001");
    expect(f.AGENDA.registrarSessao).toHaveBeenCalledWith("cons-000001", { rtkSessionId: "sess-000001", recordingId: "rec-000001" });
    expect(agentes.salaAgente.ligar).not.toHaveBeenCalled();
  });

  it("gravação na nuvem falhou: segue sem ela", async () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValue(aberta);
    f.TELE.iniciarGravacao.mockRejectedValue(new Error("400"));
    expect(await nucleo.registrarSessao(f.env, "cons-000001", "sess-000001")).toEqual({ gravando: false });
    expect(f.AGENDA.registrarSessao).toHaveBeenCalledWith("cons-000001", { rtkSessionId: "sess-000001" });
  });

  it("com os agentes ligados, liga o SalaAgent sem derrubar a resposta", async () => {
    const f = criarEnv({ TRANSCRICAO_AGENTES: "ligada" });
    f.AGENDA.getAppointment.mockResolvedValue(aberta);
    expect(await nucleo.registrarSessao(f.env, "cons-000001", "sess-000001")).toEqual({ gravando: true });
    expect(agentes.salaAgente.ligar).toHaveBeenCalledWith({
      meetingId: "meet-000001",
      consultaId: "cons-000001",
      slug: "maria-aparecida-souza",
      pacienteNome: "Maria Aparecida Souza",
    });
    ag.salaFalha = true;
    expect(await nucleo.registrarSessao(f.env, "cons-000001", "sess-000001")).toEqual({ gravando: true });
  });

  it("consulta encerrada ou fechada não registra", async () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValue(consulta());
    expect((await falhaDe(nucleo.registrarSessao(f.env, "cons-000001", "sess-000001"))).status).toBe(409);
    f.AGENDA.getAppointment.mockResolvedValue(consulta({ session_opened_at: "x", session_closed_at: "y" }));
    expect((await falhaDe(nucleo.registrarSessao(f.env, "cons-000001", "sess-000001"))).status).toBe(409);
    f.AGENDA.getAppointment.mockResolvedValue(null);
    expect((await falhaDe(nucleo.registrarSessao(f.env, "cons-000001", "sess-000001"))).status).toBe(404);
  });
});

describe("encerrar", () => {
  it("tudo certo", async () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValue(consulta({ recording_id: "rec-9" }));
    expect(await nucleo.encerrar(f.env, "cons-000001")).toEqual({ ok: true });
    expect(f.TELE.encerrarSessao).toHaveBeenCalledWith("meet-000001", "rec-9");
    expect(f.AGENDA.encerrarConsulta).toHaveBeenCalledWith("cons-000001");
    expect(f.CLIENTES.sessaoEncerrada).toHaveBeenCalledWith({ appointmentId: "cons-000001" });
    expect(agentes.ambiAgente.acompanhar).toHaveBeenCalledWith("cons-000001");
    expect(agentes.salaAgente.desligar).not.toHaveBeenCalled();
  });

  it("sala falhou vira aviso; agentes falhando não derrubam", async () => {
    const f = criarEnv({ TRANSCRICAO_AGENTES: "ligada" });
    f.TELE.encerrarSessao.mockRejectedValue(new Error("kick-all 500"));
    ag.ambiFalha = true;
    agentes.salaAgente.desligar.mockRejectedValue(new Error("ws"));
    const r = await nucleo.encerrar(f.env, "cons-000001");
    expect(r.ok).toBe(true);
    expect(r.aviso).toBe("A sala não confirmou o fim da gravação. Os documentos seguem pelo caminho de sempre.");
    expect(f.CLIENTES.sessaoEncerrada).toHaveBeenCalled();
    expect(agentes.salaAgente.desligar).toHaveBeenCalled();
  });

  it("agenda ou cadastro falhando: os agentes saem da sala mesmo assim", async () => {
    const f = criarEnv({ TRANSCRICAO_AGENTES: "ligada" });
    f.AGENDA.encerrarConsulta.mockRejectedValueOnce(new Error("d1"));
    expect((await falhaDe(nucleo.encerrar(f.env, "cons-000001"))).status).toBe(502);
    expect(agentes.salaAgente.desligar).toHaveBeenCalledTimes(1);
    f.CLIENTES.sessaoEncerrada.mockRejectedValueOnce(new Error("workflow"));
    expect((await falhaDe(nucleo.encerrar(f.env, "cons-000001"))).status).toBe(502);
    expect(agentes.salaAgente.desligar).toHaveBeenCalledTimes(2);
    // Desligar falhando não troca o erro que vai para a tela.
    agentes.salaAgente.desligar.mockRejectedValueOnce(new Error("ws"));
    f.AGENDA.encerrarConsulta.mockRejectedValueOnce(new Error("d1"));
    expect((await falhaDe(nucleo.encerrar(f.env, "cons-000001"))).message).toBe("A agenda não encerrou a consulta. Toque em Encerrar consulta de novo.");
  });

  it("agenda ou início da transcrição falhando: pede para tentar de novo", async () => {
    const f = criarEnv();
    f.AGENDA.encerrarConsulta.mockRejectedValueOnce(new Error("d1"));
    const a = await falhaDe(nucleo.encerrar(f.env, "cons-000001"));
    expect(a.status).toBe(502);
    expect(f.CLIENTES.sessaoEncerrada).not.toHaveBeenCalled();
    f.CLIENTES.sessaoEncerrada.mockRejectedValueOnce(new Error("workflow"));
    const b = await falhaDe(nucleo.encerrar(f.env, "cons-000001"));
    expect(b.message).toMatch(/Encerrar consulta de novo/);
  });
});

describe("gravandoDesde", () => {
  it("só gravando ou na sala, a partir da abertura", async () => {
    const f = criarEnv();
    const aberta = { session_opened_at: "2026-12-06T13:58:00.000Z" };
    f.AGENDA.getAppointment.mockResolvedValue(consulta({ ...aberta, rtk_session_id: "sess-1", modality: "presencial" }));
    expect(await nucleo.resumoDe(f.env, "cons-000001")).toMatchObject({ fase: "gravando", gravandoDesde: "2026-12-06T13:58:00.000Z" });
    f.AGENDA.getAppointment.mockResolvedValue(consulta({ ...aberta, rtk_session_id: "sess-1" }));
    expect(await nucleo.resumoDe(f.env, "cons-000001")).toMatchObject({ fase: "sala", gravandoDesde: "2026-12-06T13:58:00.000Z" });
    f.AGENDA.getAppointment.mockResolvedValue(consulta(aberta));
    expect(await nucleo.resumoDe(f.env, "cons-000001")).not.toHaveProperty("gravandoDesde");
  });
});

describe("resumo, link, pacientes e nova consulta", () => {
  it("resumo 404", async () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValue(null);
    expect((await falhaDe(nucleo.resumoDe(f.env, "cons-000001"))).status).toBe(404);
  });

  it("slug pela sala quando a consulta não tem user_id", async () => {
    const f = criarEnv();
    f.AGENDA.getAppointment.mockResolvedValue(consulta({ user_id: null }));
    f.CLIENTES.byMeeting.mockResolvedValue({ userId: "user-9", nome: "Ana", slug: "ana" });
    const r = await nucleo.resumoDe(f.env, "cons-000001");
    expect(r).toMatchObject({ slug: "ana", userId: "user-9" });
  });

  it("link: da agenda ou da sala fixa", async () => {
    const f = criarEnv();
    expect(await nucleo.linkPaciente(f.env, "cons-000001")).toEqual({ link: "https://tele.exemplo/sala/meet-000001" });
    f.AGENDA.getAppointment.mockResolvedValue(consulta({ join_url: null }));
    expect(await nucleo.linkPaciente(f.env, "cons-000001")).toEqual({ link: "https://tele.exemplo/sala/fixa" });
  });

  it("busca e nova consulta", async () => {
    const f = criarEnv();
    expect(await nucleo.buscarPacientes(f.env, " maria ")).toEqual([{ slug: "maria-aparecida-souza", nome: "Maria Aparecida Souza", userId: "user-000001" }]);
    expect(f.CLIENTES.search).toHaveBeenCalledWith("maria");
    const r = await nucleo.liberar(f.env, { userId: "user-000001" });
    expect(f.AGENDA.abrirConsulta).toHaveBeenCalledWith({ userId: "user-000001" });
    expect(r.consulta.fase).toBe("aberta");
  });
});
