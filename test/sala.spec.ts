import { describe, expect, it } from "vitest";
import {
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
  type RegrasPapel,
} from "../src/agentes/sala-logica";

const regras: RegrasPapel = { presetsMedico: ["Monochro", "Ambiance_voz"], presetPaciente: "Monochro_patient", pacienteUserId: "u-123456" };

describe("custom id e conexão", () => {
  it("custom id dos agentes nunca é host-* nem o user_id", () => {
    expect(novoCustomId("profissional", new Uint8Array([0, 1, 0xab, 0xff]))).toBe("agente-prof-0001abff");
    expect(novoCustomId("paciente", new Uint8Array([16, 32, 48, 64]))).toBe("agente-pac-10203040");
    expect(novoCustomId("profissional")).toMatch(/^agente-prof-[0-9a-f]{8}$/);
    expect(classificarPapel({ customId: novoCustomId("paciente") }, regras)).toBe("agente");
  });

  it("URL https com assinaturas por agente e connection_id para retomar", () => {
    const u1 = new URL(urlConexao("profissional"));
    expect(u1.origin + u1.pathname).toBe("https://api.realtime.cloudflare.com/agent-ws/v1");
    expect(u1.searchParams.get("subscriptions")).toBe("transcript,participant");
    expect(u1.searchParams.has("connection_id")).toBe(false);
    const u2 = new URL(urlConexao("paciente", "conn_6f1c2a7e"));
    expect(u2.searchParams.get("subscriptions")).toBe("participant");
    expect(u2.searchParams.get("connection_id")).toBe("conn_6f1c2a7e");
  });

  it("pedido no formato da doc", () => {
    expect(JSON.parse(pedido("connection.get", "conexao"))).toEqual({ category: "request", request_id: "conexao", name: "connection.get", data: {} });
  });
});

describe("papel de quem falou", () => {
  it("host-* ou preset do médico → profissional", () => {
    expect(classificarPapel({ customId: "host-gustavo-a1b2c3d4" }, regras)).toBe("profissional");
    expect(classificarPapel({ customId: "host-voz-a1b2c3d4" }, regras)).toBe("profissional");
    expect(classificarPapel({ customId: "x", preset: "Monochro" }, regras)).toBe("profissional");
    expect(classificarPapel({ customId: "x", preset: "Ambiance_voz" }, regras)).toBe("profissional");
  });

  it("user_id do paciente ou preset do paciente → paciente", () => {
    expect(classificarPapel({ customId: "u-123456" }, regras)).toBe("paciente");
    expect(classificarPapel({ customId: "avulso-1", preset: "Monochro_patient" }, regras)).toBe("paciente");
  });

  it("o resto → outro; agentes à parte", () => {
    expect(classificarPapel({ customId: "acompanhante-1", preset: "Outro" }, regras)).toBe("outro");
    expect(classificarPapel({ customId: null }, { ...regras, pacienteUserId: null })).toBe("outro");
    expect(classificarPapel({ customId: "agente-prof-00000000", preset: "Monochro" }, regras)).toBe("agente");
  });

  it("host-* vence o preset do paciente", () => {
    expect(classificarPapel({ customId: "host-x", preset: "Monochro_patient" }, regras)).toBe("profissional");
  });

  it("só pelo custom id: decide quando dá, senão null (precisa do preset)", () => {
    expect(papelSoPeloCustomId("host-a", null)).toBe("profissional");
    expect(papelSoPeloCustomId("u-123456", "u-123456")).toBe("paciente");
    expect(papelSoPeloCustomId("agente-pac-1", null)).toBe("agente");
    expect(papelSoPeloCustomId("avulso", "u-123456")).toBeNull();
    expect(papelSoPeloCustomId(null, null)).toBeNull();
  });
});

