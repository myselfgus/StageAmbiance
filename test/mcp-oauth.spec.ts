import { beforeEach, describe, expect, it, vi } from "vitest";

// O provider de verdade importa "cloudflare:workers"; aqui ele só guarda as opções.
const capturado = vi.hoisted(() => ({ opcoes: undefined as Record<string, unknown> | undefined, handler: vi.fn() }));

vi.mock("@cloudflare/workers-oauth-provider", () => {
  class AuthorizationError extends Error {
    redirectTo?: string;
    constructor(code: string, o: { description: string; redirectTo?: string }) {
      super(o.description);
      this.name = code;
      this.redirectTo = o.redirectTo;
    }
  }
  class OAuthProvider {
    constructor(opcoes: Record<string, unknown>) {
      capturado.opcoes = opcoes;
    }
    fetch(): Response {
      return new Response("provider");
    }
  }
  return { default: OAuthProvider, AuthorizationError };
});

vi.mock("agents/mcp/server", () => ({
  createMcpHandler: (fabrica: () => unknown, opcoes: unknown) => {
    capturado.handler(fabrica, opcoes);
    return async () => new Response("mcp");
  },
}));

vi.mock("../src/mcp/servidor", () => ({ criarServidorMcp: vi.fn(() => ({})) }));

import type { Env } from "../src/env";
import { comOAuth, conferirRegistro, redirecionamentoAceito, voltaDepoisDoLogin } from "../src/mcp/oauth";
import { criarServidorMcp } from "../src/mcp/servidor";

const BASE = "https://ambiance.exemplo.org";
const PEDIDO = "/oauth/autorizar?response_type=code&client_id=abc&redirect_uri=https%3A%2F%2Fclaude.ai%2Fapi%2Fmcp%2Fauth_callback&state=xyz";

type Fn = ReturnType<typeof vi.fn>;
interface Ajudantes {
  parseAuthRequest: Fn;
  describeConsent: Fn;
  beginConsent: Fn;
  approveConsent: Fn;
  denyConsent: Fn;
  completeAuthorization: Fn;
}

const authRequest = {
  responseType: "code",
  clientId: "abc",
  redirectUri: "https://claude.ai/api/mcp/auth_callback",
  scope: ["ambiance"],
  state: "xyz",
};

function ajudantes(): Ajudantes {
  return {
    parseAuthRequest: vi.fn(async () => authRequest),
    describeConsent: vi.fn(async () => ({
      clientId: "abc",
      clientName: "Claude",
      redirectUri: authRequest.redirectUri,
      redirectHost: "claude.ai",
      redirectIsLoopback: false,
      scope: ["ambiance"],
    })),
    beginConsent: vi.fn(async () => ({ handle: "h-123", headers: new Headers({ "Set-Cookie": "__Host-oauth-consent-x=y; Secure; Path=/" }) })),
    approveConsent: vi.fn(async () => ({ request: authRequest, headers: new Headers({ "Set-Cookie": "__Host-oauth-consent-x=; Max-Age=0" }) })),
    denyConsent: vi.fn(async () => ({
      request: authRequest,
      redirectTo: "https://claude.ai/api/mcp/auth_callback?error=access_denied&state=xyz",
      headers: new Headers({ Location: "https://claude.ai/api/mcp/auth_callback?error=access_denied&state=xyz" }),
    })),
    completeAuthorization: vi.fn(async () => ({ redirectTo: "https://claude.ai/api/mcp/auth_callback?code=c&state=xyz" })),
  };
}

function envCom(email: string | null, oauth: Ajudantes): Env {
  return {
    UAE: { sessaoAmbiance: vi.fn(async () => (email ? { email } : null)), fetch: vi.fn() },
    OAUTH_PROVIDER: oauth,
    AMBIANCE_EMAILS: "dr@x.com,outro@x.com",
  } as unknown as Env;
}

const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;

