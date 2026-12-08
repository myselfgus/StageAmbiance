import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { decidirAcesso, lerAcesso, linkSeguro, respostaDaSala } from "../src/paciente/acesso";
const gravar = vi.hoisted(() => ({ gravarAoEntrar: vi.fn(async (_e: unknown, _c: string, _s: string) => ({ gravando: true })) }));
vi.mock("../src/nucleo/consultas", () => gravar);
import { rotearPaciente, type ContextoPaciente } from "../src/paciente/rotas";

const ORIGEM = "https://paciente.exemplo";
const BASE = "/conta/ambiance";
const CTX: ContextoPaciente = { userId: "u-marina-01", base: BASE };
const SALA = "bbbb1111-2222-3333-4444-555566667777";

interface Falsos {
  room?: (userId: string) => Promise<{ meetingId: string; joinUrl: string } | null>;
  access?: (meetingId: string) => Promise<unknown>;
  joinToken?: (meetingId: string) => Promise<{ token: string; name?: string; userId?: string } | null>;
  registrar?: (id: string, dados: Record<string, unknown>) => Promise<unknown>;
}

const PODE = {
  allowed: true,
  source: "appointment",
  room_closed: false,
  appointment_id: "apt-123456",
  payment_status: "paid",
  require_payment: true,
  pay_url: null,
  amount_label: "R$ 350,00",
  title: "Consulta",
  starts_at: "2026-12-06T13:30:00.000Z",
  person_name: "Marina Alves",
};

function envFalso(f: Falsos = {}) {
  const chamadas = { room: [] as string[], access: [] as string[], joinToken: [] as string[], registrar: [] as [string, Record<string, unknown>][], assets: [] as string[] };
  const env = {
    PROFISSIONAL_TRATAMENTO: "Dr. Gustavo",
    PROFISSIONAL_INICIAIS: "GM",
    TIMEZONE: "America/Sao_Paulo",
    CLIENTES: {
      room: async (u: string) => {
        chamadas.room.push(u);
        return f.room ? f.room(u) : { meetingId: SALA, joinUrl: "x" };
      },
      joinToken: async (m: string) => {
        chamadas.joinToken.push(m);
        return f.joinToken ? f.joinToken(m) : { token: "tok-paciente", name: "Marina", userId: CTX.userId };
      },
    },
    AGENDA: {
      meetingAccess: async (m: string) => {
        chamadas.access.push(m);
        return f.access ? f.access(m) : PODE;
      },
      registrarSessao: async (id: string, dados: Record<string, unknown>) => {
        chamadas.registrar.push([id, dados]);
        return f.registrar ? f.registrar(id, dados) : {};
      },
    },
    ASSETS: {
      fetch: async (r: Request) => {
        const p = new URL(r.url).pathname;
        chamadas.assets.push(p);
        // O ASSETS tira o ".html" do endereço com um redirecionamento.
        if (p === "/paciente.html") return new Response(null, { status: 307, headers: { location: "/paciente" } });
        if (p === "/paciente") return new Response('<base href="__BASE__"><meta content="__PROFISSIONAL__">', { headers: { "content-type": "text/html" } });
        if (p === "/paciente.js" || p === "/paciente.css" || p === "/paciente.js.map" || p.startsWith("/ds/filete/")) return new Response("ok", { status: 200 });
        return new Response("não", { status: 404 });
      },
    },
  };
  return { env: env as unknown as Env, chamadas };
}

function pedido(caminho: string, init: RequestInit & { headers?: Record<string, string> } = {}): Request {
  return new Request(ORIGEM + BASE + (caminho === "/" ? "/" : caminho), init);
}

async function rota(env: Env, caminho: string, init: RequestInit & { headers?: Record<string, string> } = {}) {
  return rotearPaciente(pedido(caminho, init), env, CTX, caminho);
}

const postMesmaOrigem = { method: "POST", headers: { Origin: ORIGEM, "content-type": "application/json" }, body: "{}" };

