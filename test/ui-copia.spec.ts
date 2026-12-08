import { describe, expect, it } from "vitest";
import {
  ArmazemMemoria,
  CopiasDoAparelho,
  esperaDaTentativa,
  FilaCopia,
  fimDoLote,
  textoCopia,
  type RespostaEnvio,
} from "../ui/copia-fila";
import { lerArquivo } from "./node";

const sem = () => Promise.resolve();

function servidor() {
  const pedacos = new Map<number, string>();
  let falhas = 0;
  const enviar = async (_id: string, n: number, b: Blob): Promise<RespostaEnvio> => {
    if (falhas > 0) {
      falhas -= 1;
      throw new Error("rede");
    }
    const t = await b.text();
    const ja = pedacos.get(n);
    if (ja !== undefined && ja !== t) {
      let p = n;
      while (pedacos.has(p)) p += 1;
      return { conflito: true, proximo: p };
    }
    pedacos.set(n, t);
    return { ok: true, numero: n };
  };
  return { pedacos, enviar, falhar: (n: number) => (falhas = n) };
}

describe("fila da cópia de segurança", () => {
  it("junta as fatias num pedaço, começa no número da API e apaga só depois de confirmar", async () => {
    const arm = new ArmazemMemoria();
    const srv = servidor();
    const f = new FilaCopia({ consultaId: "c1", armazem: arm, enviar: srv.enviar, esperar: sem });
    await f.preparar(3);
    await f.guardar(new Blob(["a"]), 10);
    await f.guardar(new Blob(["b"]), 20);
    expect(await f.enviarPendentes()).toBe(true);
    expect(srv.pedacos.get(3)).toBe("ab");
    expect(await arm.fatias("c1")).toHaveLength(0);
    expect(f.estado).toEqual({ tipo: "enviada", ate: 20 });
    await f.guardar(new Blob(["c"]), 30);
    await f.enviarPendentes();
    expect(srv.pedacos.get(4)).toBe("c");
  });

  it("409 pedaco_existe: renumera com o próximo livre e manda o mesmo conteúdo", async () => {
    const arm = new ArmazemMemoria();
    const srv = servidor();
    srv.pedacos.set(1, "de outro aparelho");
    srv.pedacos.set(2, "também");
    const f = new FilaCopia({ consultaId: "c2", armazem: arm, enviar: srv.enviar, esperar: sem });
    await f.preparar(1);
    await f.guardar(new Blob(["x"]), 10);
    expect(await f.enviarPendentes()).toBe(true);
    expect(srv.pedacos.get(3)).toBe("x");
    expect((await arm.lerMeta("c2"))?.proximo).toBe(4);
  });

  it("falha de rede: tenta de novo o mesmo lote; sem tentativas sobrando, guarda no aparelho", async () => {
    const arm = new ArmazemMemoria();
    const srv = servidor();
    const esperas: number[] = [];
    const f = new FilaCopia({
      consultaId: "c3",
      armazem: arm,
      enviar: srv.enviar,
      esperar: async (ms) => {
        esperas.push(ms);
      },
    });
    await f.preparar(1);
    await f.guardar(new Blob(["a"]), 10);
    srv.falhar(2);
    expect(await f.enviarPendentes()).toBe(true);
    expect(esperas).toEqual([2000, 4000]);
    expect(srv.pedacos.get(1)).toBe("a");

    await f.guardar(new Blob(["b"]), 20);
    srv.falhar(10);
    expect(await f.enviarPendentes(1)).toBe(false);
    expect(await arm.fatias("c3")).toHaveLength(1);
    expect(f.estado.tipo).toBe("falhou");
    expect(await arm.consultasPendentes()).toEqual(["c3"]);
  });

  it("depois de recarregar, reenvia o lote montado com o mesmo número, sem misturar fatias novas", async () => {
    const arm = new ArmazemMemoria();
    const srv = servidor();
    const f1 = new FilaCopia({ consultaId: "c4", armazem: arm, enviar: srv.enviar, esperar: sem });
    await f1.preparar(5);
    await f1.guardar(new Blob(["a"]), 10);
    srv.falhar(10);
    await f1.enviarPendentes(0);
    // Página recarregada: chega mais uma fatia de uma gravação nova antes do reenvio.
    const f2 = new FilaCopia({ consultaId: "c4", armazem: arm, enviar: srv.enviar, esperar: sem });
    await f2.preparar(9);
    await f2.guardar(new Blob(["b"]), 5);
    srv.falhar(0);
    expect(await f2.enviarPendentes()).toBe(true);
    expect(srv.pedacos.get(5)).toBe("a");
    expect(srv.pedacos.get(6)).toBe("b");
    expect(await f2.limparSeVazia()).toBe(true);
    expect(await arm.lerMeta("c4")).toBeNull();
  });

  it("textos e esperas", () => {
    expect(textoCopia({ tipo: "guardando", primeiroEnvioMin: 5 })).toBe("Cópia de segurança no aparelho. Primeiro envio aos 5 minutos.");
    expect(textoCopia({ tipo: "enviada", ate: 600 })).toBe("Cópia de segurança enviada até 10:00.");
    expect(textoCopia({ tipo: "enviada", ate: 3725 })).toBe("Cópia de segurança enviada até 1:02:05.");
    expect(esperaDaTentativa(1)).toBe(2000);
    expect(esperaDaTentativa(10)).toBe(60000);
  });
});

