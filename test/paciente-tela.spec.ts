import { describe, expect, it } from "vitest";
import {
  anuncioDa,
  etapaDaSala,
  frasesDeSaida,
  intervaloDaConferencia,
  lerEntrada,
  lerMedico,
  lerSala,
  MEDICO_PADRAO,
  mensagemDaPrevia,
  mensagemDaSala,
  nomeDoAparelho,
  oMedico,
  opcoesDoInit,
  passoDaEspera,
  pipSuportado,
  principal,
  quando,
  textosDa,
  type Etapa,
} from "../ui-paciente/estado";

const M = { tratamento: "Dr. Gustavo", iniciais: "GM" };

describe("leitura das respostas", () => {
  it("lê a sala e cai em 'verificando' com resposta estranha", () => {
    expect(lerSala({ estado: "pode_entrar", mensagem: "Ok.", hora: "10:30", hoje: true })).toEqual({ estado: "pode_entrar", mensagem: "Ok.", hora: "10:30", hoje: true });
    expect(lerSala(null).estado).toBe("verificando");
    expect(lerSala({ estado: "outra" }).estado).toBe("verificando");
    expect(lerSala({ estado: "espera", hora: "10h" }).hora).toBeUndefined();
  });
  it("pagamento: só link https; sem link continua pagamento", () => {
    expect(lerSala({ estado: "pagamento", mensagem: "x", pagamento: { link: "https://p.exemplo/1", valor: "R$ 350,00" } }).pagamento).toEqual({
      link: "https://p.exemplo/1",
      valor: "R$ 350,00",
    });
    expect(lerSala({ estado: "pagamento", mensagem: "x", pagamento: { link: "javascript:alert(1)" } }).pagamento).toEqual({ link: null, valor: null });
    expect(lerSala({ estado: "pagamento", mensagem: "x" }).pagamento).toEqual({ link: null, valor: null });
    expect(lerSala({ estado: "fechada", mensagem: "x", pagamento: { link: "https://p.exemplo/1" } }).pagamento).toBeUndefined();
  });
  it("lê a entrada", () => {
    expect(lerEntrada({ meetingId: "m", authToken: "t" })).toEqual({ meetingId: "m", authToken: "t" });
    expect(lerEntrada({ meetingId: "m" })).toBeNull();
    expect(lerEntrada({ meetingId: "m", authToken: "" })).toBeNull();
    expect(lerEntrada("x")).toBeNull();
  });
  it("lê o profissional do meta, com padrão", () => {
    expect(lerMedico('{"tratamento":"Dra. Ana","iniciais":"AS"}')).toEqual({ tratamento: "Dra. Ana", iniciais: "AS" });
    expect(lerMedico("__PROFISSIONAL__")).toEqual(MEDICO_PADRAO);
    expect(lerMedico("{quebrado")).toEqual(MEDICO_PADRAO);
    expect(lerMedico(null)).toEqual(MEDICO_PADRAO);
    expect(lerMedico('{"tratamento":"Dr. X","iniciais":"<b>"}').iniciais).toBe("GM");
  });
});

describe("etapas", () => {
  it("situação da API → etapa, antes e depois do clique em Entrar", () => {
    expect(etapaDaSala("pode_entrar", false)).toBe("antes");
    expect(etapaDaSala("espera", false)).toBe("antes");
    expect(etapaDaSala("espera", true)).toBe("espera");
    expect(etapaDaSala("pode_entrar", true)).toBe("entrando");
    for (const e of ["pagamento", "fechada", "sem_consulta", "verificando"] as const) {
      expect(etapaDaSala(e, false)).toBe(e);
      expect(etapaDaSala(e, true)).toBe(e);
    }
  });
  it("na sala de espera: entra quando liberar, espera enquanto não, mostra o resto", () => {
    expect(passoDaEspera("pode_entrar")).toBe("entrar");
    expect(passoDaEspera("espera")).toBe("esperar");
    expect(passoDaEspera("verificando")).toBe("esperar");
    expect(passoDaEspera("pagamento")).toBe("mostrar");
    expect(passoDaEspera("fechada")).toBe("mostrar");
    expect(passoDaEspera("sem_consulta")).toBe("mostrar");
  });
  it("conferência a cada 5 s; mais devagar quando falha", () => {
    expect(intervaloDaConferencia(0)).toBe(5000);
    expect(intervaloDaConferencia(1)).toBe(10000);
    expect(intervaloDaConferencia(2)).toBe(20000);
    expect(intervaloDaConferencia(9)).toBe(30000);
  });
});