let logs: string[] = [];
beforeEach(() => {
  logs = [];
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(" ")));
});
afterEach(() => vi.restoreAllMocks());

describe("decisão de acesso (mesma ordem do dr-teleconsulta)", () => {
  it("sem resposta ou resposta estranha → verificando", () => {
    expect(decidirAcesso(lerAcesso(null))).toBe("verificando");
    expect(decidirAcesso(lerAcesso(undefined))).toBe("verificando");
    expect(decidirAcesso(lerAcesso("sim"))).toBe("verificando");
    expect(decidirAcesso(lerAcesso({ aguardando_medico: true }))).toBe("verificando");
  });
  it("aguardando o médico → espera (pelo campo ou pela origem), antes de sala fechada e pagamento", () => {
    expect(decidirAcesso(lerAcesso({ allowed: false, aguardando_medico: true }))).toBe("espera");
    expect(decidirAcesso(lerAcesso({ allowed: false, source: "aguardando_medico", room_closed: true }))).toBe("espera");
  });
  it("sala fechada → fechada, antes do pagamento", () => {
    expect(decidirAcesso(lerAcesso({ allowed: false, room_closed: true }))).toBe("fechada");
    expect(decidirAcesso(lerAcesso({ allowed: true, room_closed: true }))).toBe("fechada");
  });
  it("sem permissão → pagamento; com permissão → pode entrar", () => {
    expect(decidirAcesso(lerAcesso({ allowed: false, require_payment: true, payment_status: "pending" }))).toBe("pagamento");
    expect(decidirAcesso(lerAcesso(PODE))).toBe("pode_entrar");
  });
  it("só links https chegam à tela", () => {
    expect(linkSeguro("https://pagar.exemplo/x?y=1")).toBe("https://pagar.exemplo/x?y=1");
    expect(linkSeguro("http://pagar.exemplo/x")).toBeNull();
    expect(linkSeguro("javascript:alert(1)")).toBeNull();
    expect(linkSeguro("não é link")).toBeNull();
    expect(linkSeguro(null)).toBeNull();
  });
  it("resposta do pagamento traz link e valor; hora em São Paulo", () => {
    const r = respostaDaSala(lerAcesso({ ...PODE, allowed: false, pay_url: "https://pagar.exemplo/abc", amount_label: "R$ 350,00" }), {
      medico: "Dr. Gustavo",
      fuso: "America/Sao_Paulo",
      agora: new Date("2026-12-06T12:00:00.000Z"),
    });
    expect(r).toMatchObject({ estado: "pagamento", hora: "10:30", data: "6/12", hoje: true, pagamento: { link: "https://pagar.exemplo/abc", valor: "R$ 350,00" } });
    expect(JSON.stringify(r)).not.toContain("Marina");
  });
  it("consulta de outro dia não é 'hoje'", () => {
    const r = respostaDaSala(lerAcesso({ ...PODE, starts_at: "2026-12-08T13:30:00.000Z" }), {
      medico: "Dr. Gustavo",
      fuso: "America/Sao_Paulo",
      agora: new Date("2026-12-06T12:00:00.000Z"),
    });
    expect(r).toMatchObject({ estado: "pode_entrar", hora: "10:30", data: "8/12", hoje: false });
    expect(r.pagamento).toBeUndefined();
  });
});

