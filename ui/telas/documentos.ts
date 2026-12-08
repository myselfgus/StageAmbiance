// Documentos prontos: um por vez (Nota SOAP, Receita, Pedido de exames, ..., Transcrição),
// copiar e baixar em PDF (impressão do navegador, sem biblioteca).
import type { Documento } from "../../src/contratos";
import { api, mensagemDe } from "../api";
import { app } from "../contexto";
import { copiarTexto, h, icone, limpar, preencher, textoTemporario } from "../dom";
import { nomeCurtoDoDocumento, nomeDoArquivoPdf, ordenarDocumentos, quandoDaConsulta } from "../estado";
import type { Contexto } from "./consulta";
import type { Tela } from "./consultas";

function dataLonga(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("pt-BR", { day: "numeric", month: "long", year: "numeric", timeZone: "America/Sao_Paulo" });
}

function diaIso(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
}

/** Monta a área de impressão e chama a impressão do navegador ("Salvar como PDF"). */
export function baixarPdf(d: Documento, paciente: string, inicio: string): void {
  let area = document.getElementById("am-impressao");
  if (!area) {
    area = h("div", { id: "am-impressao", "aria-hidden": "true" });
    document.body.append(area);
  }
  limpar(area);
  area.append(
    h(
      "header",
      { class: "am-imp-topo" },
      h("span", { class: "am-imp-paciente" }, paciente),
      h("span", { class: "am-imp-data" }, dataLonga(inicio)),
    ),
    h("h1", { class: "am-imp-titulo" }, d.titulo),
    h("div", { class: "am-imp-texto" }, d.texto),
  );
  const antes = document.title;
  document.title = nomeDoArquivoPdf(d, paciente, diaIso(inicio));
  const voltar = () => {
    document.title = antes;
    window.removeEventListener("afterprint", voltar);
  };
  window.addEventListener("afterprint", voltar);
  window.print();
  window.setTimeout(voltar, 1500);
}

export function montarDocumentos(ctx: Contexto): Tela {
  const c = ctx.consulta;
  const el = h("div", { class: ctx.celular ? "am-tela-cheia am-docs celular" : "am-docs" });
  let docs: Documento[] = [];
  let atual = 0;
  let vivo = true;

  const esqueleto = () => {
    limpar(el);
    el.append(
      h(
        "div",
        { class: "am-carregando", "aria-busy": "true" },
        h("div", { class: "ft-esqueleto", style: "height: 22px; width: 200px" }),
        h("div", { class: "ft-esqueleto", style: "height: 14px; margin-top: 18px" }),
        h("div", { class: "ft-esqueleto", style: "height: 14px; margin-top: 10px; width: 80%" }),
        h("div", { class: "ft-esqueleto", style: "height: 14px; margin-top: 10px; width: 60%" }),
      ),
    );
  };

  const desenhar = () => {
    limpar(el);
    const d = docs[atual];
    if (!d) {
      el.append(
        h(
          "div",
          { class: "ft-vazio" },
          h("h3", {}, "Nenhum documento nesta consulta"),
          h("p", {}, "A transcrição terminou sem documentos para mostrar."),
        ),
      );
      return;
    }
    const rotCopiar = h("span", {}, "Copiar");
    const copiar = async () => {
      const ok = await copiarTexto(d.texto);
      textoTemporario(rotCopiar, ok ? "Copiado" : "Não copiou");
    };
    const texto = h("div", { class: "am-doc-texto", id: "am-doc-texto", tabindex: "0", "aria-label": d.titulo }, d.texto);
    const bCopiar = h("button", { class: "ft-btn " + (ctx.celular ? "contorno am-alto" : "discreto pequeno"), type: "button" }, icone("copiar"), rotCopiar);
    bCopiar.addEventListener("click", () => void copiar());
    const bPdf = h(
      "button",
      { class: "ft-btn " + (ctx.celular ? "principal am-alto" : "contorno pequeno"), type: "button", onclick: () => baixarPdf(d, c.pacienteNome, c.inicio) },
      icone("enviado"),
      "Baixar PDF",
    );
    const escolher = (i: number) => {
      atual = i;
      desenhar();
      (el.querySelector(`[data-doc="${i}"]`) as HTMLElement | null)?.focus();
    };

    if (ctx.celular) {
      const chips = h("div", { class: "am-chips", role: "tablist", "aria-label": "Documentos da consulta" });
      docs.forEach((x, i) =>
        chips.append(
          h(
            "button",
            {
              class: "am-chip",
              type: "button",
              role: "tab",
              "data-doc": String(i),
              "aria-selected": i === atual ? "true" : "false",
              "aria-controls": "am-doc-texto",
              tabindex: i === atual ? "0" : "-1",
              onclick: () => escolher(i),
            },
            nomeCurtoDoDocumento(x),
          ),
        ),
      );
      chips.addEventListener("keydown", (e) => {
        if (e.key === "ArrowRight") escolher(Math.min(docs.length - 1, atual + 1));
        if (e.key === "ArrowLeft") escolher(Math.max(0, atual - 1));
      });
      el.append(
        h(
          "div",
          { class: "am-docs-cab" },
          h("h1", { class: "ft-titulo-pagina am-nome-docs" }, c.pacienteNome),
          h("span", { class: "am-quando" }, quandoDaConsulta(c)),
        ),
        chips,
        h("div", { class: "am-rolagem am-doc-rolagem" }, texto),
        h("div", { class: "ft-dock am-dock am-dock-dois" }, bCopiar, bPdf),
      );
      requestAnimationFrame(() => (chips.querySelector('[aria-selected="true"]') as HTMLElement | null)?.scrollIntoView({ block: "nearest", inline: "nearest" }));
    } else {
      const nav = h("nav", { class: "am-docs-nav", "aria-label": "Documentos da consulta" });
      docs.forEach((x, i) =>
        nav.append(
          h(
            "button",
            { class: "am-doc", type: "button", "data-doc": String(i), "aria-current": i === atual ? "true" : "false", onclick: () => escolher(i) },
            x.titulo,
          ),
        ),
      );
      el.append(
        nav,
        h(
          "article",
          { class: "am-doc-artigo" },
          h("div", { class: "am-doc-cab" }, h("h2", { class: "am-doc-titulo" }, d.titulo), bCopiar, bPdf),
          texto,
        ),
      );
    }
    preencher(el);
  };

  const carregar = async () => {
    esqueleto();
    try {
      const r = await api.documentos(c.id);
      if (!vivo) return;
      if (!r.prontos && r.documentos.length === 0) {
        app.marcarFase(c.id, "preparo", "Escrevendo os documentos");
        ctx.atualizar();
        return;
      }
      docs = ordenarDocumentos(r.documentos);
      atual = 0;
      desenhar();
    } catch (e) {
      if (!vivo) return;
      limpar(el);
      el.append(
        h(
          "div",
          { class: "ft-vazio" },
          h("h3", {}, "Os documentos não abriram"),
          h("p", { role: "alert" }, mensagemDe(e)),
          h("button", { class: "ft-btn contorno", type: "button", onclick: () => void carregar() }, "Tentar de novo"),
        ),
      );
    }
  };
  void carregar();
  if (app.pendente?.consultaId === c.id && app.pendente.fazer === "documentos") app.pendente = null;

  return {
    el,
    desmontar: () => {
      vivo = false;
    },
  };
}