function montar() {
  const principal = { fetch: vi.fn(async () => new Response("principal")) };
  comOAuth(principal as unknown as ExportedHandler<Env>);
  const o = capturado.opcoes as {
    defaultHandler: { fetch(r: Request, e: Env, c: ExecutionContext): Promise<Response> };
    apiHandler: { fetch(r: Request, e: Env, c: ExecutionContext): Promise<Response> };
  } & Record<string, unknown>;
  return { principal, opcoes: o, padrao: (r: Request, e: Env) => o.defaultHandler.fetch(r, e, ctx) };
}

beforeEach(() => {
  capturado.opcoes = undefined;
  capturado.handler.mockClear();
});

describe("comOAuth: rotas do OAuthProvider", () => {
  it("usa /mcp, /oauth/autorizar, /oauth/token, /oauth/registrar e o recurso do domínio", () => {
    const { opcoes } = montar();
    expect(opcoes.apiRoute).toBe("/mcp");
    expect(opcoes.authorizeEndpoint).toBe("/oauth/autorizar");
    expect(opcoes.tokenEndpoint).toBe("/oauth/token");
    expect(opcoes.clientRegistrationEndpoint).toBe("/oauth/registrar");
    expect(opcoes.resourceMetadata).toMatchObject({ resource: "https://ambiance.exemplo.org/mcp" });
  });

  it("o resto vai para o handler principal", async () => {
    const { padrao, principal } = montar();
    const r = await padrao(new Request(`${BASE}/consultas`), envCom("dr@x.com", ajudantes()));
    expect(await r.text()).toBe("principal");
    expect(principal.fetch).toHaveBeenCalledOnce();
  });
});

describe("registro de cliente e validade", () => {
  it("passa clientRegistrationCallback e refreshTokenTTL de 30 dias ao provider", () => {
    const { opcoes } = montar();
    expect(opcoes.clientRegistrationCallback).toBe(conferirRegistro);
    expect(opcoes.refreshTokenTTL).toBe(30 * 24 * 60 * 60);
  });

  it.each([
    "https://claude.ai/api/mcp/auth_callback",
    "https://claude.com/api/mcp/auth_callback",
    "http://localhost:33418/callback",
    "http://127.0.0.1:5000/cb",
  ])("aceita %s", (uri) => {
    expect(redirecionamentoAceito(uri)).toBe(true);
    expect(conferirRegistro({ clientMetadata: { redirect_uris: [uri] } })).toBeUndefined();
  });

  it.each([
    "http://claude.ai/api/mcp/auth_callback",
    "https://evil.example/cb",
    "https://claude.ai.evil.example/cb",
    "https://x.claude.ai/cb",
    "https://localhost/cb",
    "http://192.168.0.2/cb",
    "https://user:senha@claude.ai/cb",
    "com.example.app:/oauth",
    "javascript:alert(1)",
    "não é url",
  ])("recusa %s com invalid_redirect_uri", (uri) => {
    expect(redirecionamentoAceito(uri)).toBe(false);
    expect(conferirRegistro({ clientMetadata: { redirect_uris: [uri] } })).toMatchObject({ code: "invalid_redirect_uri", status: 400 });
  });

  it("recusa lista vazia, ausente ou com um só endereço ruim", () => {
    expect(conferirRegistro({ clientMetadata: {} })?.code).toBe("invalid_redirect_uri");
    expect(conferirRegistro({ clientMetadata: { redirect_uris: [] } })?.code).toBe("invalid_redirect_uri");
    expect(conferirRegistro({ clientMetadata: { redirect_uris: "https://claude.ai/x" } })?.code).toBe("invalid_redirect_uri");
    expect(conferirRegistro({ clientMetadata: { redirect_uris: ["https://claude.ai/x", "https://evil.example/x"] } })?.code).toBe("invalid_redirect_uri");
  });
});

