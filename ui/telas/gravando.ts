// Gravando o ambiente: tempo, onda do microfone, cópia de segurança e "Encerrar consulta". Sem câmera.
import { app } from "../contexto";
import { avisar, h, icone, ocupar, preencher } from "../dom";
import { formatarTempo, primeiroNome } from "../estado";
import { Historico } from "../misturador";
import { apagarNotas } from "../notas";
import { textoCopia, type EstadoCopia } from "../copia";
import { definirSessao, sessaoAtual, type Sessao } from "../sala";
import type { Contexto } from "./consulta";
import type { Tela } from "./consultas";

export function corDaCopia(e: EstadoCopia): "verde" | "ambar" {
  return e.tipo === "falhou" || e.tipo === "sem_suporte" || (e.tipo === "encerrada" && e.pendente) ? "ambar" : "verde";
}

/** Barras da onda (alturas em px) a partir do histórico do nível. */
export function barrasDaOnda(el: HTMLElement, qtd: number): (niveis: number[], max: number) => void {
  const bs: HTMLSpanElement[] = [];
  for (let i = 0; i < qtd; i++) {
    const b = h("span", { class: "am-barra" });
    bs.push(b);
    el.append(b);
  }
  return (niveis, max) => {
    const off = niveis.length - qtd;
    for (let i = 0; i < qtd; i++) {
      const v = niveis[off + i] ?? 0;
      bs[i]!.style.height = Math.round(8 + (max - 8) * v) + "px";
    }
  };
}

/** Encerrar a consulta em andamento e ir para o preparo. */
export async function encerrarConsulta(s: Sessao, ctx: Contexto): Promise<void> {
  const r = await s.encerrar();
  apagarNotas(ctx.consulta.id);
  definirSessao(null);
  app.marcarFase(ctx.consulta.id, "preparo", "Transcrevendo");
  if (r.pendente) avisar("Parte da cópia de segurança ficou neste aparelho. Ela é enviada na próxima abertura.", "erro");
  ctx.atualizar();
  void app.recarregarHoje();
}

export function montarGravando(ctx: Contexto): Tela {
  const s = sessaoAtual();
  const c = ctx.consulta;
  if (!s) return { el: h("div"), desmontar: () => {} };
  const qtd = ctx.celular ? 28 : 36;
  const maxAltura = ctx.celular ? 80 : 72;

  const tempo = h("span", { class: "am-tempo", role: "timer", "aria-label": "Tempo de gravação" }, "00:00");
  const onda = h("div", { class: "am-onda am-onda-gravando", "aria-hidden": "true" });
  const desenharOnda = barrasDaOnda(onda, qtd);
  const hist = new Historico(qtd);

  const copiaTexto = h("small", {}, textoCopia(s.estadoCopia));
  const copia = ctx.celular
    ? h("span", { class: "ft-estado am-estado-copia", style: "--sinal: var(--sinal-verde)" }, h("span", { class: "ft-ponto" }), copiaTexto)
    : h(
        "div",
        { class: "ft-cartao info ft-sinal verde am-cartao-copia" },
        h("span", { class: "ft-fio-lado" }),
        h("b", {}, "Cópia de segurança"),
        copiaTexto,
      );
  copia.setAttribute("aria-live", "polite");

  const erro = h("p", { class: "ft-erro", role: "alert" });
  erro.hidden = true;
  const ligarMic = h("button", { class: "ft-btn contorno pequeno", type: "button" }, icone("mic"), "Ligar o microfone");
  ligarMic.hidden = true;
  ligarMic.addEventListener("click", () => void s.alternarMic().catch(() => {}));

  const rotEnc = h("span", {}, "Encerrar consulta");
  const encerrar = h("button", { class: "ft-btn principal am-encerrar", type: "button" }, icone("parar"), rotEnc);
  encerrar.addEventListener("click", async () => {
    const solta = ocupar(encerrar, rotEnc, "Encerrando…");
    erro.hidden = true;
    try {
      await encerrarConsulta(s, ctx);
    } catch {
      erro.textContent = s.erro ?? "Não deu para encerrar. Tente de novo.";
      erro.hidden = false;
      solta();
      rotEnc.textContent = "Tentar encerrar de novo";
    }
  });

  const atualizarEstado = () => {
    copiaTexto.textContent = textoCopia(s.estadoCopia);
    const cor = corDaCopia(s.estadoCopia);
    if (ctx.celular) copia.setAttribute("style", `--sinal: var(--sinal-${cor})`);
    else copia.className = `ft-cartao info ft-sinal ${cor} am-cartao-copia`;
    if (s.erro && s.etapa !== "encerrando") {
      erro.textContent = s.erro;
      erro.hidden = false;
    } else if (s.etapa !== "encerrando") {
      erro.hidden = true;
    }
    ligarMic.hidden = s.reuniao.self.audioEnabled || s.etapa !== "na_sala";
  };

  let el: HTMLElement;
  if (ctx.celular) {
    el = h(
      "div",
      { class: "am-tela-cheia" },
      h(
        "div",
        { class: "am-rolagem am-gravando-celular" },
        h("span", { class: "ft-vivo" }, h("span", { class: "ft-ponto" }), "Gravando"),
        tempo,
        onda,
        h("span", { class: "am-apagado" }, `${c.pacienteNome}. Deixe esta tela aberta até encerrar.`),
        copia,
        erro,
        ligarMic,
      ),
      h("div", { class: "ft-dock am-dock" }, encerrar),
    );
  } else {
    el = h(
      "div",
      { class: "am-gravando" },
      h("span", { class: "ft-vivo" }, h("span", { class: "ft-ponto" }), "Gravando o ambiente"),
      h("div", { class: "am-tempo-onda" }, tempo, onda),
      copia,
      h(
        "span",
        { class: "am-apagado" },
        "Pode trocar de aba ou minimizar. Se a internet cair, a gravação continua neste computador e é enviada quando voltar.",
      ),
      erro,
      h("div", { class: "am-linha-botoes" }, ligarMic, encerrar),
    );
  }
  preencher(el);
  atualizarEstado();
  const desligar = s.aoMudar(atualizarEstado);

  let quadro = 0;
  let ultimo = 0;
  const passo = (t: number) => {
    quadro = requestAnimationFrame(passo);
    if (t - ultimo < 110) return;
    ultimo = t;
    tempo.textContent = formatarTempo(s.segundos);
    desenharOnda(hist.empurrar(s.misturador?.nivel("tudo") ?? 0), maxAltura);
  };
  quadro = requestAnimationFrame(passo);
  document.title = `Gravando: ${primeiroNome(c.pacienteNome)}, Ambiance`;

  return {
    el,
    desmontar: () => {
      cancelAnimationFrame(quadro);
      desligar();
    },
  };
}
