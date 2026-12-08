/**
 * Bindings do worker s-ambiance (espelha wrangler.jsonc). Os serviços vêm como `Service` cru; os
 * tipos dos métodos ficam em servicos.ts, que é por onde todo o código chama os outros workers.
 */
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

export interface Env {
  ASSETS: Fetcher;
  AI: Ai;
  /** Chave do Gemini na Vertex (a mesma do DoctorAgent no dr-doctor). */
  GEMINI_API_KEY: SecretsStoreSecret;

  UAE: Service;
  AGENDA: Service;
  TELE: Service;
  CLIENTES: Service;
  WTM: Service;
  WTM_HTTP: Fetcher;
  WSM: Service;
  DOCTOR: Service;

  COPIA: R2Bucket;
  BUCKET: R2Bucket;
  OAUTH_KV: KVNamespace;

  /** SessaoWorkflow do dr-clientes (só leitura do estado das instâncias). */
  SESSAO?: Workflow;

  AmbiAgent: DurableObjectNamespace;
  SalaAgent: DurableObjectNamespace;

  /** Posto pelo OAuthProvider em cada pedido (rotas de autorização). */
  OAUTH_PROVIDER?: OAuthHelpers;

  TIMEZONE: string;
  /** E-mails (minúsculas, separados por vírgula) que podem usar o Ambiance do profissional. */
  AMBIANCE_EMAILS: string;
  PROFISSIONAL: string;
  PROFISSIONAL_NOME: string;
  PROFISSIONAL_TRATAMENTO: string;
  PROFISSIONAL_INICIAIS: string;
  CLOUDFLARE_ACCOUNT_ID: string;
  RTK_APP_ID: string;
  PRESET_MEDICO: string;
  PRESET_PACIENTE: string;
  PRESET_VOZ: string;
  PRESET_VIDEO: string;
  PRESET_AGENTE: string;
  TRANSCRICAO_AGENTES: "ligada" | "desligada" | string;
  COPIA_MINUTOS: string;
  AI_GATEWAY: string;
  GEMINI_API_BASE: string;
  GCP_PROJECT_ID: string;
  MODELO_AGENTE: string;
  MODELO_RAPIDO: string;
  MODELO_FALA: string;

  /** Segredos (API do RealtimeKit). O token vem primeiro; e-mail + chave global só sem ele. */
  CLOUDFLARE_API_TOKEN?: string;
  CLOUDFLARE_API_EMAIL?: string;
  CLOUDFLARE_API_KEY?: string;
}
