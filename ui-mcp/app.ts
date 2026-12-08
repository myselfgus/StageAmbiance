/**
 * App do MCP: o cartão da consulta dentro do Claude (docs/canvas/Claude.dc.html). Recebe o resultado de
 * ambiance_consulta e se atualiza chamando a mesma ferramenta a cada 15 s até os documentos ficarem
 * prontos. Não grava nem encerra nada: isso é no Ambiance ("Abrir no Ambiance").
 */
import { App, applyDocumentTheme, type McpUiHostContext } from "@modelcontextprotocol/ext-apps/app-with-deps";
import type { Documento } from "../src/contratos";
import { type CartaoConsulta, FERRAMENTA_CONSULTA } from "../src/mcp/cartao";

const ATUALIZAR_MS = 15_000;
/** Para de atualizar sozinho depois de 3 horas com o cartão aberto. */
const ATUALIZAR_ATE_MS = 3 * 60 * 60 * 1000;

const raiz = document.getElementById("raiz") as HTMLElement;
const anuncio = document.getElementById("anuncio") as HTMLElement;

let cartao: CartaoConsulta | null = null;
let assinatura = "";
let docAtual = 0;
let copiado = false;
let timerAtualizar: ReturnType<typeof setTimeout> | undefined;
let timerRelogio: ReturnType<typeof setInterval> | undefined;
let timerCopiado: ReturnType<typeof setTimeout> | undefined;
let inicioDoCartao = Date.now();
let encerrado = false;

// ---------- utilidades ----------

type Filho = Node | string | null | false | undefined;

function h(tag: string, attrs: Record<string, string> = {}, ...filhos: Filho[]): HTMLElement {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  for (const f of filhos) if (f) e.append(f);
  return e;
}

function svg(html: string): Node {
  const t = document.createElement("template");
  t.innerHTML = html;
  return t.content.firstChild as Node;
}

const LOGO =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">' +
  '<path d="M3 10v4M6 7v10M9 9v6M12 11v2"/><path d="M15 8h6M15 12h6M15 16h4"/></svg>';
const IC_COPIAR =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M15 9V6.5A2.5 2.5 0 0 0 12.5 4h-6A2.5 2.5 0 0 0 4 6.5v6A2.5 2.5 0 0 0 6.5 15H9"/></svg>';
const IC_FEITO =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

function ehCartao(x: unknown): x is CartaoConsulta {
  if (typeof x !== "object" || x === null) return false;
  const c = x as Partial<CartaoConsulta>;
  return typeof c.id === "string" && typeof c.estado === "string" && typeof c.link === "string" && Array.isArray(c.documentos);
}

function tempoDesde(iso: string): string | null {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const s = Math.max(0, Math.floor((Date.now() - t) / 1000));
  const hh = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return hh > 0 ? `${hh}:${mm}:${ss}` : `${mm}:${ss}`;
}

function quando(c: CartaoConsulta): string {
  return `Hoje às ${c.hora}, ${c.modalidade}`;
}

// ---------- host ----------

const app = new App({ name: "Ambiance", version: "0.1.0" }, {}, { autoResize: true });

function abrirNoAmbiance(): void {
  if (!cartao) return;
  const url = cartao.link;
  app.openLink({ url }).catch(() => {
    window.open(url, "_blank", "noopener");
  });
}

async function copiar(texto: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(texto);
  } catch {
    // Área de transferência bloqueada no quadro: cópia pelo jeito antigo.
    const t = document.createElement("textarea");
    t.value = texto;
    t.setAttribute("readonly", "");
    t.style.position = "fixed";
    t.style.opacity = "0";
    document.body.append(t);
    t.select();
    document.execCommand("copy");
    t.remove();
  }
  copiado = true;
  desenhar();
  clearTimeout(timerCopiado);
  timerCopiado = setTimeout(() => {
    copiado = false;
    desenhar();
  }, 2000);
}

function aplicarContexto(ctx: McpUiHostContext | undefined): void {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.safeAreaInsets) {
    const { top, right, bottom, left } = ctx.safeAreaInsets;
    document.body.style.padding = `${top}px ${right}px ${bottom}px ${left}px`;
  }
}

// ---------- desenho ----------

function topo(): HTMLElement {
  const link = h("button", { class: "link", type: "button" }, "Abrir no Ambiance");
  link.addEventListener("click", abrirNoAmbiance);
  return h("div", { class: "topo" }, svg(LOGO), h("span", { class: "marca" }, "Ambiance"), link);
}