describe("GET api/sala", () => {
  it("usa só o userId de quem chama, nunca o do pedido", async () => {
    const { env, chamadas } = envFalso();
    const req = new Request(ORIGEM + BASE + "/api/sala?userId=u-outro-99", { headers: { "x-user-id": "u-outro-99" } });
    const ok = await rotearPaciente(req, env, CTX, "/api/sala");
    expect(ok.status).toBe(200);
    expect(chamadas.room).toEqual([CTX.userId]);
    expect(chamadas.access).toEqual([SALA]);
  });
  it("pode entrar", async () => {
    const { env } = envFalso();
    const r = await rota(env, "/api/sala");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await r.json()).toMatchObject({ estado: "pode_entrar", titulo: "Consulta", hora: "10:30" });
  });
  it("sem sala → sem_consulta, sem perguntar à agenda", async () => {
    const { env, chamadas } = envFalso({ room: async () => null });
    expect(await (await rota(env, "/api/sala")).json()).toMatchObject({ estado: "sem_consulta" });
    expect(chamadas.access).toEqual([]);
  });
  it("cadastro fora do ar → verificando", async () => {
    const { env } = envFalso({ room: async () => Promise.reject(new Error("caiu")) });
    expect(await (await rota(env, "/api/sala")).json()).toMatchObject({ estado: "verificando" });
  });
  it("agenda sem resposta ou com erro → verificando", async () => {
    expect(await (await rota(envFalso({ access: async () => null }).env, "/api/sala")).json()).toMatchObject({ estado: "verificando" });
    expect(await (await rota(envFalso({ access: async () => Promise.reject(new Error("x")) }).env, "/api/sala")).json()).toMatchObject({ estado: "verificando" });
  });
  it("cada situação da agenda", async () => {
    const casos: [unknown, string][] = [
      [{ ...PODE, allowed: false, aguardando_medico: true, source: "aguardando_medico" }, "espera"],
      [{ ...PODE, room_closed: true }, "fechada"],
      [{ ...PODE, allowed: false, pay_url: "https://pagar.exemplo/1" }, "pagamento"],
      [PODE, "pode_entrar"],
    ];
    for (const [payload, estado] of casos) {
      const corpo = (await (await rota(envFalso({ access: async () => payload }).env, "/api/sala")).json()) as Record<string, unknown>;
      expect(corpo.estado).toBe(estado);
      expect(typeof corpo.mensagem).toBe("string");
      expect(JSON.stringify(corpo)).not.toMatch(/Marina|appointment|apt-123456|source|meeting/i);
    }
  });
  it("só GET", async () => {
    const r = await rota(envFalso().env, "/api/sala", postMesmaOrigem);
    expect(r.status).toBe(405);
    expect(r.headers.get("allow")).toBe("GET");
  });
});

describe("POST api/na-sala", () => {
  it("paciente na sala da consulta liberada: pede para gravar com a sessão", async () => {
    gravar.gravarAoEntrar.mockClear();
    const { env } = envFalso();
    const r = await rota(env, "/api/na-sala", { ...postMesmaOrigem, body: JSON.stringify({ rtkSessionId: "0f1e2d3c-aaaa-bbbb-cccc-1234567890ab" }) });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ gravando: true });
    expect(gravar.gravarAoEntrar).toHaveBeenCalledWith(env, "apt-123456", "0f1e2d3c-aaaa-bbbb-cccc-1234567890ab");
  });
  it("sessão inválida, sem sala ou outra origem: não grava", async () => {
    gravar.gravarAoEntrar.mockClear();
    expect((await rota(envFalso().env, "/api/na-sala", { ...postMesmaOrigem, body: JSON.stringify({ rtkSessionId: "a b" }) })).status).toBe(400);
    const semSala = await rota(envFalso({ room: async () => null }).env, "/api/na-sala", { ...postMesmaOrigem, body: JSON.stringify({ rtkSessionId: "sess-000001" }) });
    expect(await semSala.json()).toEqual({ gravando: false });
    const fora = await rota(envFalso().env, "/api/na-sala", { method: "POST", headers: { Origin: "https://outro.exemplo" }, body: "{}" });
    expect(fora.status).toBe(403);
    expect((await rota(envFalso().env, "/api/na-sala", { method: "GET" })).status).toBe(405);
    expect(gravar.gravarAoEntrar).not.toHaveBeenCalled();
  });
});

