import { beforeEach, describe, expect, it, vi } from "vitest";

// index.ts importa "cloudflare:workers", os agentes e o OAuth: aqui são trocados por falsos.
vi.mock("cloudflare:workers", () => ({
  WorkerEntrypoint: class {
    env: unknown;
    ctx: unknown;
    constructor(ctx: unknown, env: unknown) {
      this.ctx = ctx;
      this.env = env;
    }
  },
}));
vi.mock("../src/agentes/ambi-agent", () => ({ AmbiAgent: class {} }));
vi.mock("../src/agentes/sala-agent", () => ({ SalaAgent: class {} }));
vi.mock("../src/agentes/acesso", () => ({ ambi: vi.fn(), sala: vi.fn() }));
vi.mock("../src/mcp/oauth", () => ({
  comOAuth: (p: ExportedHandler) => p,
  voltaDepoisDoLogin: () => null,
}));
const rotas = vi.hoisted(() => ({ api: vi.fn(async () => Response.json({ ok: true })), paciente: vi.fn(async () => new Response("paciente")) }));
vi.mock("../src/api/rotas", () => ({ rotearApi: rotas.api }));
vi.mock("../src/paciente/rotas", () => ({ rotearPaciente: rotas.paciente }));

import type { Env } from "../src/env";
import principal, { AmbiancePacienteRPC, AmbianceRPC } from "../src/index";

const BASE = "https://ambiance.exemplo.org";
const LISTA = "1@exemplo.org,medico.2@example.com,medico.1@example.com";

function envCom(email: string | null): Env {
  return {
    AMBIANCE_EMAILS: LISTA,
    UAE: { sessaoAmbiance: vi.fn(async () => (email ? { email } : null)), fetch: vi.fn() },
    ASSETS: { fetch: vi.fn(async () => new Response('<base href="__BASE__">__PROFISSIONAL__', { status: 200 })) },
    PROFISSIONAL_TRATAMENTO: "Dr. Gustavo",
    PROFISSIONAL_INICIAIS: "GM",
  } as unknown as Env;
}

const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
const chamar = (r: Request, env: Env) => (principal as Required<ExportedHandler<Env>>).fetch(r as never, env, ctx);

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("login direto: AMBIANCE_EMAILS", () => {
  it("e-mail da lista entra (sem diferença de maiúsculas)", async () => {
    const r = await chamar(new Request(`${BASE}/api/hoje`), envCom("Medico.1@Example.com"));
    expect(r.status).toBe(200);
    expect(rotas.api).toHaveBeenCalledOnce();
  });

  it("e-mail fora da lista: 403 na API e na página", async () => {
    const api = await chamar(new Request(`${BASE}/api/hoje`), envCom("outra@pessoa.com"));
    expect(api.status).toBe(403);
    expect(await api.json()).toEqual({ erro: "Esta conta não tem acesso ao Ambiance." });
    const pagina = await chamar(new Request(`${BASE}/`), envCom("outra@pessoa.com"));
    expect(pagina.status).toBe(403);
    expect(rotas.api).not.toHaveBeenCalled();
  });

  it("lista vazia: ninguém entra", async () => {
    const env = { ...envCom("medico.1@example.com"), AMBIANCE_EMAILS: "" } as Env;
    expect((await chamar(new Request(`${BASE}/api/hoje`), env)).status).toBe(403);
  });
});

describe("AmbianceRPC (médico)", () => {
  const rpc = (env: Env) => new (AmbianceRPC as unknown as new (c: unknown, e: Env) => AmbianceRPC)(ctx, env);

  it("e-mail fora da lista lança erro", async () => {
    await expect(rpc(envCom(null)).medico(new Request(`${BASE}/area/ambiance/api/hoje`), "outra@pessoa.com", "/area/ambiance")).rejects.toThrow(/sem acesso/);
    expect(rotas.api).not.toHaveBeenCalled();
  });

  it("e-mail da lista passa", async () => {
    const r = await rpc(envCom(null)).medico(new Request(`${BASE}/area/ambiance/api/hoje`), "1@exemplo.org", "/area/ambiance");
    expect(r.status).toBe(200);
    expect(rotas.api).toHaveBeenCalledOnce();
  });

  it("não tem mais o método paciente", () => {
    expect((AmbianceRPC.prototype as unknown as Record<string, unknown>).paciente).toBeUndefined();
  });
});

describe("AmbiancePacienteRPC", () => {
  const rpc = new (AmbiancePacienteRPC as unknown as new (c: unknown, e: Env) => AmbiancePacienteRPC)(ctx, envCom(null));

  it("só tem paciente: nenhum método do médico", () => {
    const nomes = Object.getOwnPropertyNames(AmbiancePacienteRPC.prototype).filter((n) => n !== "constructor");
    expect(nomes).toEqual(["paciente"]);
  });

  it("responde as rotas do paciente com os cabeçalhos", async () => {
    const r = await rpc.paciente(new Request(`${BASE}/conta/consulta/api/sala`), "user_123456", "/conta/consulta");
    expect(await r.text()).toBe("paciente");
    expect(rotas.paciente).toHaveBeenCalledWith(expect.any(Request), expect.anything(), { userId: "user_123456", base: "/conta/consulta" }, "/api/sala");
    expect(r.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(r.headers.get("strict-transport-security")).toBe("max-age=31536000");
  });

  it("userId inválido lança erro", async () => {
    await expect(rpc.paciente(new Request(`${BASE}/c/api/sala`), "x", "/c")).rejects.toThrow(/userId/);
  });
});

describe("cabeçalhos de segurança", () => {
  it("HSTS e CSP com object-src e base-uri, sem restringir script/connect", async () => {
    const r = await chamar(new Request(`${BASE}/`), envCom("medico.1@example.com"));
    expect(r.status).toBe(200);
    expect(r.headers.get("strict-transport-security")).toBe("max-age=31536000");
    const csp = r.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).not.toMatch(/script-src|connect-src|default-src/);
  });

  it("dentro do dr-doctor: frame-ancestors 'self'", async () => {
    const rpc = new (AmbianceRPC as unknown as new (c: unknown, e: Env) => AmbianceRPC)(ctx, envCom(null));
    const r = await rpc.medico(new Request(`${BASE}/area/ambiance/api/hoje`), "1@exemplo.org", "/area/ambiance");
    expect(r.headers.get("content-security-policy")).toBe("frame-ancestors 'self'; object-src 'none'; base-uri 'self'");
    expect(r.headers.get("strict-transport-security")).toBe("max-age=31536000");
  });
});
