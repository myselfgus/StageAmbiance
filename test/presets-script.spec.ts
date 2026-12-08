import { describe, expect, it } from "vitest";
import { RAIZ, childProcess, processo } from "./node";

// Roda scripts/presets.mjs com um fetch falso (nada sai da máquina) e lê os cabeçalhos enviados.
const FETCH_FALSO =
  "data:text/javascript," +
  encodeURIComponent(
    `globalThis.fetch = async (url, init) => {
      console.log("CABECALHOS " + JSON.stringify(init.headers));
      const nome = new URL(url).searchParams.get("search");
      return new Response(JSON.stringify({ data: [{ name: nome, id: "ja-existe" }] }), { status: 200 });
    };`,
  );

function rodar(env: Record<string, string>): Record<string, string> {
  const saida = childProcess.execFileSync(processo.execPath, ["--import", FETCH_FALSO, `${RAIZ}/scripts/presets.mjs`, "--aplicar", "--so=voz"], {
    env: { PATH: processo.env.PATH ?? "", CLOUDFLARE_ACCOUNT_ID: "conta", RTK_APP_ID: "app", ...env },
    encoding: "utf8",
  });
  const linha = saida.split("\n").find((l: string) => l.startsWith("CABECALHOS "));
  if (!linha) throw new Error("sem pedido: " + saida);
  return JSON.parse(linha.slice("CABECALHOS ".length)) as Record<string, string>;
}

describe("scripts/presets.mjs: credenciais", () => {
  it("prefere CLOUDFLARE_API_TOKEN mesmo com e-mail e chave", () => {
    const h = rodar({ CLOUDFLARE_API_TOKEN: "tok", CLOUDFLARE_API_EMAIL: "a@b.c", CLOUDFLARE_API_KEY: "k" });
    expect(h.Authorization).toBe("Bearer tok");
    expect(h["X-Auth-Key"]).toBeUndefined();
  });

  it("sem token usa e-mail e chave", () => {
    const h = rodar({ CLOUDFLARE_API_EMAIL: "a@b.c", CLOUDFLARE_API_KEY: "k" });
    expect(h["X-Auth-Email"]).toBe("a@b.c");
    expect(h["X-Auth-Key"]).toBe("k");
    expect(h.Authorization).toBeUndefined();
  });
});
