import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import {
  ErroRtk,
  adicionarParticipante,
  apagarParticipante,
  limparCachePresets,
  participanteDaSala,
  participantesDaSessao,
  presetExiste,
  renovarToken,
  sessaoAtiva,
} from "../src/rtk";

const BASE = "https://api.cloudflare.com/client/v4/accounts/conta123/realtime/kit/app-456";

function env(extra: Partial<Env> = {}): Env {
  return {
    CLOUDFLARE_ACCOUNT_ID: "conta123",
    RTK_APP_ID: "app-456",
    CLOUDFLARE_API_EMAIL: "medico@exemplo.com",
    CLOUDFLARE_API_KEY: "chave-secreta-123",
    ...extra,
  } as Env;
}

function resposta(status: number, corpo: unknown): Response {
  return new Response(corpo === undefined ? null : JSON.stringify(corpo), { status, headers: { "content-type": "application/json" } });
}

let chamadas: Array<{ url: string; init: RequestInit }>;
let fila: Array<Response | Error>;

beforeEach(() => {
  chamadas = [];
  fila = [];
  limparCachePresets();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      chamadas.push({ url: String(url), init });
      const r = fila.shift();
      if (!r) throw new Error("sem resposta preparada");
      if (r instanceof Error) throw r;
      return r;
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("adicionarParticipante", () => {
  it("cria com preset e custom id e devolve id e token", async () => {
    fila.push(resposta(201, { success: true, data: { id: "par-1", token: "tok-1", preset_name: "Ambiance_agente" } }));
    const r = await adicionarParticipante(env(), "mtg-abcdef", { nome: "Agente do profissional", preset: "Ambiance_agente", customId: "agente-prof-0a1b2c3d" });
    expect(r).toEqual({ id: "par-1", token: "tok-1" });
    const c = chamadas[0]!;
    expect(c.url).toBe(`${BASE}/meetings/mtg-abcdef/participants`);
    expect(c.init.method).toBe("POST");
    const h = c.init.headers as Record<string, string>;
    expect(h["X-Auth-Email"]).toBe("medico@exemplo.com");
    expect(h["X-Auth-Key"]).toBe("chave-secreta-123");
    expect(h["Content-Type"]).toBe("application/json");
    expect(JSON.parse(String(c.init.body))).toEqual({ name: "Agente do profissional", preset_name: "Ambiance_agente", custom_participant_id: "agente-prof-0a1b2c3d" });
    expect(c.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("erro da API vira ErroRtk com status e mensagem curta, sem segredo", async () => {
    fila.push(resposta(422, { success: false, error: { code: 422, message: "Preset not found" } }));
    const e = await adicionarParticipante(env(), "mtg-abcdef", { nome: "x", preset: "Nenhum", customId: "agente-pac-00000000" }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ErroRtk);
    expect((e as ErroRtk).status).toBe(422);
    expect((e as ErroRtk).message).toContain("422");
    expect((e as ErroRtk).message).toContain("Preset not found");
    expect((e as ErroRtk).message).not.toContain("chave-secreta-123");
    expect((e as ErroRtk).message).not.toContain("medico@exemplo.com");
  });

  it("lê errors[0].message do envelope da Cloudflare", async () => {
    fila.push(resposta(403, { success: false, errors: [{ code: 10000, message: "Authentication error" }] }));
    await expect(adicionarParticipante(env(), "mtg-abcdef", { nome: "x", preset: "p", customId: "c" })).rejects.toThrow(/403: Authentication error/);
  });

  it("sem segredos lança erro claro e não chama a API", async () => {
    await expect(adicionarParticipante(env({ CLOUDFLARE_API_KEY: undefined }), "mtg-abcdef", { nome: "x", preset: "p", customId: "c" })).rejects.toThrow(
      /CLOUDFLARE_API_TOKEN \(ou CLOUDFLARE_API_EMAIL e CLOUDFLARE_API_KEY\)/,
    );
    expect(chamadas).toHaveLength(0);
  });

  it("com CLOUDFLARE_API_TOKEN usa Bearer e não manda a chave global", async () => {
    fila.push(resposta(201, { success: true, data: { id: "par-1", token: "tok-1" } }));
    await adicionarParticipante(env({ CLOUDFLARE_API_TOKEN: " token-realtime " }), "mtg-abcdef", { nome: "x", preset: "p", customId: "c" });
    const h = chamadas[0]!.init.headers as Record<string, string>;
    expect(h.Authorization).toBe("Bearer token-realtime");
    expect(h["X-Auth-Email"]).toBeUndefined();
    expect(h["X-Auth-Key"]).toBeUndefined();
  });

  it("só com o token (sem e-mail e chave) funciona", async () => {
    fila.push(resposta(201, { success: true, data: { id: "par-1", token: "tok-1" } }));
    const e = env({ CLOUDFLARE_API_TOKEN: "token-realtime", CLOUDFLARE_API_EMAIL: undefined, CLOUDFLARE_API_KEY: undefined });
    await expect(adicionarParticipante(e, "mtg-abcdef", { nome: "x", preset: "p", customId: "c" })).resolves.toEqual({ id: "par-1", token: "tok-1" });
    expect((chamadas[0]!.init.headers as Record<string, string>).Authorization).toBe("Bearer token-realtime");
  });

  it("erro com token não põe o token na mensagem", async () => {
    fila.push(resposta(403, { success: false, errors: [{ code: 10000, message: "Authentication error" }] }));
    const erro = await adicionarParticipante(env({ CLOUDFLARE_API_TOKEN: "token-realtime" }), "mtg-abcdef", { nome: "x", preset: "p", customId: "c" }).catch((x: unknown) => x);
    expect((erro as Error).message).not.toContain("token-realtime");
  });

  it("resposta sem token é erro", async () => {
    fila.push(resposta(200, { success: true, data: { id: "par-1" } }));
    await expect(adicionarParticipante(env(), "mtg-abcdef", { nome: "x", preset: "p", customId: "c" })).rejects.toThrow(/sem id ou token/);
  });

  it("meetingId com caractere estranho é recusado antes da API", async () => {
    await expect(adicionarParticipante(env(), "../apps", { nome: "x", preset: "p", customId: "c" })).rejects.toThrow(/meetingId inválido/);
    expect(chamadas).toHaveLength(0);
  });

  it("tempo esgotado vira ErroRtk status 0", async () => {
    const t = new Error("timeout");
    t.name = "TimeoutError";
    fila.push(t);
    const e = await adicionarParticipante(env(), "mtg-abcdef", { nome: "x", preset: "p", customId: "c" }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ErroRtk);
    expect((e as ErroRtk).status).toBe(0);
    expect((e as ErroRtk).message).toMatch(/sem resposta/);
  });
});

describe("apagarParticipante", () => {
  it("DELETE no participante; 404 conta como apagado", async () => {
    fila.push(resposta(200, { success: true, data: {} }), resposta(404, { success: false, error: { message: "not found" } }));
    await apagarParticipante(env(), "mtg-abcdef", "par-1");
    await apagarParticipante(env(), "mtg-abcdef", "par-2");
    expect(chamadas[0]!.url).toBe(`${BASE}/meetings/mtg-abcdef/participants/par-1`);
    expect(chamadas[0]!.init.method).toBe("DELETE");
    expect(chamadas[0]!.init.body).toBeUndefined();
  });

  it("500 lança", async () => {
    fila.push(resposta(500, { success: false, error: { message: "boom" } }));
    await expect(apagarParticipante(env(), "mtg-abcdef", "par-1")).rejects.toThrow(/500: boom/);
  });
});

describe("renovarToken e participanteDaSala", () => {
  it("renova pelo POST .../token", async () => {
    fila.push(resposta(200, { success: true, data: { token: "novo", expires_on: "x", not_before: "y" } }));
    expect(await renovarToken(env(), "mtg-abcdef", "par-1")).toBe("novo");
    expect(chamadas[0]!.url).toBe(`${BASE}/meetings/mtg-abcdef/participants/par-1/token`);
    expect(chamadas[0]!.init.method).toBe("POST");
  });

  it("detalhe do participante traz preset e custom id; 404 = null", async () => {
    fila.push(
      resposta(200, { success: true, data: { id: "par-1", custom_participant_id: "host-gustavo-1a2b", preset_name: "Monochro", name: "Dr." } }),
      resposta(404, { success: false, error: { message: "not found" } }),
    );
    expect(await participanteDaSala(env(), "mtg-abcdef", "par-1")).toEqual({ id: "par-1", customId: "host-gustavo-1a2b", preset: "Monochro", nome: "Dr." });
    expect(await participanteDaSala(env(), "mtg-abcdef", "par-9")).toBeNull();
  });
});

describe("presetExiste", () => {
  it("busca por nome, confere o nome exato e guarda por 10 min", async () => {
    fila.push(resposta(200, { success: true, data: [{ id: "1", name: "Ambiance_agente_velho" }, { id: "2", name: "Ambiance_agente" }], paging: {} }));
    expect(await presetExiste(env(), "Ambiance_agente")).toBe(true);
    expect(await presetExiste(env(), "Ambiance_agente")).toBe(true);
    expect(chamadas).toHaveLength(1);
    const u = new URL(chamadas[0]!.url);
    expect(u.origin + u.pathname).toBe(`${BASE}/presets`);
    expect(u.searchParams.get("search")).toBe("Ambiance_agente");
  });

  it("nome parecido não conta; o não também fica guardado", async () => {
    fila.push(resposta(200, { success: true, data: [{ id: "1", name: "Ambiance_agente_velho" }] }));
    expect(await presetExiste(env(), "Ambiance_agente")).toBe(false);
    expect(await presetExiste(env(), "Ambiance_agente")).toBe(false);
    expect(chamadas).toHaveLength(1);
  });

  it("o cache expira", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-06T10:00:00Z"));
      fila.push(resposta(200, { data: [] }), resposta(200, { data: [{ name: "Ambiance_voz" }] }));
      expect(await presetExiste(env(), "Ambiance_voz")).toBe(false);
      vi.setSystemTime(new Date("2026-12-06T10:11:00Z"));
      expect(await presetExiste(env(), "Ambiance_voz")).toBe(true);
      expect(chamadas).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("erro da API não vai para o cache", async () => {
    fila.push(resposta(500, { error: { message: "x" } }), resposta(200, { data: [{ name: "Ambiance_voz" }] }));
    await expect(presetExiste(env(), "Ambiance_voz")).rejects.toThrow();
    expect(await presetExiste(env(), "Ambiance_voz")).toBe(true);
  });
});

describe("sessão", () => {
  it("sessaoAtiva: dados da sessão ou null sem sessão (404)", async () => {
    fila.push(
      resposta(200, { success: true, data: { id: "ses-1", status: "LIVE", live_participants: 3, started_at: "2026-12-06T13:00:00Z" } }),
      resposta(404, { success: false, error: { code: 404, message: "No active session found" } }),
    );
    expect(await sessaoAtiva(env(), "mtg-abcdef")).toEqual({ id: "ses-1", status: "LIVE", participantesAoVivo: 3, iniciadaEm: "2026-12-06T13:00:00Z" });
    expect(await sessaoAtiva(env(), "mtg-abcdef")).toBeNull();
    expect(chamadas[0]!.url).toBe(`${BASE}/meetings/mtg-abcdef/active-session`);
  });

  it("participantesDaSessao lê custom id, preset e saída", async () => {
    fila.push(
      resposta(200, {
        success: true,
        data: {
          participants: [
            { custom_participant_id: "host-x-1", preset_name: "Monochro", joined_at: "a", left_at: null },
            { custom_participant_id: "agente-prof-1", preset_name: "Ambiance_agente", joined_at: "b", left_at: "c" },
          ],
        },
      }),
    );
    expect(await participantesDaSessao(env(), "ses-1")).toEqual([
      { customId: "host-x-1", preset: "Monochro", entrouEm: "a", saiuEm: null },
      { customId: "agente-prof-1", preset: "Ambiance_agente", entrouEm: "b", saiuEm: "c" },
    ]);
    expect(new URL(chamadas[0]!.url).pathname).toBe("/client/v4/accounts/conta123/realtime/kit/app-456/sessions/ses-1/participants");
  });
});
