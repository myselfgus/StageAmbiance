#!/usr/bin/env node
/**
 * Cria os presets do Ambiance no app do RealtimeKit. Os três já foram criados em 06/12/2026, com o sim
 * do Dr. Gustavo: Ambiance_voz, Ambiance_video (médico na sala de vídeo, GROUP_CALL, transcrição ligada)
 * e Ambiance_agente. Este script recria Ambiance_voz e Ambiance_agente se faltarem; Ambiance_video foi
 * criado a partir do Monochro com o tema rubi.
 *
 *   Ambiance_voz     sala só de áudio (no painel: tipo "Voice"; na API: config.view_type AUDIO_ROOM),
 *                    para o médico em "Gravar o ambiente": permissões de anfitrião, sem câmera e sem tela.
 *   Ambiance_agente  os agentes do SalaAgent: permissions.hidden_participant true, nada mais.
 *
 * Campos conferidos na referência "Create a preset" (POST /accounts/{account_id}/realtime/kit/{app_id}/presets)
 * e nas páginas audio-calls.md, agents/get-started.md e ai/transcription.md da skill cloudflare-realtimekit.
 *
 * Uso:
 *   node scripts/presets.mjs                      # padrão: --dry-run, só imprime o JSON
 *   node scripts/presets.mjs --transcricao        # Ambiance_voz com transcription_enabled: true
 *   node scripts/presets.mjs --so=voz|agente      # só um dos dois
 *   node scripts/presets.mjs --aplicar            # cria de verdade (preset que já existe é pulado)
 *   node scripts/presets.mjs --aplicar --atualizar  # atualiza (PATCH) o que já existe
 *   node scripts/presets.mjs --aplicar --ui-de=Monochro  # copia ui.design_tokens de um preset existente
 *
 * Credenciais (variáveis de ambiente): CLOUDFLARE_API_TOKEN (preferido; o ideal é um token só com
 * permissão do Realtime) ou, sem ele, CLOUDFLARE_API_EMAIL + CLOUDFLARE_API_KEY.
 * CLOUDFLARE_ACCOUNT_ID e RTK_APP_ID vêm do ambiente ou, sem eles, das vars do wrangler.jsonc.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const tem = (f) => args.includes(f);
const valor = (f) => args.find((a) => a.startsWith(f + "="))?.slice(f.length + 1);

const aplicar = tem("--aplicar") && !tem("--dry-run");
const atualizar = tem("--atualizar");
const transcricao = tem("--transcricao");
const so = valor("--so");
const uiDe = valor("--ui-de");
if (so && so !== "voz" && so !== "agente") sair("--so aceita voz ou agente.");

// ---------- configuração ----------

function doWrangler(nome) {
  try {
    const raiz = join(dirname(fileURLToPath(import.meta.url)), "..");
    const texto = readFileSync(join(raiz, "wrangler.jsonc"), "utf8");
    return texto.match(new RegExp(`"${nome}"\\s*:\\s*"([^"]+)"`))?.[1];
  } catch {
    return undefined;
  }
}

const conta = process.env.CLOUDFLARE_ACCOUNT_ID || doWrangler("CLOUDFLARE_ACCOUNT_ID");
const app = process.env.RTK_APP_ID || doWrangler("RTK_APP_ID");
const nomeVoz = process.env.PRESET_VOZ || doWrangler("PRESET_VOZ") || "Ambiance_voz";
const nomeAgente = process.env.PRESET_AGENTE || doWrangler("PRESET_AGENTE") || "Ambiance_agente";

// ---------- corpos ----------

/** Tema próprio (rubi do Ambiance). A tela usa o Core SDK com UI própria; isto vale para o UI Kit. */
const ui = {
  design_tokens: {
    border_radius: "rounded",
    border_width: "thin",
    colors: {
      background: { 600: "#d6d3d3", 700: "#e3e0e0", 800: "#eeebeb", 900: "#f7f5f5", 1000: "#ffffff" },
      brand: { 300: "#e8b5b8", 400: "#c2475c", 500: "#a3263f", 600: "#8f1c34", 700: "#751429" },
      danger: "#c5221f",
      success: "#1e8e3e",
      text: "#1c1b1b",
      text_on_brand: "#ffffff",
      video_bg: "#1c1b1b",
      warning: "#b06000",
    },
    spacing_base: 4,
    theme: "light",
  },
};

const semChat = {
  private: { can_receive: false, can_send: false, files: false, text: false },
  public: { can_send: false, files: false, text: false },
};
const semSalasLigadas = { can_alter_connected_meetings: false, can_switch_connected_meetings: false, can_switch_to_parent_meeting: false };
const semPlugins = { can_close: false, can_edit_config: false, can_start: false, config: {} };
const semEnquetes = { can_create: false, can_view: false, can_vote: false };

/** Campos obrigatórios de config; vídeo e tela ficam no mínimo (sala de voz não usa). */
const configVoz = {
  max_screenshare_count: 0,
  max_video_streams: { desktop: 0, mobile: 0 },
  media: {
    screenshare: { frame_rate: 5, quality: "vga" },
    video: { frame_rate: 15, quality: "vga" },
    audio: { enable_high_bitrate: true, enable_stereo: false },
  },
  view_type: "AUDIO_ROOM",
};