function linhaPaciente(c: CartaoConsulta): HTMLElement {
  let vivo: HTMLElement | null = null;
  if (c.estado === "gravando") {
    const t = c.gravandoDesde ? tempoDesde(c.gravandoDesde) : null;
    vivo = h("span", { class: "vivo" }, h("span", { class: "ponto", "aria-hidden": "true" }), h("span", { id: "tempo" }, t ?? "Gravando"));
  }
  return h(
    "div",
    { class: "paciente" },
    h("span", { class: "ini", "aria-hidden": "true" }, c.iniciais || "·"),
    h("span", { class: "nome" }, h("b", {}, c.pacienteNome || "Consulta"), h("span", {}, quando(c))),
    vivo,
  );
}

function botaoAmbiance(rotulo: string): HTMLElement {
  const b = h("button", { class: "btn principal grande", type: "button" }, rotulo);
  b.addEventListener("click", abrirNoAmbiance);
  return h("div", { class: "acoes" }, b);
}

function blocoGravando(): HTMLElement[] {
  const onda = h("div", { class: "onda", "aria-hidden": "true" });
  for (let i = 0; i < 40; i++) {
    const s = h("span");
    const alto = 14 + Math.round(40 * Math.abs(Math.sin(i * 0.9) * Math.cos(i * 0.37)));
    s.style.setProperty("--h", `${alto}px`);
    s.style.animationDelay = `${-((i * 137) % 1400)}ms`;
    onda.append(s);
  }
  return [onda, botaoAmbiance("Encerrar no Ambiance")];
}

function blocoPreparo(c: CartaoConsulta): HTMLElement[] {
  const escrevendo = c.transcricao === "pronta" || c.documentosEtapa === "escrevendo";
  const barras = h("div", { class: "barras" });
  for (let i = 0; i < 8; i++) {
    const s = h("span");
    s.style.animationDelay = `${-(i * 160)}ms`;
    s.style.setProperty("--h", `${10 + Math.round(30 * Math.abs(Math.sin(i * 0.8 + 0.6)))}px`);
    barras.append(s);
  }
  const linhas = h("div", { class: "linhas" });
  for (const w of [110, 90, 100, 70]) {
    const s = h("span");
    s.style.setProperty("--w", `${w}px`);
    linhas.append(s);
  }
  const texto = c.textoPreparo ?? (escrevendo ? "Escrevendo os documentos…" : "Transcrevendo a consulta…");
  const vis = h("div", { class: `prep-vis${escrevendo ? " escrevendo" : ""}`, "aria-hidden": "true" }, barras, linhas);
  const linha = h("div", { class: "preparo" }, vis, h("span", { class: "texto-prep" }, texto));
  return [linha, c.aviso ? h("p", { class: "aviso" }, c.aviso) : null].filter((x): x is HTMLElement => x !== null);
}

function blocoDocumentos(c: CartaoConsulta): HTMLElement[] {
  const docs: Documento[] = c.documentos;
  if (docAtual >= docs.length) docAtual = 0;
  const abas = h("div", { class: "abas", role: "tablist", "aria-label": "Documentos" });
  docs.forEach((d, i) => {
    const b = h(
      "button",
      { class: "aba", type: "button", role: "tab", id: `aba-${i}`, "aria-selected": String(i === docAtual), "aria-controls": "painel", tabindex: i === docAtual ? "0" : "-1" },
      d.titulo,
    );
    b.addEventListener("click", () => {
      docAtual = i;
      copiado = false;
      desenhar();
      document.getElementById(`aba-${i}`)?.focus();
    });
    b.addEventListener("keydown", (ev) => {
      if (ev.key !== "ArrowRight" && ev.key !== "ArrowLeft") return;
      ev.preventDefault();
      docAtual = (i + (ev.key === "ArrowRight" ? 1 : docs.length - 1)) % docs.length;
      copiado = false;
      desenhar();
      document.getElementById(`aba-${docAtual}`)?.focus();
    });
    abas.append(b);
  });
  const atual = docs[docAtual];
  const painel = h("div", { class: "doc", role: "tabpanel", id: "painel", "aria-labelledby": `aba-${docAtual}`, tabindex: "0" }, atual?.texto ?? "");
  const botao = h("button", { class: "btn discreto", type: "button" }, svg(copiado ? IC_FEITO : IC_COPIAR), copiado ? "Copiado" : "Copiar");
  botao.addEventListener("click", () => {
    if (atual) void copiar(atual.texto);
  });
  const extra = c.aviso ? h("p", { class: "aviso" }, c.aviso) : null;
  return [abas, painel, h("div", { class: "acoes" }, botao), extra].filter((x): x is HTMLElement => x !== null);
}