describe("POST api/entrar", () => {
  it("entra: confere de novo, pega a entrada do paciente e registra a primeira entrada", async () => {
    const { env, chamadas } = envFalso();
    const r = await rota(env, "/api/entrar", { ...postMesmaOrigem, body: JSON.stringify({ userId: "u-outro-99", meetingId: "outra-sala-123" }) });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ meetingId: SALA, authToken: "tok-paciente" });
    expect(chamadas.room).toEqual([CTX.userId]);
    expect(chamadas.access).toEqual([SALA]);
    expect(chamadas.joinToken).toEqual([SALA]);
    expect(chamadas.registrar).toHaveLength(1);
    const [id, dados] = chamadas.registrar[0]!;
    expect(id).toBe("apt-123456");
    expect(Object.keys(dados)).toEqual(["patientJoinedAt"]);
    expect(new Date(String(dados.patientJoinedAt)).toISOString()).toBe(dados.patientJoinedAt);
  });
  it("joinToken null → erro claro, sem registrar entrada", async () => {
    const { env, chamadas } = envFalso({ joinToken: async () => null });
    const r = await rota(env, "/api/entrar", postMesmaOrigem);
    expect(r.status).toBe(502);
    expect(await r.json()).toMatchObject({ erro: "Não deu para abrir a sua entrada. Tente de novo.", codigo: "sem_entrada" });
    expect(chamadas.registrar).toEqual([]);
  });
  it("joinToken com erro → o mesmo erro claro", async () => {
    const r = await rota(envFalso({ joinToken: async () => Promise.reject(new Error("rtk 500")) }).env, "/api/entrar", postMesmaOrigem);
    expect(r.status).toBe(502);
    expect(((await r.json()) as { erro: string }).erro).toBe("Não deu para abrir a sua entrada. Tente de novo.");
  });
  it("entrada de outro paciente não é entregue", async () => {
    const r = await rota(envFalso({ joinToken: async () => ({ token: "tok-de-outro", userId: "u-outro-99" }) }).env, "/api/entrar", postMesmaOrigem);
    expect(r.status).toBe(502);
    expect(await r.text()).not.toContain("tok-de-outro");
  });
  it("entrada sem userId (ou vazio) também não é entregue", async () => {
    for (const userId of [undefined, "", null]) {
      const { env, chamadas } = envFalso({ joinToken: async () => ({ token: "tok-sem-dono", ...(userId === undefined ? {} : { userId: userId as string }) }) });
      const r = await rota(env, "/api/entrar", postMesmaOrigem);
      expect(r.status).toBe(502);
      expect(await r.text()).not.toContain("tok-sem-dono");
      expect(chamadas.registrar).toEqual([]);
    }
  });
  it("falha ao registrar a entrada não impede de entrar", async () => {
    const r = await rota(envFalso({ registrar: async () => Promise.reject(new Error("d1")) }).env, "/api/entrar", postMesmaOrigem);
    expect(r.status).toBe(200);
  });
  it("situação que não deixa entrar volta com a sala para a tela trocar", async () => {
    const casos: [unknown, number, string][] = [
      [{ ...PODE, allowed: false, aguardando_medico: true }, 409, "espera"],
      [{ ...PODE, room_closed: true }, 409, "fechada"],
      [{ ...PODE, allowed: false, pay_url: "https://pagar.exemplo/1" }, 409, "pagamento"],
      [null, 503, "verificando"],
    ];
    for (const [payload, status, estado] of casos) {
      const { env, chamadas } = envFalso({ access: async () => payload });
      const r = await rota(env, "/api/entrar", postMesmaOrigem);
      expect(r.status).toBe(status);
      const corpo = (await r.json()) as { codigo: string; sala: { estado: string } };
      expect(corpo.codigo).toBe(estado);
      expect(corpo.sala.estado).toBe(estado);
      expect(chamadas.joinToken).toEqual([]);
    }
  });
  it("sem sala → sem_consulta", async () => {
    const r = await rota(envFalso({ room: async () => null }).env, "/api/entrar", postMesmaOrigem);
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ codigo: "sem_consulta" });
  });
  it("pedido de outra origem é recusado", async () => {
    const { env, chamadas } = envFalso();
    const r = await rota(env, "/api/entrar", { method: "POST", headers: { Origin: "https://outro.exemplo" }, body: "{}" });
    expect(r.status).toBe(403);
    expect(chamadas.room).toEqual([]);
    const semOrigem = await rota(env, "/api/entrar", { method: "POST", body: "{}" });
    expect(semOrigem.status).toBe(403);
    const mesmoSite = await rota(env, "/api/entrar", { method: "POST", headers: { "Sec-Fetch-Site": "same-origin" }, body: "{}" });
    expect(mesmoSite.status).toBe(200);
  });
  it("só POST", async () => {
    const r = await rota(envFalso().env, "/api/entrar");
    expect(r.status).toBe(405);
    expect(r.headers.get("allow")).toBe("POST");
  });
  it("nenhum dado pessoal nos logs", async () => {
    await rota(envFalso({ joinToken: async () => ({ token: "t", userId: "u-outro-99" }) }).env, "/api/entrar", postMesmaOrigem);
    await rota(envFalso({ registrar: async () => Promise.reject(new Error("d1")) }).env, "/api/entrar", postMesmaOrigem);
    await rota(envFalso({ access: async () => Promise.reject(new Error("x")) }).env, "/api/sala");
    expect(logs.length).toBeGreaterThan(0);
    for (const l of logs) {
      expect(l).not.toContain(CTX.userId);
      expect(l).not.toContain("u-outro-99");
      expect(l).not.toContain("Marina");
      expect(() => JSON.parse(l)).not.toThrow();
    }
  });
});