describe("/oauth/autorizar", () => {
  it("e-mail fora de AMBIANCE_EMAILS: 403, sem consentimento", async () => {
    const { padrao } = montar();
    const oauth = ajudantes();
    const r = await padrao(new Request(BASE + PEDIDO), envCom("intruso@x.com", oauth));
    expect(r.status).toBe(403);
    expect(oauth.beginConsent).not.toHaveBeenCalled();
    const corpo = new URLSearchParams({ handle: "h-123", decisao: "permitir" });
    const p = await padrao(new Request(`${BASE}/oauth/autorizar`, { method: "POST", body: corpo, headers: { Origin: BASE } }), envCom("intruso@x.com", oauth));
    expect(p.status).toBe(403);
    expect(oauth.completeAuthorization).not.toHaveBeenCalled();
  });

  it("sem sessão: guarda a volta no cookie e manda para /entrar (303)", async () => {
    const { padrao } = montar();
    const oauth = ajudantes();
    const r = await padrao(new Request(BASE + PEDIDO), envCom(null, oauth));
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe("/entrar");
    const c = r.headers.get("set-cookie") ?? "";
    expect(c).toContain(`__Host-amb_volta=${encodeURIComponent(PEDIDO)}`);
    for (const parte of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/", "Max-Age=600"]) expect(c).toContain(parte);
    expect(c.toLowerCase()).not.toContain("domain=");
    expect(oauth.parseAuthRequest).not.toHaveBeenCalled();
  });

  it("com sessão: mostra o consentimento com o handle", async () => {
    const { padrao } = montar();
    const oauth = ajudantes();
    const r = await padrao(new Request(BASE + PEDIDO), envCom("dr@x.com", oauth));
    expect(r.status).toBe(200);
    const html = await r.text();
    expect(html).toContain("Permitir que o Claude acesse suas consultas do Ambiance");
    expect(html).toContain('name="handle" value="h-123"');
    expect(html).toContain("Permitir acesso");
    expect(r.headers.get("set-cookie")).toContain("__Host-oauth-consent");
    expect(r.headers.get("x-frame-options")).toBe("DENY");
  });

  it("nome do cliente vem escapado", async () => {
    const { padrao } = montar();
    const oauth = ajudantes();
    oauth.describeConsent.mockResolvedValueOnce({
      clientId: "abc",
      clientName: '<img src=x onerror="1">',
      redirectUri: "x",
      redirectHost: "evil.example",
      redirectIsLoopback: false,
      scope: [],
    });
    const html = await (await padrao(new Request(BASE + PEDIDO), envCom("dr@x.com", oauth))).text();
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

  it("POST permitir: conclui com o e-mail como usuário e props { email }", async () => {
    const { padrao } = montar();
    const oauth = ajudantes();
    const corpo = new URLSearchParams({ handle: "h-123", decisao: "permitir" });
    const r = await padrao(
      new Request(`${BASE}/oauth/autorizar`, { method: "POST", body: corpo, headers: { Origin: BASE, "content-type": "application/x-www-form-urlencoded" } }),
      envCom("dr@x.com", oauth),
    );
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe("https://claude.ai/api/mcp/auth_callback?code=c&state=xyz");
    expect(oauth.approveConsent).toHaveBeenCalledWith(expect.any(Request), "h-123");
    expect(oauth.completeAuthorization).toHaveBeenCalledWith(
      expect.objectContaining({ request: authRequest, userId: "dr@x.com", scope: ["ambiance"], props: { email: "dr@x.com" } }),
    );
  });

  it("POST recusar: volta ao cliente com access_denied", async () => {
    const { padrao } = montar();
    const oauth = ajudantes();
    const corpo = new URLSearchParams({ handle: "h-123", decisao: "recusar" });
    const r = await padrao(
      new Request(`${BASE}/oauth/autorizar`, { method: "POST", body: corpo, headers: { Origin: BASE } }),
      envCom("dr@x.com", oauth),
    );
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toContain("error=access_denied");
    expect(oauth.completeAuthorization).not.toHaveBeenCalled();
  });

  it("POST de outra origem: 403, sem concluir", async () => {
    const { padrao } = montar();
    const oauth = ajudantes();
    const corpo = new URLSearchParams({ handle: "h-123", decisao: "permitir" });
    const r = await padrao(
      new Request(`${BASE}/oauth/autorizar`, { method: "POST", body: corpo, headers: { Origin: "https://evil.example" } }),
      envCom("dr@x.com", oauth),
    );
    expect(r.status).toBe(403);
    expect(oauth.approveConsent).not.toHaveBeenCalled();
    expect(oauth.completeAuthorization).not.toHaveBeenCalled();
  });

  it("POST sem sessão: 401, sem concluir", async () => {
    const { padrao } = montar();
    const oauth = ajudantes();
    const corpo = new URLSearchParams({ handle: "h-123", decisao: "permitir" });
    const r = await padrao(new Request(`${BASE}/oauth/autorizar`, { method: "POST", body: corpo, headers: { Origin: BASE } }), envCom(null, oauth));
    expect(r.status).toBe(401);
    expect(oauth.completeAuthorization).not.toHaveBeenCalled();
  });
});

describe("voltaDepoisDoLogin", () => {
  const com = (valor: string) => new Request(`${BASE}/`, { headers: { Cookie: `outro=1; __Host-amb_volta=${valor}` } });

  it("cookie válido: 303 para a autorização e apaga o cookie", () => {
    const r = voltaDepoisDoLogin(com(encodeURIComponent(PEDIDO)));
    expect(r?.status).toBe(303);
    expect(r?.headers.get("location")).toBe(PEDIDO);
    const c = r?.headers.get("set-cookie") ?? "";
    expect(c).toContain("__Host-amb_volta=;");
    expect(c).toContain("Secure");
    expect(c).toContain("Path=/");
    expect(c).toContain("Max-Age=0");
  });

  it("o cookie antigo amb_volta não vale mais", () => {
    const r = new Request(`${BASE}/`, { headers: { Cookie: `amb_volta=${encodeURIComponent(PEDIDO)}` } });
    expect(voltaDepoisDoLogin(r)).toBeNull();
  });

  it("sem cookie: null", () => {
    expect(voltaDepoisDoLogin(new Request(`${BASE}/`))).toBeNull();
  });

  it.each([
    "/api/hoje",
    "/oauth/autorizarX?a=1",
    "//evil.example/oauth/autorizar",
    "https://evil.example/oauth/autorizar",
    "/oauth/autorizar/../../x",
    "/oauth/autorizar\\evil",
    "%E0%A4%A",
  ])("caminho fora de /oauth/autorizar é recusado: %s", (v) => {
    const valor = v.startsWith("%") ? v : encodeURIComponent(v);
    expect(voltaDepoisDoLogin(com(valor))).toBeNull();
  });

  it("autorização sem sessão com caminho estranho não grava cookie", async () => {
    const { padrao } = montar();
    const r = await padrao(new Request(`${BASE}/oauth/autorizar/../../x`), envCom(null, ajudantes()));
    // O URL normaliza para /x: não é a autorização, vai para o principal.
    expect(r.headers.get("set-cookie")).toBeNull();
  });
});

describe("/mcp com token", () => {
  it("cria um servidor por pedido com o e-mail das props", async () => {
    const { opcoes } = montar();
    const env = envCom("dr@x.com", ajudantes());
    const c = { ...ctx, props: { email: "dr@x.com" } } as unknown as ExecutionContext;
    const r = await opcoes.apiHandler.fetch(new Request(`${BASE}/mcp`, { method: "POST" }), env, c);
    expect(await r.text()).toBe("mcp");
    expect(capturado.handler).toHaveBeenCalledOnce();
    const [fabrica, op] = capturado.handler.mock.calls[0] as [() => unknown, { route: string }];
    expect(op.route).toBe("/mcp");
    fabrica();
    expect(criarServidorMcp).toHaveBeenCalledWith(env, "dr@x.com");
  });

  it("e-mail das props fora da lista: 403", async () => {
    const { opcoes } = montar();
    const c = { ...ctx, props: { email: "intruso@x.com" } } as unknown as ExecutionContext;
    const r = await opcoes.apiHandler.fetch(new Request(`${BASE}/mcp`, { method: "POST" }), envCom("dr@x.com", ajudantes()), c);
    expect(r.status).toBe(403);
    expect(capturado.handler).not.toHaveBeenCalled();
  });

  it("sem e-mail nas props: 401", async () => {
    const { opcoes } = montar();
    const r = await opcoes.apiHandler.fetch(new Request(`${BASE}/mcp`, { method: "POST" }), envCom(null, ajudantes()), ctx);
    expect(r.status).toBe(401);
    expect(capturado.handler).not.toHaveBeenCalled();
  });
});
