// Depois de encerrar: a onda vira linhas enquanto a transcrição e os documentos ficam prontos.
import type { Preparo } from "../../src/contratos";
import { api, mensagemDe } from "../api";
import { app } from "../contexto";
import { h, movimentoReduzido } from "../dom";
import { passoDoPreparo } from "../estado";
import type { Contexto } from "./consulta";
import type { Tela } from "./consultas";

export function montarPreparo(ctx: Contexto): Tela {
  const c = ctx.consulta;
  const nBarras = ctx.celular ? 10 : 12;
  const larguras = ctx.celular ? [150, 124, 140, 100, 80] : [180, 150, 168, 120, 96];
  const alturaMax = ctx.celular ? 48 : 52;
  const barras = Array.from({ length: nBarras }, () => h("span", { class: "am-pb" }));
  const linhas = larguras.map(() => h("span", { class: "am-pl" }));
  const onda = h(
    "div",
    { class: "am-onda am-onda-preparo", "aria-hidden": "true" },
    h("div", { class: "am-pbs" }, ...barras),
    h("div", { class: "am-pls" }, ...linhas),
  );
  const texto = h("span", { class: "am-preparo-texto" }, "Transcrevendo a consulta…");
  const apoio = h(
    "span",
    { class: "am-apagado" },
    ctx.celular
      ? `${c.pacienteNome}. Pode fechar; os documentos ficam nesta consulta.`
      : "Pode atender o próximo ou fechar; os documentos ficam nesta consulta.",
  );
  const aviso = h("div", { class: "ft-cartao info ft-sinal ambar am-cartao-copia", role: "status" }, h("span", { class: "ft-fio-lado" }));
  const avisoTitulo = h("b", {}, "Algo parou no caminho");
  const avisoTexto = h("small", {});
  aviso.append(avisoTitulo, avisoTexto);
  aviso.hidden = true;
  const vivo = h("div", { class: "am-preparo-textos", "aria-live": "polite" }, texto, apoio);

  const el = h("div", { class: ctx.celular ? "am-tela-cheia am-preparo celular" : "am-preparo" }, onda, vivo, aviso);

  let estado: Preparo | null = null;
  let tique = 0;
  let parou = false;
  const desenhar = () => {
    const k = parou ? 0 : passoDoPreparo(estado, tique);
    const fixo = movimentoReduzido();
    barras.forEach((b, i) => {
      const passou = i < Math.round((k * nBarras) / 12);
      const alt = fixo ? 30 : 12 + Math.round(alturaMax * Math.abs(Math.sin(tique * 1.3 + i * 0.8)));
      b.style.height = (passou ? 6 : alt) + "px";
      b.style.opacity = passou ? "0.15" : "1";
    });
    linhas.forEach((l, i) => {
      const f = Math.min(1, Math.max(0, (k - i * 2) / 3));
      l.style.width = Math.round(larguras[i]! * f) + "px";
      l.style.opacity = k > i * 2 ? "1" : "0";
    });
  };

  const consultar = async () => {
    try {
      const p = await api.preparo(c.id);
      estado = p;
      texto.textContent = p.texto || "Preparando os documentos…";
      const falhou = p.transcricao === "falhou" || p.documentos === "falhou";
      parou = falhou;
      aviso.hidden = !falhou && !p.aviso;
      avisoTitulo.textContent = falhou ? "Algo parou no caminho" : "Aviso";
      aviso.className = `ft-cartao info ft-sinal ${falhou ? "vermelho" : "ambar"} am-cartao-copia`;
      avisoTexto.textContent = p.aviso ?? (falhou ? "A transcrição ou os documentos não ficaram prontos. A gravação está guardada." : "");
      if (p.documentos === "prontos") {
        app.marcarFase(c.id, "pronta", "Documentos prontos");
        ctx.atualizar();
        return;
      }
    } catch (e) {
      aviso.hidden = false;
      avisoTitulo.textContent = "Sem notícia do preparo";
      avisoTexto.textContent = mensagemDe(e);
    }
    desenhar();
  };

  void consultar();
  const poll = window.setInterval(() => void consultar(), 10_000);
  const anim = window.setInterval(() => {
    tique += 1;
    if (!movimentoReduzido() || tique % 4 === 0) desenhar();
  }, 700);
  desenhar();

  return {
    el,
    desmontar: () => {
      window.clearInterval(poll);
      window.clearInterval(anim);
    },
  };
}