/** Médico na sala de voz: anfitrião (deixa entrar, tira, silencia, grava), só microfone. */
const voz = {
  name: nomeVoz,
  config: configVoz,
  permissions: {
    accept_waiting_requests: true,
    can_accept_production_requests: true,
    can_change_participant_permissions: true,
    can_edit_display_name: false,
    can_livestream: false,
    can_record: true,
    can_spotlight: false,
    chat: semChat,
    connected_meetings: semSalasLigadas,
    disable_participant_audio: true,
    disable_participant_screensharing: true,
    disable_participant_video: true,
    hidden_participant: false,
    kick_participant: true,
    media: {
      audio: { can_produce: "ALLOWED" },
      screenshare: { can_produce: "NOT_ALLOWED" },
      video: { can_produce: "NOT_ALLOWED" },
    },
    pin_participant: false,
    plugins: semPlugins,
    polls: semEnquetes,
    recorder_type: "NONE",
    show_participant_list: true,
    waiting_room_type: "SKIP",
    is_recorder: false,
    can_edit_meeting_title: false,
    stage_enabled: false,
    transcription_enabled: transcricao,
  },
  ui,
};

/**
 * Agente: oculto (hidden_participant), não produz mídia, entra sem sala de espera. Tipo Voice para
 * ser cobrado como participante só de áudio (audio-calls.md: o preset Voice decide a cobrança).
 * O agente não fala, então transcription_enabled fica false.
 */
const agente = {
  name: nomeAgente,
  config: configVoz,
  permissions: {
    accept_waiting_requests: false,
    can_accept_production_requests: false,
    can_change_participant_permissions: false,
    can_edit_display_name: false,
    can_livestream: false,
    can_record: false,
    can_spotlight: false,
    chat: semChat,
    connected_meetings: semSalasLigadas,
    disable_participant_audio: false,
    disable_participant_screensharing: false,
    disable_participant_video: false,
    hidden_participant: true,
    kick_participant: false,
    media: {
      audio: { can_produce: "NOT_ALLOWED" },
      screenshare: { can_produce: "NOT_ALLOWED" },
      video: { can_produce: "NOT_ALLOWED" },
    },
    pin_participant: false,
    plugins: semPlugins,
    polls: semEnquetes,
    recorder_type: "NONE",
    show_participant_list: false,
    waiting_room_type: "SKIP",
    is_recorder: false,
    can_edit_meeting_title: false,
    stage_enabled: false,
    transcription_enabled: false,
  },
  ui,
};

const presets = [so !== "agente" ? voz : null, so !== "voz" ? agente : null].filter(Boolean);

// ---------- API ----------

const base = () => `https://api.cloudflare.com/client/v4/accounts/${conta}/realtime/kit/${app}`;

function cabecalhos() {
  const email = process.env.CLOUDFLARE_API_EMAIL;
  const chave = process.env.CLOUDFLARE_API_KEY;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const h = { "Content-Type": "application/json", Accept: "application/json" };
  if (token) return { ...h, Authorization: `Bearer ${token}` };
  if (email && chave) return { ...h, "X-Auth-Email": email, "X-Auth-Key": chave };
  sair("Faltam credenciais: CLOUDFLARE_API_TOKEN, ou CLOUDFLARE_API_EMAIL + CLOUDFLARE_API_KEY.");
}

async function api(metodo, caminho, corpo) {
  const r = await fetch(base() + caminho, {
    method: metodo,
    headers: cabecalhos(),
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
    signal: AbortSignal.timeout(15_000),
  });
  const texto = await r.text();
  let json = null;
  try {
    json = texto ? JSON.parse(texto) : null;
  } catch {
    json = null;
  }
  if (!r.ok) {
    const msg = json?.error?.message || json?.errors?.[0]?.message || texto.slice(0, 200) || r.statusText;
    throw new Error(`${metodo} ${caminho.split("?")[0]} → ${r.status}: ${msg}`);
  }
  return json;
}

async function acharPreset(nome) {
  const q = new URLSearchParams({ search: nome, per_page: "100", page_no: "1" });
  const r = await api("GET", `/presets?${q}`);
  return (r?.data ?? []).find((p) => p?.name === nome) ?? null;
}

function sair(msg) {
  console.error(msg);
  process.exit(1);
}

// ---------- execução ----------

if (!aplicar) {
  console.log(`# Dry-run (nada foi enviado). App ${app ?? "?"}, conta ${conta ?? "?"}.`);
  for (const p of presets) {
    console.log(`\n# POST ${base()}/presets  (se "${p.name}" ainda não existir)`);
    console.log(JSON.stringify(p, null, 2));
  }
  console.log("\n# Para criar: node scripts/presets.mjs --aplicar" + (transcricao ? " --transcricao" : ""));
  process.exit(0);
}

if (!conta || !app) sair("Faltam CLOUDFLARE_ACCOUNT_ID e RTK_APP_ID.");

if (uiDe) {
  const origem = await acharPreset(uiDe);
  if (!origem?.id) sair(`Preset "${uiDe}" não encontrado para copiar o tema.`);
  const detalhe = await api("GET", `/presets/${origem.id}`);
  const tokens = detalhe?.data?.ui?.design_tokens;
  if (!tokens) sair(`Preset "${uiDe}" sem ui.design_tokens.`);
  for (const p of presets) p.ui = { design_tokens: tokens };
  console.log(`Tema copiado de "${uiDe}".`);
}

for (const p of presets) {
  const existente = await acharPreset(p.name);
  if (existente) {
    if (!atualizar) {
      console.log(`"${p.name}" já existe (${existente.id}); pulado. Use --atualizar para mudar.`);
      continue;
    }
    const { name: _nome, ...resto } = p;
    await api("PATCH", `/presets/${existente.id}`, resto);
    console.log(`"${p.name}" atualizado (${existente.id}).`);
    continue;
  }
  const r = await api("POST", "/presets", p);
  console.log(`"${p.name}" criado (${r?.data?.id ?? "?"}), view_type ${r?.data?.config?.view_type ?? "?"}.`);
}
