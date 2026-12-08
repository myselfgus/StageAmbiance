// Ajudantes de DOM: criar elementos, ícones do Filete e avisos curtos.

type Filho = Node | string | null | undefined | false;
type Attrs = Record<string, string | number | boolean | null | undefined | EventListener>;

/** h("button", { class: "ft-btn", onclick: fn }, "Texto") */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...filhos: Filho[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") {
      el.addEventListener(k.slice(2), v as EventListener);
    } else if (k === "style" && typeof v === "string") {
      el.setAttribute("style", v);
    } else if (v === true) {
      el.setAttribute(k, "");
    } else {
      el.setAttribute(k, String(v));
    }
  }
  anexar(el, filhos);
  return el;
}

export function anexar(el: Element, filhos: Filho[]): void {
  for (const f of filhos) {
    if (f === null || f === undefined || f === false) continue;
    el.append(typeof f === "string" ? document.createTextNode(f) : f);
  }
}

export function limpar(el: Element): void {
  while (el.firstChild) el.firstChild.remove();
}

/** Espaço para um ícone do Filete; `preencher` desenha. */
export function icone(nome: string, estilo?: string): HTMLSpanElement {
  return h("span", { class: "ft-ic-slot", "data-icone": nome, "aria-hidden": "true", style: estilo });
}

interface FileteGlobal {
  preencherIcones?: (raiz?: ParentNode) => void;
}

export function preencher(raiz: ParentNode = document): void {
  try {
    (window as unknown as { Filete?: FileteGlobal }).Filete?.preencherIcones?.(raiz);
  } catch {
    /* sem ícones: os botões têm texto ou aria-label */
  }
}

const SVG_NS = "http://www.w3.org/2000/svg";

/** O logo: quatro barras e três linhas. */
export function logo(tamanho = 22, traco = 1.6): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(tamanho));
  svg.setAttribute("height", String(tamanho));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", String(traco));
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of ["M3 10v4M6 7v10M9 9v6M12 11v2", "M15 8h6M15 12h6M15 16h4"]) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    svg.append(p);
  }
  return svg;
}

export const movimentoReduzido = (): boolean => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Celular ou quadro estreito (dentro do dr-doctor). */
export const celular = (): boolean => window.matchMedia("(max-width: 767px)").matches;

let caixaAviso: HTMLElement | null = null;
let tempoAviso = 0;

/** Aviso curto no pé da tela (copiado, enviado, erro). */
export function avisar(texto: string, tipo: "ok" | "erro" = "ok"): void {
  if (!caixaAviso) {
    caixaAviso = h("div", { class: "am-avisos", role: "status", "aria-live": "polite" });
    document.body.append(caixaAviso);
  }
  limpar(caixaAviso);
  caixaAviso.append(h("div", { class: "ft-aviso am-aviso " + (tipo === "erro" ? "erro" : "") }, texto));
  window.clearTimeout(tempoAviso);
  tempoAviso = window.setTimeout(() => caixaAviso && limpar(caixaAviso), 4200);
}

export async function copiarTexto(texto: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(texto);
    return true;
  } catch {
    // Quadro sem permissão de área de transferência: caminho antigo.
    const t = h("textarea", { style: "position:fixed;opacity:0;pointer-events:none" });
    t.value = texto;
    document.body.append(t);
    t.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    t.remove();
    return ok;
  }
}

/**
 * Copia um texto que ainda vai chegar. Com ClipboardItem a cópia é pedida já no clique e o texto
 * chega depois (Safari exige isso); sem ele, espera o texto e copia do jeito comum.
 */
export async function copiarTextoDe(texto: Promise<string>): Promise<boolean> {
  const CI = (window as unknown as { ClipboardItem?: typeof ClipboardItem }).ClipboardItem;
  if (CI && navigator.clipboard?.write) {
    try {
      const blob = texto.then((t) => new Blob([t], { type: "text/plain" }));
      await navigator.clipboard.write([new CI({ "text/plain": blob })]);
      return true;
    } catch {
      /* cai no jeito comum abaixo */
    }
  }
  try {
    return await copiarTexto(await texto);
  } catch {
    return false;
  }
}

/** Troca o texto de um botão por um tempo ("Copiado") e volta. */
export function textoTemporario(rotulo: HTMLElement, temporario: string, ms = 2200): void {
  const antes = rotulo.textContent ?? "";
  rotulo.textContent = temporario;
  window.setTimeout(() => {
    if (rotulo.textContent === temporario) rotulo.textContent = antes;
  }, ms);
}

/** Botão ocupado: desativa e mostra o texto de espera. */
export function ocupar(b: HTMLButtonElement, rotulo: HTMLElement, texto: string): () => void {
  const antes = rotulo.textContent ?? "";
  b.disabled = true;
  b.setAttribute("aria-busy", "true");
  rotulo.textContent = texto;
  return () => {
    b.disabled = false;
    b.removeAttribute("aria-busy");
    rotulo.textContent = antes;
  };
}