describe("lerQuadro", () => {
  const fala = (is_final: boolean, text = "Bom dia.") =>
    JSON.stringify({
      category: "message",
      name: "transcript.received",
      data: {
        text,
        is_final,
        started_at: "2026-09-23T10:00:03.000Z",
        ended_at: "2026-09-23T10:00:05.000Z",
        confidence: 0.94,
        speaker: { peer_id: "peer_7f3a", participant_id: "par_1", custom_participant_id: "host-x-1", display_name: "Dr." },
      },
    });

  it("fala final", () => {
    const q = lerQuadro(fala(true, "  Bom dia.  "));
    expect(q).toEqual({
      tipo: "fala",
      fala: {
        texto: "Bom dia.",
        inicio: "2026-09-23T10:00:03.000Z",
        fim: "2026-09-23T10:00:05.000Z",
        confianca: 0.94,
        falante: { peerId: "peer_7f3a", participantId: "par_1", customId: "host-x-1", nome: "Dr." },
      },
    });
  });

  it("parcial é descartada; final vazia é ignorada", () => {
    expect(lerQuadro(fala(false))).toEqual({ tipo: "parcial" });
    expect(lerQuadro(fala(true, "   "))).toEqual({ tipo: "ignorar" });
  });

  it("sessão", () => {
    expect(lerQuadro(JSON.stringify({ category: "message", name: "session.started", data: { session: { id: "ses_1", meeting_id: "mtg_1" } } }))).toEqual({
      tipo: "sessao_iniciada",
      sessaoId: "ses_1",
    });
    expect(lerQuadro(JSON.stringify({ category: "message", name: "session.ended", data: { session: { id: "ses_1" }, reason: "host_ended_meeting" } }))).toEqual({
      tipo: "sessao_encerrada",
      sessaoId: "ses_1",
      motivo: "host_ended_meeting",
    });
    // Motivo desconhecido ou ausente vale como all_participants_left (events.md).
    expect(lerQuadro(JSON.stringify({ category: "message", name: "session.ended", data: { session: { id: "ses_1" } } }))).toMatchObject({ motivo: "all_participants_left" });
    expect(lerQuadro(JSON.stringify({ category: "message", name: "participant.kick_all", data: {} }))).toEqual({ tipo: "todos_removidos" });
  });

  it("entrada e saída de participante", () => {
    const join = {
      category: "message",
      name: "participant.join",
      data: {
        participant: {
          peer_id: "peer_7f3a",
          participant_id: "par_1",
          meeting_id: "mtg_1",
          custom_participant_id: "u-123456",
          display_name: "Paciente",
          picture_url: null,
          preset_id: "pst_1",
          preset_name: "Monochro_patient",
          waitlisted: false,
        },
      },
    };
    expect(lerQuadro(JSON.stringify(join))).toEqual({
      tipo: "entrou",
      pessoa: { peerId: "peer_7f3a", participantId: "par_1", customId: "u-123456", preset: "Monochro_patient", nome: "Paciente" },
    });
    expect(lerQuadro(JSON.stringify({ category: "message", name: "participant.leave", data: { participant: { peer_id: "peer_7f3a" } } }))).toEqual({
      tipo: "saiu",
      peerId: "peer_7f3a",
    });
  });

  it("resultados: connection.get, ping e erro", () => {
    expect(
      lerQuadro(
        JSON.stringify({ category: "result", request_id: "conexao", name: "connection.get", data: { connection: { id: "conn_6f1c2a7e", subscriptions: ["transcript"] } }, error: null }),
      ),
    ).toEqual({ tipo: "conexao", requestId: "conexao", connectionId: "conn_6f1c2a7e" });
    expect(lerQuadro(JSON.stringify({ category: "result", request_id: "ping-1", name: "connection.ping", data: {}, error: null }))).toEqual({
      tipo: "resultado",
      requestId: "ping-1",
      erro: null,
    });
    expect(lerQuadro(JSON.stringify({ category: "result", request_id: "r1", data: null, error: { code: "NOT_READY" } }))).toEqual({
      tipo: "resultado",
      requestId: "r1",
      erro: "NOT_READY",
    });
  });

  it("lixo, binário e eventos desconhecidos são ignorados", () => {
    expect(lerQuadro("não é json")).toEqual({ tipo: "ignorar" });
    expect(lerQuadro(new ArrayBuffer(4))).toEqual({ tipo: "ignorar" });
    expect(lerQuadro(JSON.stringify([1, 2]))).toEqual({ tipo: "ignorar" });
    expect(lerQuadro(JSON.stringify({ category: "message", name: "chat.message.created", data: {} }))).toEqual({ tipo: "ignorar" });
  });
});

describe("fala: momento e chave", () => {
  const base: FalaFinal = {
    texto: "Bom dia.",
    inicio: "2026-09-23T10:00:03.000Z",
    fim: "2026-09-23T10:00:05.000Z",
    confianca: 0.9,
    falante: { peerId: "p1", participantId: "par_1", customId: "host-1", nome: "Dr." },
  };

  it("momento: fim da fala, senão início, senão agora", () => {
    expect(momentoDaFala(base, 1)).toBe(Date.parse("2026-09-23T10:00:05.000Z"));
    expect(momentoDaFala({ ...base, fim: null }, 1)).toBe(Date.parse("2026-09-23T10:00:03.000Z"));
    expect(momentoDaFala({ ...base, fim: null, inicio: "x" }, 42)).toBe(42);
  });

  it("a mesma fala repetida tem a mesma chave; outra fala, outra chave", () => {
    expect(chaveFala(base)).toBe(chaveFala({ ...base }));
    expect(chaveFala(base)).not.toBe(chaveFala({ ...base, texto: "Boa tarde." }));
    expect(chaveFala(base)).not.toBe(chaveFala({ ...base, falante: { ...base.falante, participantId: "par_2" } }));
    expect(chaveFala(base)).not.toContain("Bom dia");
  });
});

