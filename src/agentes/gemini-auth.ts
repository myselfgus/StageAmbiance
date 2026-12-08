/**
 * Autenticação e endereço do Gemini na Vertex: a mesma chave (GEMINI_API_KEY, Secrets Store) e o
 * mesmo endereço do DoctorAgent no dr-doctor (src/gemini.ts de lá). A chave pode ser conta de
 * serviço (JSON), token do AI Gateway (cfut_), token OAuth (ya29.) ou chave de API.
 */
import type { Env } from "../env";

const TOKEN_MARGEM_MS = 5 * 60_000;
let tokenConta: { valor: string; ate: number; de: string } | null = null;

function base64Url(s: string): string {
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function oauthDeContaDeServico(json: string): Promise<string> {
  const agora = Date.now();
  if (tokenConta && tokenConta.de === json && tokenConta.ate > agora + TOKEN_MARGEM_MS) return tokenConta.valor;
  const sa = JSON.parse(json) as { client_email: string; private_key: string; token_uri?: string };
  const seg = Math.floor(agora / 1000);
  const cab = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const corpo = base64Url(
    JSON.stringify({
      iss: sa.client_email,
      scope: "https://www.googleapis.com/auth/cloud-platform",
      aud: sa.token_uri ?? "https://oauth2.googleapis.com/token",
      iat: seg,
      exp: seg + 3600,
    }),
  );
  const pem = sa.private_key.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "").replace(/\s+/g, "");
  const chave = await crypto.subtle.importKey(
    "pkcs8",
    Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", chave, new TextEncoder().encode(`${cab}.${corpo}`)));
  let s = "";
  for (const b of sig) s += String.fromCharCode(b);
  const jwt = `${cab}.${corpo}.${base64Url(s)}`;
  const res = await fetch(sa.token_uri ?? "https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }),
  });
  const j = (await res.json()) as { access_token?: string; expires_in?: number; error_description?: string };
  if (!j.access_token) throw new Error(`OAuth Google: ${j.error_description ?? res.status}`);
  tokenConta = { valor: j.access_token, ate: agora + (j.expires_in ?? 3600) * 1000, de: json };
  return j.access_token;
}

/** Cabeçalhos de autenticação da Vertex, conforme o tipo da chave guardada. */
export async function autenticacaoGemini(env: Env): Promise<Record<string, string>> {
  const k = (await env.GEMINI_API_KEY.get()).trim();
  if (k.startsWith("{")) return { Authorization: `Bearer ${await oauthDeContaDeServico(k)}` };
  if (k.startsWith("cfut_")) return { "cf-aig-authorization": `Bearer ${k}` };
  if (k.startsWith("ya29.")) return { Authorization: `Bearer ${k}` };
  return { "x-goog-api-key": k };
}

/** Base dos modelos do Google na Vertex: <base>/v1/projects/<projeto>/locations/global/publishers/google. */
export function baseVertex(env: Env): string {
  const base = (env.GEMINI_API_BASE || "https://aiplatform.googleapis.com").replace(/\/+$/, "");
  const projeto = env.GCP_PROJECT_ID || "zerozero44";
  return `${base}/v1/projects/${projeto}/locations/global/publishers/google`;
}

/** fetch para o provedor do Google: tira a chave de API que ele põe e usa a autenticação da Vertex. */
export function fetchVertex(env: Env): typeof fetch {
  return async (entrada, init) => {
    const h = new Headers(init?.headers);
    h.delete("x-goog-api-key");
    for (const [k, v] of Object.entries(await autenticacaoGemini(env))) h.set(k, v);
    return fetch(entrada, { ...init, headers: h });
  };
}
