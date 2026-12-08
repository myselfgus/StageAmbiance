// Janela por cima da tela (no celular, sobe do pé). Usa <dialog> para prender o foco e fechar no Esc.
import { h, icone, limpar, preencher } from "./dom";

export interface Folha {
  corpo: HTMLElement;
  titulo: HTMLElement;
  fechar(): void;
  aoFechar(f: () => void): void;
  /** Impede fechar (envio em curso). */
  travar(sim: boolean): void;
}

export function abrirFolha(titulo: string): Folha {
  const tit = h("h2", { class: "am-folha-titulo", id: "am-folha-titulo" }, titulo);
  const fecharBtn = h("button", { class: "ft-btn discreto icone pequeno", type: "button", "aria-label": "Fechar" }, icone("fechar"));
  const corpo = h("div", { class: "am-folha-corpo" });
  const d = h(
    "dialog",
    { class: "am-folha", "aria-labelledby": "am-folha-titulo" },
    h("div", { class: "am-folha-topo" }, tit, fecharBtn),
    corpo,
  );
  let travada = false;
  const fins: (() => void)[] = [];
  const fechar = () => {
    if (travada) return;
    d.close();
  };
  fecharBtn.addEventListener("click", fechar);
  d.addEventListener("cancel", (e) => {
    if (travada) e.preventDefault();
  });
  d.addEventListener("click", (e) => {
    if (e.target === d) fechar();
  });
  d.addEventListener("close", () => {
    for (const f of fins) f();
    d.remove();
  });
  document.body.append(d);
  preencher(d);
  d.showModal();
  return {
    corpo,
    titulo: tit,
    fechar,
    aoFechar: (f) => fins.push(f),
    travar: (sim) => {
      travada = sim;
      fecharBtn.disabled = sim;
    },
  };
}

export function trocar(el: HTMLElement, ...filhos: (Node | string)[]): void {
  limpar(el);
  el.append(...filhos);
  preencher(el);
}