/** Promessa que o teste solta quando quer. */
function porta() {
  let abrir: () => void = () => {};
  const aberta = new Promise<void>((ok) => (abrir = ok));
  return { aberta, abrir };
}

describe("uma fila por consulta: sobras e gravação nova", () => {
  it("o pedaço nunca junta duas gravações: termina antes da fatia que abre a gravação seguinte", async () => {
    const b = new Blob(["x"]);
    expect(fimDoLote([{ seq: 1, ate: 10, blob: b }, { seq: 2, ate: 20, blob: b }])).toBe(2);
    expect(fimDoLote([{ seq: 1, ate: 10, blob: b, inicio: true }, { seq: 2, ate: 20, blob: b }])).toBe(2);
    expect(
      fimDoLote([
        { seq: 1, ate: 10, blob: b },
        { seq: 2, ate: 20, blob: b },
        { seq: 3, ate: 10, blob: b, inicio: true },
        { seq: 4, ate: 20, blob: b },
      ]),
    ).toBe(2);

    // Sobras sem lote montado + gravação nova guardada antes do envio: dois pedaços, cada um com uma gravação.
    const arm = new ArmazemMemoria();
    const srv = servidor();
    const f = new FilaCopia({ consultaId: "c5", armazem: arm, enviar: srv.enviar, esperar: sem });
    await f.preparar(1);
    await f.guardar(new Blob(["A1"]), 10, true);
    await f.guardar(new Blob(["a2"]), 20);
    await f.guardar(new Blob(["B1"]), 10, true);
    await f.guardar(new Blob(["b2"]), 20);
    expect(await f.enviarPendentes()).toBe(true);
    expect(srv.pedacos.get(1)).toBe("A1a2");
    expect(srv.pedacos.get(2)).toBe("B1b2");
    // O tempo enviado recomeça com a gravação nova.
    expect(f.estado).toEqual({ tipo: "enviada", ate: 20 });
  });

  it("preparar de novo reaproveita o registro carregado (o envio em curso não perde a numeração)", async () => {
    const arm = new ArmazemMemoria();
    const srv = servidor();
    const f = new FilaCopia({ consultaId: "c6", armazem: arm, enviar: srv.enviar, esperar: sem });
    const [m1, m2] = await Promise.all([f.preparar(null), f.preparar(7)]);
    expect(m1).toBe(m2);
    expect(m1.proximo).toBe(7);
    await f.guardar(new Blob(["a"]), 10, true);
    expect(await f.enviarPendentes()).toBe(true);
    expect(srv.pedacos.get(7)).toBe("a");
    // O servidor diz um número menor: não volta atrás.
    expect((await f.preparar(3)).proximo).toBe(8);
  });

  it("limparSeVazia não apaga nada com gravação ativa, nem se ela começa durante a conferência", async () => {
    const arm = new ArmazemMemoria();
    const srv = servidor();
    const f = new FilaCopia({ consultaId: "c7", armazem: arm, enviar: srv.enviar, esperar: sem });
    await f.preparar(1);

    f.comecarGravacao();
    expect(await f.limparSeVazia()).toBe(false);
    expect(await arm.lerMeta("c7")).not.toBeNull();
    f.pararGravacao();

    // A conferência das sobras está lendo as fatias quando o gravador novo guarda a do cabeçalho.
    const limpeza = f.limparSeVazia();
    f.comecarGravacao();
    await f.guardar(new Blob(["EBML"]), 10, true);
    expect(await limpeza).toBe(false);
    expect(await arm.fatias("c7")).toHaveLength(1);
    expect((await arm.fatias("c7"))[0]?.inicio).toBe(true);
    expect(await arm.lerMeta("c7")).not.toBeNull();

    // Parada a gravação e enviado tudo, aí sim limpa.
    f.pararGravacao();
    expect(await f.enviarPendentes()).toBe(true);
    expect(await f.limparSeVazia()).toBe(true);
    expect(await arm.lerMeta("c7")).toBeNull();
  });

  it("depois de recarregar: sobras e gravador usam a mesma fila, e o gravador envia só depois das sobras", async () => {
    const arm = new ArmazemMemoria();
    // Página anterior: guardou duas fatias e não chegou a enviar.
    const antiga = new FilaCopia({ consultaId: "c8", armazem: arm, enviar: async () => ({ ok: true, numero: 1 }), esperar: sem });
    await antiga.preparar(1);
    await antiga.guardar(new Blob(["A1"]), 10, true);
    await antiga.guardar(new Blob(["a2"]), 20);

    const srv = servidor();
    const lenta = porta();
    const chamadas: number[] = [];
    let primeira = true;
    const enviar = async (id: string, n: number, b: Blob): Promise<RespostaEnvio> => {
      chamadas.push(n);
      if (primeira) {
        primeira = false;
        await lenta.aberta; // o envio das sobras demora mais de 5 s
      }
      return srv.enviar(id, n, b);
    };
    const copias = new CopiasDoAparelho({ armazem: async () => arm, enviar, esperar: sem });
    const terminou: [string, boolean][] = [];
    const sobras = copias.enviarSobras((id, tudo) => terminou.push([id, tudo]));

    // Gravação nova da mesma consulta, enquanto as sobras ainda estão sendo enviadas.
    const fila = await copias.fila("c8");
    expect(await copias.fila("c8")).toBe(fila);
    fila.comecarGravacao();
    await fila.preparar(1);
    await fila.guardar(new Blob(["B1"]), 10, true);
    let gravadorEnviou = false;
    const envioDoGravador = copias.esperarSobras("c8").then(async () => {
      gravadorEnviou = true;
      return fila.enviarPendentes();
    });
    await new Promise((ok) => setTimeout(ok, 0));
    expect(gravadorEnviou).toBe(false);
    expect(chamadas).toEqual([1]);

    lenta.abrir();
    await sobras;
    expect(terminou).toEqual([["c8", true]]);
    expect(await envioDoGravador).toBe(true);
    await fila.guardar(new Blob(["b2"]), 20);
    expect(await fila.enviarPendentes()).toBe(true);

    // Cada pedaço com um número só, e o cabeçalho da gravação nova no começo de um pedaço.
    expect(srv.pedacos.get(1)).toBe("A1a2");
    expect(srv.pedacos.get(2)).toBe("B1");
    expect(srv.pedacos.get(3)).toBe("b2");
    // As sobras não apagaram o registro da gravação ativa.
    expect(await arm.lerMeta("c8")).not.toBeNull();
    fila.pararGravacao();
    expect(await fila.limparSeVazia()).toBe(true);
  });

  it("409: a fila compartilhada continua renumerando com o próximo livre", async () => {
    const arm = new ArmazemMemoria();
    const srv = servidor();
    srv.pedacos.set(1, "de outra gravação");
    const copias = new CopiasDoAparelho({ armazem: async () => arm, enviar: srv.enviar, esperar: sem });
    const fila = await copias.fila("c9");
    await fila.preparar(1);
    await fila.guardar(new Blob(["x"]), 10, true);
    await copias.enviarSobrasDa("c9");
    expect(srv.pedacos.get(2)).toBe("x");
    expect(await arm.lerMeta("c9")).toBeNull();
  });

  it("enviarSobrasDa espera as sobras da consulta e tenta de novo o que ficou no aparelho", async () => {
    const arm = new ArmazemMemoria();
    const srv = servidor();
    const antiga = new FilaCopia({ consultaId: "c10", armazem: arm, enviar: srv.enviar, esperar: sem });
    await antiga.preparar(1);
    await antiga.guardar(new Blob(["a"]), 10, true);

    const copias = new CopiasDoAparelho({ armazem: async () => arm, enviar: srv.enviar, esperar: sem });
    srv.falhar(5); // as sobras da abertura não conseguem (4 novas tentativas = 5 falhas)
    const terminou: [string, boolean][] = [];
    void copias.enviarSobras((id, tudo) => terminou.push([id, tudo]));
    await copias.enviarSobrasDa("c10");
    expect(terminou).toEqual([["c10", false]]);
    expect(srv.pedacos.get(1)).toBe("a");
    expect(await arm.consultasPendentes()).toEqual([]);
    expect(await arm.lerMeta("c10")).toBeNull();

    // Sem nada guardado: volta logo, sem enviar.
    await copias.enviarSobrasDa("outra");
  });

  it("encerrar uma consulta que caiu espera o resto da gravação antes de avisar a API", () => {
    const tela = lerArquivo("ui/telas/consulta.ts");
    expect(tela).toMatch(
      /ocupar\(enc, rotEnc, "Enviando o resto da gravação…"\);\s*try \{\s*await enviarSobrasDa\(c\.id\);\s*rotEnc\.textContent = "Encerrando…";\s*await api\.encerrar\(c\.id\);/,
    );
    const copia = lerArquivo("ui/copia.ts");
    expect(copia).toContain("export function enviarSobrasDa(consultaId: string): Promise<void>");
    // O gravador usa a fila única do módulo, não cria outra.
    expect(copia).not.toMatch(/new FilaCopia\(/);
  });
});