describe("fechamento e reconexão (tabela da doc)", () => {
  it.each([
    [1000, "session_ended", "fim"],
    [1000, "", "fim"],
    [1013, "queue_overflow", "nova"],
    [1013, "upstream_lost", "retomar"],
    [1013, "upstream_unavailable", "retomar_com_espera"],
    [4403, "upstream_rejected", "parar"],
    [4409, "replaced", "parar"],
    [1006, "", "retomar"],
  ] as const)("%i %s → %s", (codigo, motivo, acao) => {
    expect(acaoAoFechar(codigo, motivo)).toBe(acao);
  });

  it("upgrade recusado", () => {
    expect(acaoAoRecusarUpgrade(404)).toBe("nova");
    expect(acaoAoRecusarUpgrade(503)).toBe("tentar");
    expect(acaoAoRecusarUpgrade(401)).toBe("parar");
    expect(acaoAoRecusarUpgrade(400)).toBe("parar");
  });

  it("espera: 1 s na primeira (graça de 5 s), dobra até 30 s", () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(esperaReconexao)).toEqual([1, 2, 4, 8, 16, 30, 30]);
  });
});

describe("arquivo no R2", () => {
  it("chave pela sessão, sem sobrescrever", () => {
    expect(chaveArquivo("apt-123456", "ses_1", 0, "America/Sao_Paulo")).toBe("ambiance-agentes/apt-123456/ses_1.jsonl");
    expect(chaveArquivo("apt-123456", "ses_1", 0, "America/Sao_Paulo", 1)).toBe("ambiance-agentes/apt-123456/ses_1-2.jsonl");
  });

  it("sem sessão, data e hora de São Paulo", () => {
    expect(chaveArquivo("apt-123456", null, Date.parse("2026-12-06T13:05:09Z"), "America/Sao_Paulo")).toBe("ambiance-agentes/apt-123456/2026-12-06T10-05-09.jsonl");
  });

  it("JSONL: meta e uma linha por fala, em ordem", () => {
    const txt = montarJsonl(
      { meetingId: "mtg-1", consultaId: "apt-1", slug: "maria", sessao: "ses_1", inicio: Date.parse("2026-12-06T13:00:00Z"), fim: Date.parse("2026-12-06T14:00:00Z") },
      [
        { em: Date.parse("2026-12-06T13:01:00Z"), papel: "profissional", nome: "Dr.", texto: "Como foi a semana?", confianca: 0.9, sessao: "ses_1" },
        { em: Date.parse("2026-12-06T13:01:10Z"), papel: "paciente", nome: "Maria", texto: "Melhor.", confianca: null, sessao: "ses_1" },
      ],
    );
    expect(txt.endsWith("\n")).toBe(true);
    const linhas = txt.trim().split("\n").map((l) => JSON.parse(l));
    expect(linhas).toHaveLength(3);
    expect(linhas[0]).toEqual({
      tipo: "meta",
      meetingId: "mtg-1",
      consultaId: "apt-1",
      slug: "maria",
      sessao: "ses_1",
      inicio: "2026-12-06T13:00:00.000Z",
      fim: "2026-12-06T14:00:00.000Z",
      falas: 2,
    });
    expect(linhas[1]).toEqual({ tipo: "fala", em: "2026-12-06T13:01:00.000Z", papel: "profissional", nome: "Dr.", texto: "Como foi a semana?", confianca: 0.9, sessao: "ses_1" });
    expect(linhas[2].papel).toBe("paciente");
  });
});

describe("vigia", () => {
  const regras: RegrasPapel = { presetsMedico: ["Monochro", "Ambiance_voz"], presetPaciente: "Monochro_patient", pacienteUserId: "user-pac-1" };

  it("conta só médico e paciente que não saíram, sem os agentes", () => {
    expect(
      pessoasNaSessao(
        [
          { customId: "agente-prof-1", saiuEm: null },
          { customId: "agente-pac-1", saiuEm: null },
          { customId: "host-x-1", saiuEm: "2026-12-06T13:00:00Z" },
        ],
        regras,
      ),
    ).toBe(0);
    expect(pessoasNaSessao([{ customId: "host-x-2", saiuEm: null }, { customId: "user-pac-1", saiuEm: null }], regras)).toBe(2);
    expect(pessoasNaSessao([{ customId: null, preset: "Monochro", saiuEm: null }, { customId: "x", preset: "Monochro_patient", saiuEm: null }], regras)).toBe(2);
  });

  it("o gravador e outros participantes não contam", () => {
    expect(
      pessoasNaSessao(
        [
          { customId: null, preset: "recorder", saiuEm: null },
          { customId: "acompanhante-1", preset: "Outro", saiuEm: null },
          { customId: null, saiuEm: null },
        ],
        regras,
      ),
    ).toBe(0);
  });
});
