// Abertura: o agente de voz. Ícone que reage (ouvindo, falando), frase grande, "Toque para falar"
// e até três sugestões. Sem caixa de texto.
import type { AcaoTela, Sugestao } from "../../src/contratos";
import { executar } from "../acoes";
import { api, mensagemDe } from "../api";
import { app } from "../contexto";
import { h, icone, limpar, movimentoReduzido, preencher } from "../dom";
import { apoioDoDia, rotuloDaAcao, saudacao } from "../estado";
import { calar, falar, Microfone, vozSuportada, type EstadoVoz } from "../voz";
import type { Tela } from "./consultas";

/** O ícone grande: quatro barras e três linhas, desenhadas a cada quadro. */
export function iconeVivo(tamanho: "grande" | "pequeno" = "grande"): {
  el: HTMLElement;
  desenhar: (estado: EstadoVoz, nivel: number) => void;
} {
  const g = tamanho === "grande";
  const barras = Array.from({ length: 4 }, () => h("span", { class: "am-vb" }));
  const linhas = [104, 104, 68].map((w) => h("span", { class: "am-vl", "data-w": String(g ? w : Math.round(w / 3)) }));
  const el = h(
    "div",
    { class: "am-viva" + (g ? "" : " pequena"), "aria-hidden": "true" },
    h("div", { class: "am-vbs" }, ...barras),
    h("div", { class: "am-vls" }, ...linhas),
  );
  const base = g ? 34 : 6;
  const alcance = g ? 120 : 14;
  return {
    el,
    desenhar: (estado, nivel) => {
      const t = performance.now() / 420;
      const parado = movimentoReduzido();
      const amp = estado === "ouvindo" ? 0.25 + 0.9 * nivel : estado === "falando" ? 0.3 : estado === "pensando" ? 0.55 : 0.4;
      barras.forEach((b, i) => {
        const onda = parado ? [0.55, 1, 0.75, 0.4][i]! : Math.abs(Math.sin(t * 0.9 + i * 1.3));
        b.style.height = Math.round(base + alcance * Math.min(1, amp) * onda) + "px";
      });
      linhas.forEach((l, i) => {
        const w = Number(l.dataset.w);
        const f = estado === "falando" && !parado ? 0.5 + 0.5 * Math.abs(Math.sin(t * 0.8 + i)) : 1;
        l.style.width = Math.round(w * f) + "px";
        l.style.opacity = estado === "ouvindo" ? "0.4" : "1";
      });
    },
  };
}

function botaoAcao(a: AcaoTela, principal: boolean): HTMLButtonElement {
  return h(
    "button",
    { class: "ft-btn " + (principal ? "principal" : "contorno"), type: "button", onclick: () => executar(a) },
    rotuloDaAcao(a, app.consultas()),
  );
}

