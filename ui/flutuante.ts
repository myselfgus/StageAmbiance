// Fora da abertura: botão redondo no canto que abre uma janelinha para escrever ou falar com o Ambiance.
import type { AcaoTela, PedidoAgente } from "../src/contratos";
import { executar } from "./acoes";
import { api, mensagemDe } from "./api";
import { app } from "./contexto";
import { h, icone, logo, preencher } from "./dom";
import { rotuloDaAcao } from "./estado";
import { Microfone, vozSuportada } from "./voz";

function contexto(): NonNullable<PedidoAgente["contexto"]> {
  const r = app.rota;
  if (r.tela === "consulta") return { tela: "consulta", consultaId: r.id };
  return { tela: r.tela };
}

export function montarFlutuante(): { el: HTMLElement; mostrar(sim: boolean): void } {
  const mensagens = h("div", { class: "am-jan-msgs", "aria-live": "polite" });
  const vazio = h("p", { class: "am-apagado am-jan-vazio" }, "Pergunte sobre as consultas de hoje, um paciente ou os documentos.");
  mensagens.append(vazio);
  const texto = h("textarea", { rows: "1", "aria-label": "Escreva para o Ambiance", placeholder: "Escreva ou fale" });
  const vozBarras = Array.from({ length: 4 }, () => h("span", {}));
  const onda = h("div", { class: "am-jan-onda", "aria-hidden": "true" }, ...vozBarras);
  const micBtn = h("button", { class: "ft-btn discreto icone", type: "button", "aria-label": "Falar", "aria-pressed": "false" }, icone("mic"));
  micBtn.hidden = !vozSuportada();
  const enviarBtn = h("button", { class: "ft-btn principal ft-enviar", type: "button", "aria-label": "Enviar" }, icone("enviar"));
  const caixa = h(
    "div",
    { class: "ft-caixa am-caixa-linha" },
    texto,
    h("div", { class: "ft-caixa-linha" }, onda, h("span", { class: "ft-espaco" }), micBtn, enviarBtn),
  );
  const fechar = h("button", { class: "ft-btn discreto icone pequeno", type: "button", "aria-label": "Fechar" }, icone("fechar"));
  const janela = h(
    "section",
    { class: "am-janela", "aria-label": "Ambiance", id: "am-janela", hidden: true },
    h("div", { class: "am-jan-topo" }, h("span", { class: "ft-marca-ic" }, logo(18, 1.7)), h("span", { class: "ft-marca am-jan-marca" }, "Ambiance"), fechar),
    mensagens,
    h("div", { class: "am-jan-pe" }, caixa),
  );
  const fab = h(
    "button",
    { class: "am-fab", type: "button", "aria-label": "Falar com o Ambiance", "aria-pressed": "false", "aria-controls": "am-janela", "aria-expanded": "false" },
    logo(24, 1.8),
  );
  const el = h("div", { class: "am-fab-area" }, janela, fab);

  const abrir = (sim: boolean) => {
    janela.hidden = !sim;
    fab.setAttribute("aria-pressed", sim ? "true" : "false");
    fab.setAttribute("aria-expanded", sim ? "true" : "false");
    if (sim) {
      preencher(janela);
      texto.focus();
    } else {
      fab.focus();
    }
  };
  fab.addEventListener("click", () => abrir(janela.hidden));
  fechar.addEventListener("click", () => abrir(false));
  janela.addEventListener("keydown", (e) => {
    if (e.key === "Escape") abrir(false);
  });

  const meu = (t: string) => {
    vazio.remove();
    mensagens.append(h("div", { class: "ft-msg usuario am-msg" }, t));
    mensagens.scrollTop = mensagens.scrollHeight;
  };
  const pensando = () => {
    vazio.remove();
    const p = h("div", { class: "ft-msg agente am-msg am-pensando" }, h("p", {}, "Um momento…"));
    mensagens.append(p);
    mensagens.scrollTop = mensagens.scrollHeight;
    return p;
  };
  const resposta = (lugar: HTMLElement, t: string, apoio: string | undefined, acoes: AcaoTela[], erro = false) => {
    lugar.classList.remove("am-pensando");
    lugar.replaceChildren(h("p", { class: erro ? "ft-erro" : "" }, t));
    if (apoio) lugar.append(h("p", { class: "am-apagado" }, apoio));
    if (acoes.length) {
      const linha = h("div", { class: "am-jan-acoes" });
      acoes.slice(0, 3).forEach((a, i) =>
        linha.append(
          h(
            "button",
            { class: "ft-btn pequeno " + (i === 0 ? "principal" : "contorno"), type: "button", onclick: () => executar(a) },
            rotuloDaAcao(a, app.consultas()),
          ),
        ),
      );
      lugar.append(linha);
    }
    mensagens.scrollTop = mensagens.scrollHeight;
  };

  let ocupado = false;
  const mandarTexto = async () => {
    const t = texto.value.trim();
    if (!t || ocupado) return;
    ocupado = true;
    enviarBtn.disabled = true;
    texto.value = "";
    meu(t);
    const lugar = pensando();
    try {
      const r = await api.agente({ texto: t, contexto: contexto() });
      resposta(lugar, r.texto || "Pronto.", r.apoio, r.acoes);
    } catch (e) {
      resposta(lugar, mensagemDe(e), undefined, [], true);
    } finally {
      ocupado = false;
      enviarBtn.disabled = false;
    }
  };
  enviarBtn.addEventListener("click", () => void mandarTexto());
  texto.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void mandarTexto();
    }
  });

  // Microfone: toque começa, toque de novo envia.
  const mic = new Microfone();
  let quadro = 0;
  const animar = () => {
    quadro = requestAnimationFrame(animar);
    const n = mic.nivel();
    const t = performance.now() / 300;
    vozBarras.forEach((b, i) => (b.style.height = Math.round(5 + 14 * Math.min(1, 0.3 + n) * Math.abs(Math.sin(t + i * 1.3))) + "px"));
  };
  micBtn.addEventListener("click", async () => {
    if (ocupado) return;
    if (!mic.gravando) {
      try {
        await mic.comecar();
      } catch {
        resposta(pensando(), "Libere o microfone para esta página e tente de novo.", undefined, [], true);
        return;
      }
      micBtn.setAttribute("aria-pressed", "true");
      micBtn.setAttribute("aria-label", "Parar e enviar");
      onda.classList.add("ativa");
      quadro = requestAnimationFrame(animar);
      return;
    }
    cancelAnimationFrame(quadro);
    onda.classList.remove("ativa");
    micBtn.setAttribute("aria-pressed", "false");
    micBtn.setAttribute("aria-label", "Falar");
    const audio = await mic.parar();
    if (!audio) return;
    ocupado = true;
    const lugar = pensando();
    try {
      const r = await api.voz(audio, contexto());
      if (r.ouvido) {
        lugar.before(h("div", { class: "ft-msg usuario am-msg" }, r.ouvido));
      }
      resposta(lugar, r.texto || "Pronto.", r.apoio, r.acoes);
    } catch (e) {
      resposta(lugar, mensagemDe(e), undefined, [], true);
    } finally {
      ocupado = false;
    }
  });

  return {
    el,
    mostrar: (sim) => {
      el.hidden = !sim;
      if (!sim && !janela.hidden) abrir(false);
    },
  };
}