describe("página e estáticos", () => {
  it("GET / serve a página com a base e o profissional (seguindo o redirecionamento do ASSETS)", async () => {
    const { env, chamadas } = envFalso();
    const r = await rota(env, "/");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/html");
    const html = await r.text();
    expect(html).toContain(`<base href="${BASE}/">`);
    expect(html).not.toContain("__BASE__");
    expect(html).toContain("&quot;tratamento&quot;:&quot;Dr. Gustavo&quot;");
    expect(chamadas.assets).toEqual(["/paciente.html", "/paciente"]);
    expect(chamadas.room).toEqual([]);
  });
  it("HEAD / sem corpo", async () => {
    const r = await rota(envFalso().env, "/", { method: "HEAD" });
    expect(r.status).toBe(200);
    expect(await r.text()).toBe("");
  });
  it("lista fechada de estáticos", async () => {
    const { env } = envFalso();
    for (const c of ["/paciente.js", "/paciente.js.map", "/paciente.css", "/ds/filete/tokens.css", "/ds/filete/components/bundle.js", "/ds/filete/fonts/Lexend-Latin.woff2"]) {
      expect((await rota(env, c)).status, c).toBe(200);
    }
    const icone = await rota(env, "/icone.svg");
    expect(icone.status).toBe(200);
    expect(icone.headers.get("content-type")).toContain("svg");
  });
  it("todo o resto é 404, incluindo as rotas do médico", async () => {
    const { env, chamadas } = envFalso();
    for (const c of [
      "/index.html",
      "/app.js",
      "/app.css",
      "/paciente.html",
      "/inicio",
      "/consultas",
      "/consulta/abc123",
      "/api/hoje",
      "/api/consultas/abc123/abrir",
      "/api/sugestoes",
      "/api",
      "/api/",
      "/api/sala/",
      "/mcp",
      "/entrar",
      "/health",
      "/previa.png",
      "/ds/filete/../app.js",
      "/ds/filete/./tokens.css",
      "/ds/outro/tokens.css",
      "/ds/filete/",
      "/ds/filete/%2e%2e/app.js",
    ]) {
      expect((await rota(env, c)).status, c).toBe(404);
    }
    expect(chamadas.room).toEqual([]);
  });
  it("estático não aceita escrita", async () => {
    const r = await rota(envFalso().env, "/paciente.js", postMesmaOrigem);
    expect(r.status).toBe(405);
    const raiz = await rota(envFalso().env, "/", postMesmaOrigem);
    expect(raiz.status).toBe(405);
  });
});