export function montarInicio(): Tela {
  const vivo = iconeVivo("grande");
  const fala = h("p", { class: "am-fala" }, saudacao(new Date().getHours()));
  const apoio = h("p", { class: "am-apoio" }, "Toque e diga o que precisa.");
  const acoes = h("div", { class: "am-acoes-voz" });
  const falas = h("div", { class: "am-falas", "aria-live": "polite" }, fala, apoio);
  const textoMic = h("span", { class: "am-mic-texto" }, "Toque para falar");
  const mic = h("button", { class: "am-mic", type: "button", "aria-label": "Toque para falar", "aria-pressed": "false" }, icone("mic"));
  const sugestoes = h("section", { class: "am-sugestoes", "aria-label": "Sugestões para agora" });
  const el = h(
    "main",
    { class: "am-inicio" },
    vivo.el,
    falas,
    acoes,
    h("div", { class: "am-mic-area" }, mic, textoMic),
    sugestoes,
  );

  let estado: EstadoVoz = "parado";
  let respondeu = false;
  const microfone = new Microfone();

  const mudar = (e: EstadoVoz) => {
    estado = e;
    const rot = e === "ouvindo" ? "Ouvindo" : e === "pensando" ? "Um momento…" : e === "falando" ? "Toque para falar" : "Toque para falar";
    textoMic.textContent = rot;
    mic.setAttribute("aria-label", e === "ouvindo" ? "Parar e enviar" : "Toque para falar");
    mic.setAttribute("aria-pressed", e === "ouvindo" ? "true" : "false");
    mic.disabled = e === "pensando";
    el.dataset.estado = e;
  };

  const dizer = (texto: string, apoioTxt: string, lista: AcaoTela[] = []) => {
    fala.textContent = texto;
    apoio.textContent = apoioTxt;
    limpar(acoes);
    lista.slice(0, 3).forEach((a, i) => acoes.append(botaoAcao(a, i === 0)));
  };

  const comecar = async (): Promise<boolean> => {
    if (!vozSuportada()) {
      dizer("Este navegador não grava a sua voz.", "Use o botão redondo do canto em outra tela para escrever.");
      return false;
    }
    calar();
    try {
      await microfone.comecar();
    } catch {
      dizer("Não consegui ouvir.", "Libere o microfone para esta página e toque de novo.");
      mudar("parado");
      return false;
    }
    dizer("Estou ouvindo.", "Fale e solte o botão. Ou toque de novo para enviar.");
    mudar("ouvindo");
    return true;
  };

  const parar = async () => {
    if (estado !== "ouvindo") return;
    mudar("pensando");
    const audio = await microfone.parar();
    if (!audio) {
      dizer("Não ouvi nada.", "Segure o botão enquanto fala, ou toque uma vez para começar e outra para enviar.");
      mudar("parado");
      return;
    }
    apoio.textContent = "";
    try {
      const r = await api.voz(audio, { tela: "inicio" });
      respondeu = true;
      dizer(r.texto || "Pronto.", r.apoio ?? (r.ouvido ? `Você disse: ${r.ouvido}` : ""), r.acoes);
      falar(
        [r.texto, r.apoio].filter(Boolean).join(" "),
        () => mudar("falando"),
        () => {
          if (estado === "falando" || estado === "pensando") mudar("parado");
        },
      );
      if (!window.speechSynthesis) mudar("parado");
    } catch (e) {
      dizer("Não deu para responder agora.", mensagemDe(e));
      mudar("parado");
    }
  };

  // Segurar e soltar envia; toque curto começa e o próximo toque envia.
  let apertouEm = 0;
  let comecouAgora = false;
  mic.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || mic.disabled) return;
    e.preventDefault();
    apertouEm = performance.now();
    comecouAgora = estado !== "ouvindo";
    if (comecouAgora) void comecar();
  });
  const soltar = () => {
    if (!apertouEm) return;
    const segurou = performance.now() - apertouEm;
    apertouEm = 0;
    if (estado !== "ouvindo") return;
    if (comecouAgora && segurou < 450) return;
    void parar();
  };
  mic.addEventListener("pointerup", soltar);
  mic.addEventListener("pointercancel", soltar);
  mic.addEventListener("click", (e) => {
    if (e.detail !== 0) return; // teclado
    if (estado === "ouvindo") void parar();
    else void comecar();
  });
  mic.addEventListener("contextmenu", (e) => e.preventDefault());

  // Frase de apoio vinda das consultas de hoje (enquanto ninguém falou).
  const apoioHoje = () => {
    if (respondeu || estado !== "parado") return;
    if (app.hoje) apoio.textContent = apoioDoDia(app.consultas(), Date.now());
  };
  apoioHoje();
  const desligarHoje = app.aoMudarHoje(apoioHoje);

  // Sugestões
  const desenharSugestoes = (lista: Sugestao[]) => {
    limpar(sugestoes);
    sugestoes.hidden = lista.length === 0;
    for (const s of lista) {
      sugestoes.append(
        h(
          "button",
          { class: "am-sug", type: "button", onclick: () => executar(s.acao) },
          s.iniciais ? h("span", { class: "ft-ini" }, s.iniciais) : h("span", { class: "ft-ini" }, icone("prox")),
          h("span", { class: "am-sug-texto" }, h("b", {}, s.titulo), s.detalhe ? h("span", {}, s.detalhe) : ""),
          icone("prox", "color: var(--zinco-400)"),
        ),
      );
    }
    preencher(sugestoes);
  };
  for (let i = 0; i < 3; i++) sugestoes.append(h("div", { class: "am-sug am-sug-esq", "aria-hidden": "true" }, h("span", { class: "ft-esqueleto" })));
  api
    .sugestoes()
    .then(desenharSugestoes)
    .catch(() => desenharSugestoes([]));

  let quadro = 0;
  let ultimo = 0;
  const passo = (t: number) => {
    quadro = requestAnimationFrame(passo);
    if (t - ultimo < (movimentoReduzido() ? 400 : 90)) return;
    ultimo = t;
    vivo.desenhar(estado, estado === "ouvindo" ? microfone.nivel() : 0);
  };
  quadro = requestAnimationFrame(passo);
  vivo.desenhar("parado", 0);
  preencher(el);
  document.title = "Ambiance";

  return {
    el,
    desmontar: () => {
      cancelAnimationFrame(quadro);
      desligarHoje();
      microfone.fechar();
      calar();
    },
  };
}
