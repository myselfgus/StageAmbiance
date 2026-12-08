import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apagarNotas, chaveNotas, guardarNotas, lerNotas } from "../ui/notas";
import { lerArquivo } from "./node";

class ArmazemFalso {
  dados = new Map<string, string>();
  getItem(k: string) {
    return this.dados.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.dados.set(k, v);
  }
  removeItem(k: string) {
    this.dados.delete(k);
  }
}

let sessao: ArmazemFalso;
let local: ArmazemFalso;

beforeEach(() => {
  sessao = new ArmazemFalso();
  local = new ArmazemFalso();
  vi.stubGlobal("sessionStorage", sessao);
  vi.stubGlobal("localStorage", local);
});
afterEach(() => vi.unstubAllGlobals());

describe("notas da sala", () => {
  it("guardam no sessionStorage, nunca no localStorage", () => {
    guardarNotas("cons-1", "voltar em 30 dias");
    expect(sessao.getItem(chaveNotas("cons-1"))).toBe("voltar em 30 dias");
    expect(local.dados.size).toBe(0);
    expect(lerNotas("cons-1")).toBe("voltar em 30 dias");
  });

  it("ler apaga a cópia antiga do localStorage", () => {
    local.setItem(chaveNotas("cons-1"), "antiga");
    expect(lerNotas("cons-1")).toBe("");
    expect(local.dados.size).toBe(0);
  });

  it("encerrar apaga as notas da consulta (e só dela)", () => {
    guardarNotas("cons-1", "a");
    guardarNotas("cons-2", "b");
    local.setItem(chaveNotas("cons-1"), "antiga");
    apagarNotas("cons-1");
    expect(lerNotas("cons-1")).toBe("");
    expect(lerNotas("cons-2")).toBe("b");
    expect(local.dados.size).toBe(0);
  });

  it("sem armazenamento não quebra", () => {
    vi.stubGlobal("sessionStorage", {
      getItem() {
        throw new Error("bloqueado");
      },
      setItem() {
        throw new Error("bloqueado");
      },
      removeItem() {
        throw new Error("bloqueado");
      },
    });
    expect(() => guardarNotas("cons-1", "x")).not.toThrow();
    expect(lerNotas("cons-1")).toBe("");
    expect(() => apagarNotas("cons-1")).not.toThrow();
  });
});

describe("telas usam ui/notas", () => {
  it("sala-video não usa localStorage e o texto continua dizendo 'neste aparelho'; encerrar apaga", () => {
    const sala = lerArquivo("ui/telas/sala-video.ts");
    expect(sala).not.toContain("localStorage");
    expect(sala).toContain("Estas notas ficam guardadas neste aparelho, nesta consulta.");
    expect(lerArquivo("ui/telas/gravando.ts")).toMatch(/s\.encerrar\(\);\s*apagarNotas\(/);
    expect(lerArquivo("ui/telas/consulta.ts")).toMatch(/api\.encerrar\(c\.id\);\s*apagarNotas\(c\.id\)/);
  });
});