function blocoDoEstado(c: CartaoConsulta): HTMLElement[] {
  switch (c.estado) {
    case "gravando":
      return blocoGravando();
    case "preparando":
      return blocoPreparo(c);
    case "documentos":
      return c.documentos.length > 0 ? blocoDocumentos(c) : [h("p", { class: "nota" }, "Os documentos estão prontos, mas vieram vazios.")];
    case "falhou":
      return [h("p", { class: "aviso" }, c.aviso ?? "Algo parou no caminho."), botaoAmbiance("Ver no Ambiance")];
    case "aberta":
      return [h("p", { class: "nota" }, "Consulta aberta, sem gravar. Para gravar o ambiente ou abrir a sala de vídeo, use o Ambiance."), botaoAmbiance("Abrir no Ambiance")];
    case "agendada":
      return [h("p", { class: "nota" }, "Ainda não começou. Para gravar o ambiente ou abrir a sala de vídeo, use o Ambiance."), botaoAmbiance("Abrir no Ambiance")];
  }
}

function frase(c: CartaoConsulta): string {
  switch (c.estado) {
    case "gravando":
      return "Gravando a consulta.";
    case "preparando":
      return c.textoPreparo ?? "Preparando os documentos.";
    case "documentos":
      return "Documentos prontos.";
    case "falhou":
      return c.aviso ?? "Algo parou no caminho.";
    case "aberta":
      return "Consulta aberta, sem gravar.";
    case "agendada":
      return "Consulta ainda não começou.";
  }
}

function desenhar(): void {
  clearInterval(timerRelogio);
  timerRelogio = undefined;
  if (!cartao) return;
  const c = cartao;
  const corpo = h("div", { class: "corpo" }, linhaPaciente(c), ...blocoDoEstado(c));
  raiz.replaceChildren(h("section", { class: "cartao", "aria-label": "Ambiance" }, topo(), corpo));
  if (c.estado === "gravando" && c.gravandoDesde) {
    const desde = c.gravandoDesde;
    timerRelogio = setInterval(() => {
      const t = tempoDesde(desde);
      const alvo = document.getElementById("tempo");
      if (t && alvo) alvo.textContent = t;
    }, 1000);
  }
}

function mostrarErro(texto: string): void {
  raiz.replaceChildren(h("section", { class: "cartao", "aria-label": "Ambiance" }, topo(), h("div", { class: "vazio" }, texto)));
}

// ---------- dados ----------

function receber(resultado: { structuredContent?: unknown; isError?: boolean; content?: unknown }): void {
  const sc = resultado.structuredContent;
  if (resultado.isError || !ehCartao(sc)) {
    if (!cartao) {
      const t = Array.isArray(resultado.content) ? resultado.content.find((b): b is { type: "text"; text: string } => b?.type === "text") : undefined;
      mostrarErro(t?.text ?? "Não deu para abrir a consulta.");
    }
    return;
  }
  const nova = JSON.stringify(sc);
  const mudouEstado = cartao?.estado !== sc.estado;
  if (cartao && cartao.id !== sc.id) {
    docAtual = 0;
    inicioDoCartao = Date.now();
  }
  cartao = sc;
  if (nova !== assinatura) {
    assinatura = nova;
    desenhar();
    if (mudouEstado) anuncio.textContent = frase(sc);
  }
  agendar();
}

function precisaAtualizar(c: CartaoConsulta): boolean {
  return c.estado === "aberta" || c.estado === "gravando" || c.estado === "preparando";
}

function agendar(): void {
  clearTimeout(timerAtualizar);
  timerAtualizar = undefined;
  if (encerrado || !cartao || !precisaAtualizar(cartao)) return;
  if (Date.now() - inicioDoCartao > ATUALIZAR_ATE_MS) return;
  timerAtualizar = setTimeout(() => void atualizar(), ATUALIZAR_MS);
}

async function atualizar(): Promise<void> {
  if (!cartao || encerrado) return;
  try {
    const r = await app.callServerTool({ name: FERRAMENTA_CONSULTA, arguments: { consultaId: cartao.id } });
    receber(r);
  } catch {
    // Sem resposta agora: tenta de novo na próxima volta.
    agendar();
  }
}

// Tudo registrado antes de connect().
app.ontoolresult = (r) => receber(r);
app.onhostcontextchanged = (ctx) => aplicarContexto(ctx);
app.onteardown = async () => {
  encerrado = true;
  clearTimeout(timerAtualizar);
  clearInterval(timerRelogio);
  clearTimeout(timerCopiado);
  return {};
};

app
  .connect()
  .then(() => aplicarContexto(app.getHostContext()))
  .catch(() => mostrarErro("O cartão não conseguiu falar com o Claude."));
