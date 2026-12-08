import { describe, expect, it } from "vitest";
import type { ConsultaResumo, Documento } from "../src/contratos";
import {
  apoioDoDia,
  enderecoDaRota,
  formatarTempo,
  iniciaisDe,
  lerPacientes,
  lerResposta,
  lerSugestoes,
  ordenarDocumentos,
  passoDoPreparo,
  rotaDoCaminho,
  rotuloDaAcao,
  vistaDaConsulta,
} from "../ui/estado";

function consulta(p: Partial<ConsultaResumo>): ConsultaResumo {
  return {
    id: "abc123",
    pacienteNome: "Marina Alves",
    iniciais: "MA",
    slug: "marina-alves",
    userId: "u123456",
    inicio: "2026-12-06T13:30:00.000Z",
    hora: "10:30",
    modalidade: "online",
    fase: "agendada",
    situacao: "Agora",
    linkPaciente: null,
    ...p,
  };
}

describe("rotas", () => {
  it("lê a rota com a base do domínio e a do dr-doctor", () => {
    expect(rotaDoCaminho("/", "/")).toEqual({ tela: "inicio" });
    expect(rotaDoCaminho("/consultas", "/")).toEqual({ tela: "consultas" });
    expect(rotaDoCaminho("/area/ambiance/consulta/abc123", "/area/ambiance/")).toEqual({ tela: "consulta", id: "abc123" });
    expect(rotaDoCaminho("/area/ambiance/", "/area/ambiance/")).toEqual({ tela: "inicio" });
    expect(rotaDoCaminho("/consulta/x", "/")).toEqual({ tela: "inicio" });
  });

  it("endereços nunca começam com barra", () => {
    for (const r of [{ tela: "inicio" as const }, { tela: "consultas" as const }, { tela: "consulta" as const, id: "abc123" }]) {
      expect(enderecoDaRota(r).startsWith("/")).toBe(false);
    }
  });
});

describe("vista da consulta", () => {
  it("segue a fase e a gravação deste aparelho", () => {
    expect(vistaDaConsulta(consulta({ fase: "agendada" }), null)).toBe("escolher");
    expect(vistaDaConsulta(consulta({ fase: "aberta" }), "ambiente")).toBe("gravando");
    expect(vistaDaConsulta(consulta({ fase: "gravando" }), null)).toBe("interrompida");
    expect(vistaDaConsulta(consulta({ fase: "sala" }), "video")).toBe("sala");
    expect(vistaDaConsulta(consulta({ fase: "preparo" }), null)).toBe("preparo");
    expect(vistaDaConsulta(consulta({ fase: "pronta" }), null)).toBe("documentos");
  });

  it("preparo avança das barras para as linhas", () => {
    expect(passoDoPreparo({ transcricao: "transcrevendo", documentos: "aguardando" }, 0)).toBeLessThan(7);
    expect(passoDoPreparo({ transcricao: "pronta", documentos: "escrevendo" }, 0)).toBeGreaterThanOrEqual(7);
    expect(passoDoPreparo({ transcricao: "pronta", documentos: "prontos" }, 3)).toBe(12);
  });
});

describe("textos", () => {
  it("tempo, iniciais e apoio do dia", () => {
    expect(formatarTempo(0)).toBe("00:00");
    expect(formatarTempo(754)).toBe("12:34");
    expect(iniciaisDe("Ana de Souza Ribeiro")).toBe("AR");
    const agora = Date.parse("2026-12-06T12:00:00.000Z");
    expect(apoioDoDia([consulta({})], agora)).toBe("Uma consulta hoje. A próxima é Marina, às 10:30.");
    expect(apoioDoDia([consulta({ fase: "gravando" })], agora)).toContain("em andamento");
    expect(apoioDoDia([], agora)).toBe("Nenhuma consulta marcada para hoje.");
  });

  it("rótulo das ações diz o que acontece", () => {
    const cs = [consulta({})];
    expect(rotuloDaAcao({ tipo: "gravar_ambiente", consultaId: "abc123" }, cs)).toBe("Gravar a consulta de Marina");
    expect(rotuloDaAcao({ tipo: "abrir_sala", consultaId: "zzz999" }, cs)).toBe("Abrir a sala de vídeo");
    expect(rotuloDaAcao({ tipo: "enviar_gravacao" }, cs)).toBe("Enviar uma gravação");
  });

  it("documentos em ordem, transcrição por último", () => {
    const d = (tipo: Documento["tipo"]): Documento => ({ tipo, titulo: tipo, texto: "" });
    expect(ordenarDocumentos([d("transcricao"), d("exames"), d("nota"), d("receita")]).map((x) => x.tipo)).toEqual([
      "nota",
      "receita",
      "exames",
      "transcricao",
    ]);
  });
});

describe("leitura tolerante da API", () => {
  it("sugestões: no máximo três, só com ação válida", () => {
    const s = lerSugestoes({
      sugestoes: [
        { id: "1", titulo: "A", detalhe: "x", acao: { tipo: "abrir_sala", consultaId: "abc123" } },
        { id: "2", titulo: "B", acao: { tipo: "desconhecida" } },
        { titulo: "C", acao: { tipo: "ir_para_consultas" } },
        { titulo: "D", acao: { tipo: "enviar_gravacao" } },
        { titulo: "E", acao: { tipo: "enviar_gravacao" } },
      ],
    });
    expect(s.map((x) => x.titulo)).toEqual(["A", "C", "D"]);
  });

  it("resposta do agente e pacientes", () => {
    expect(lerResposta({ texto: "Oi", acoes: [{ tipo: "copiar_link" }, { tipo: "copiar_link", consultaId: "abc123" }], ouvido: "quem é" })).toEqual({
      texto: "Oi",
      acoes: [{ tipo: "copiar_link", consultaId: "abc123" }],
      ouvido: "quem é",
    });
    expect(lerPacientes([{ nome: "Ana", slug: "ana" }, { nome: "Sem id" }])).toEqual([{ nome: "Ana", slug: "ana", userId: null }]);
  });
});
