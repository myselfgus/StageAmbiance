import { describe, expect, it } from "vitest";
import { lerArquivo } from "./node";

/** JSONC → objeto: tira comentários fora de strings e vírgulas sobrando. */
function lerJsonc(texto: string): Record<string, unknown> {
  let saida = "";
  let emTexto = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (emTexto) {
      saida += c;
      if (c === "\\") saida += texto[++i] ?? "";
      else if (c === '"') emTexto = false;
      continue;
    }
    if (c === '"') {
      emTexto = true;
      saida += c;
    } else if (c === "/" && texto[i + 1] === "/") {
      while (i < texto.length && texto[i] !== "\n") i++;
      saida += "\n";
    } else saida += c;
  }
  return JSON.parse(saida.replace(/,(\s*[}\]])/g, "$1")) as Record<string, unknown>;
}

const config = lerJsonc(lerArquivo("wrangler.jsonc"));

describe("wrangler.jsonc", () => {
  it("observabilidade sem logs de invocação (URLs não vão para os logs)", () => {
    expect(config.observability).toEqual({ enabled: true, head_sampling_rate: 1, logs: { invocation_logs: false } });
  });

  it("o campo existe no esquema do wrangler", () => {
    const esquema = JSON.parse(lerArquivo("node_modules/wrangler/config-schema.json")) as {
      definitions: Record<string, { properties: Record<string, { properties?: Record<string, unknown> }> }>;
    };
    expect(esquema.definitions.Observability?.properties.logs?.properties).toHaveProperty("invocation_logs");
  });

  it("AMBIANCE_EMAILS com as contas do consultório, em minúsculas", () => {
    const vars = config.vars as Record<string, string>;
    expect(vars.AMBIANCE_EMAILS).toBe("1@exemplo.org,medico.2@example.com,medico.1@example.com");
    expect(vars.AMBIANCE_EMAILS).toBe(vars.AMBIANCE_EMAILS!.toLowerCase());
  });
});