describe("textos", () => {
  const hoje = lerSala({ estado: "pode_entrar", mensagem: "x", hora: "10:30", data: "6/12", hoje: true });
  const outroDia = lerSala({ estado: "pode_entrar", mensagem: "x", hora: "10:30", data: "8/12", hoje: false });
  it("os do desenho", () => {
    expect(textosDa("antes", hoje, M)).toEqual({
      titulo: "Sua consulta de hoje",
      subtitulo: "10:30, com o Dr. Gustavo. Confira a câmera e o microfone antes de entrar.",
    });
    expect(textosDa("espera", hoje, M)).toEqual({ titulo: "Na sala de espera", subtitulo: "O Dr. Gustavo já sabe que você chegou e vai deixar você entrar." });
    expect(textosDa("sala", hoje, M)).toEqual({ titulo: "Na consulta", subtitulo: "Com o Dr. Gustavo." });
  });
  it("outro dia e sem horário", () => {
    expect(quando(outroDia)).toBe("8/12, 10:30");
    expect(textosDa("antes", outroDia, M).titulo).toBe("Sua consulta");
    expect(textosDa("antes", null, M).subtitulo).toBe("Com o Dr. Gustavo. Confira a câmera e o microfone antes de entrar.");
  });
  it("toda etapa tem título, subtítulo e nada interno", () => {
    const etapas: Etapa[] = ["carregando", "sem_consulta", "verificando", "fechada", "pagamento", "antes", "entrando", "espera", "sala", "saiu"];
    for (const e of etapas) {
      const t = textosDa(e, hoje, M);
      expect(t.titulo, e).toBeTruthy();
      expect(t.subtitulo, e).toBeTruthy();
      const tudo = t.titulo + t.subtitulo + anuncioDa(e, M);
      expect(tudo).not.toMatch(/RealtimeKit|preset|token|worker|meeting|WTM|WSM|sess[aã]o/i);
    }
  });
  it("saída: o próprio paciente, o médico encerrou, recusado, conexão", () => {
    expect(frasesDeSaida("left", M)).toBeNull();
    expect(frasesDeSaida("ended", M)).toBe("O Dr. Gustavo encerrou a consulta.");
    expect(frasesDeSaida("rejected", M)).toContain("não liberou a entrada");
    expect(frasesDeSaida("failed", M)).toContain("conexão");
    expect(frasesDeSaida("qualquer", M)).toBeTruthy();
    expect(textosDa("saiu", null, M, null).subtitulo).toBe("Se precisar voltar, toque em Entrar de novo.");
  });
});

describe("erros da sala em português", () => {
  it("códigos da documentação", () => {
    expect(mensagemDaSala({ code: "0004" })).toContain("entrada venceu");
    expect(mensagemDaSala({ code: "0010" })).toContain("navegador");
    expect(mensagemDaSala({ code: "0012" })).toContain("conexão");
    expect(mensagemDaSala({ code: "1602" })).toContain("Libere");
    expect(mensagemDaSala({ code: "1603" })).toContain("microfone");
    expect(mensagemDaSala({ code: "1605" })).toContain("outro programa");
    expect(mensagemDaSala(new Error("Invalid auth token"))).toBe("Não deu para entrar na sala. Tente de novo.");
    expect(mensagemDaSala(null)).toBe("Não deu para entrar na sala. Tente de novo.");
  });
  it("erros da prévia", () => {
    expect(mensagemDaPrevia("NotAllowedError")).toContain("Libere");
    expect(mensagemDaPrevia("NotFoundError")).toContain("Nenhuma câmera");
    expect(mensagemDaPrevia("NotReadableError")).toContain("outro programa");
    expect(mensagemDaPrevia("")).toContain("Tentar de novo");
  });
});

describe("sala", () => {
  it("janela flutuante só no Chromium com Picture-in-Picture (mesma conferência do SDK)", () => {
    expect(pipSuportado({ chrome: {}, document: { pictureInPictureEnabled: true } })).toBe(true);
    expect(pipSuportado({ document: { pictureInPictureEnabled: true } })).toBe(false);
    expect(pipSuportado({ chrome: {}, document: { pictureInPictureEnabled: false } })).toBe(false);
  });
  it("init com a escolha de mic e câmera; pip só quando há suporte", () => {
    expect(opcoesDoInit("t", { audio: true, video: false, pip: false })).toEqual({ authToken: "t", defaults: { audio: true, video: false } });
    expect(opcoesDoInit("t", { audio: false, video: true, pip: true })).toEqual({
      authToken: "t",
      defaults: { audio: false, video: true, pip: { autoInit: true, width: 1280, height: 720 } },
    });
  });
  it("o vídeo grande é de quem aparece: sem agentes ocultos nem gravador", () => {
    const agente = { id: "a", name: "Agente do profissional", flags: { hiddenParticipant: true } };
    const gravador = { id: "g", name: "Gravador", flags: { recorder: true } };
    const medico = { id: "m", name: "Dr. Gustavo Mendes e Silva", flags: {} };
    expect(principal([agente, gravador, medico])).toBe(medico);
    expect(principal([agente, gravador])).toBeNull();
    expect(principal([])).toBeNull();
  });
  it("artigo do profissional", () => {
    expect(oMedico(M)).toBe("o Dr. Gustavo");
    expect(oMedico({ tratamento: "Dra. Ana", iniciais: "AS" }, true)).toBe("A Dra. Ana");
  });
  it("nome do aparelho sem rótulo", () => {
    expect(nomeDoAparelho("", "camera", 0)).toBe("Câmera 1");
    expect(nomeDoAparelho(undefined, "microfone", 1)).toBe("Microfone 2");
    expect(nomeDoAparelho(" FaceTime HD ", "camera", 0)).toBe("FaceTime HD");
  });
});
