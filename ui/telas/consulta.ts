// Uma consulta: escolhe o que mostrar pela fase (três escolhas, gravando, sala, preparo, documentos).
import type { ConsultaResumo } from "../../src/contratos";
import { copiarLink } from "../acoes";
import { api, mensagemDe } from "../api";
import { app } from "../contexto";
import { enviarSobrasDa } from "../copia";
import { celular, h, icone, limpar, ocupar, preencher, textoTemporario } from "../dom";
import { enviarGravacao } from "../envio";
import { iniciaisDe, quandoDaConsulta, vistaDaConsulta, type Vista } from "../estado";
import { apagarNotas } from "../notas";
import { definirSessao, emAndamento, novoContextoDeAudio, Sessao, sessaoAtual } from "../sala";
import type { Tela } from "./consultas";
import { montarDocumentos } from "./documentos";
import { montarGravando } from "./gravando";
import { montarPreparo } from "./preparo";
import { montarSalaVideo } from "./sala-video";

export interface Contexto {
  consulta: ConsultaResumo;
  celular: boolean;
  /** Recalcula a vista (depois de gravar, encerrar, documentos prontos). */
  atualizar(): void;
}

export function montarConsulta(id: string): Tela {
  const ehCelular = celular();
  const raiz = h("div", { class: "am-consulta" + (ehCelular ? " celular" : "") });
  const titulo = h("h1", { class: "ft-titulo-pagina am-nome" });
  const quando = h("span", { class: "am-quando" });
  const cab = h("div", { class: "am-cab-consulta" }, titulo, quando);
  const area = h("div", { class: "am-vista" });
  if (!ehCelular) raiz.append(cab);
  raiz.append(area);

  let atual: { vista: Vista | "carregando" | "erro"; tela: Tela | null } = { vista: "carregando", tela: null };
  let consulta: ConsultaResumo | undefined = app.consulta(id);
  let vivo = true;

  const trocarTela = (vista: typeof atual.vista, t: Tela | null) => {
    atual.tela?.desmontar();
    limpar(area);
    atual = { vista, tela: t };
    if (t) area.append(t.el);
    preencher(area);
  };

  const atualizar = () => {
    if (!vivo) return;
    consulta = app.consulta(id) ?? consulta;
    if (!consulta) return;
    titulo.textContent = consulta.pacienteNome;
    quando.textContent = quandoDaConsulta(consulta);
    document.title = `${consulta.pacienteNome}, Ambiance`;
    const vista = vistaDaConsulta(consulta, emAndamento(id));
    if (vista === atual.vista) return;
    const ctx: Contexto = { consulta, celular: ehCelular, atualizar };
    trocarTela(vista, criar(vista, ctx));
  };

  const carregar = async () => {
    if (consulta) {
      atualizar();
      return;
    }
    trocarTela("carregando", {
      el: h(
        "div",
        { class: "am-carregando", "aria-busy": "true" },
        h("div", { class: "ft-esqueleto", style: "height: 32px; width: 240px" }),
        h("div", { class: "ft-esqueleto", style: "height: 150px; margin-top: 22px" }),
      ),
      desmontar: () => {},
    });
    try {
      const c = await api.consulta(id);
      if (!vivo) return;
      if (!c) throw new Error();
      app.guardarConsulta(c);
      consulta = c;
      atualizar();
    } catch (e) {
      if (!vivo) return;
      trocarTela("erro", {
        el: h(
          "div",
          { class: "ft-vazio" },
          h("h3", {}, "Esta consulta não abriu"),
          h("p", {}, e instanceof Error && e.message ? mensagemDe(e) : "Não encontrei esta consulta. Volte para a lista e escolha de novo."),
          h("button", { class: "ft-btn contorno", type: "button", onclick: () => app.ir({ tela: "consultas" }) }, "Ver as consultas de hoje"),
        ),
        desmontar: () => {},
      });
    }
  };

  void carregar();
  const desligarHoje = app.aoMudarHoje(atualizar);

  return {
    el: raiz,
    desmontar: () => {
      vivo = false;
      desligarHoje();
      atual.tela?.desmontar();
      document.body.classList.remove("am-em-sala");
    },
  };
}

function criar(vista: Vista, ctx: Contexto): Tela {
  switch (vista) {
    case "gravando":
      return montarGravando(ctx);
    case "sala":
      return montarSalaVideo(ctx);
    case "preparo":
      return montarPreparo(ctx);
    case "documentos":
      return montarDocumentos(ctx);
    case "interrompida":
      return montarInterrompida(ctx);
    case "falhou":
    case "escolher":
      return montarEscolher(ctx);
  }
}

// ---------- Começar ----------

/** Gravar o ambiente: o contexto de áudio nasce aqui, no clique. */
export function comecarGravacao(ctx: Contexto, aoErro: (m: string) => void, aoFim: () => void): void {
  const existente = sessaoAtual();
  if (existente && existente.consulta.id !== ctx.consulta.id) {
    aoErro(`Encerre antes a consulta de ${existente.consulta.pacienteNome}.`);
    aoFim();
    return;
  }
  const audio = novoContextoDeAudio();
  void audio?.resume().catch(() => {});
  void (async () => {
    try {
      const s = await Sessao.abrir(ctx.consulta, "ambiente", audio);
      definirSessao(s);
      await s.entrar();
      app.marcarFase(ctx.consulta.id, "gravando", "Gravando");
      ctx.atualizar();
    } catch (e) {
      const s = sessaoAtual();
      if (s && s.consulta.id === ctx.consulta.id && s.etapa === "preparando") {
        await s.desistir();
        definirSessao(null);
      }
      aoErro(e instanceof Error && e.message ? e.message : mensagemDe(e));
    } finally {
      aoFim();
    }
  })();
}

/** Abrir sala de vídeo: vai para a tela de preparo (câmera, microfone). */
export function comecarSala(ctx: Contexto, aoErro: (m: string) => void, aoFim: () => void): void {
  const existente = sessaoAtual();
  if (existente && existente.consulta.id !== ctx.consulta.id) {
    aoErro(`Encerre antes a consulta de ${existente.consulta.pacienteNome}.`);
    aoFim();
    return;
  }
  const audio = novoContextoDeAudio();
  void audio?.resume().catch(() => {});
  void (async () => {
    try {
      const s = await Sessao.abrir(ctx.consulta, "video", audio);
      definirSessao(s);
      ctx.atualizar();
    } catch (e) {
      aoErro(e instanceof Error && e.message ? e.message : mensagemDe(e));
    } finally {
      aoFim();
    }
  })();
}

// ---------- Três escolhas ----------

function escolha(ic: string, titulo: string, texto: string, f: (b: HTMLButtonElement, r: HTMLElement) => void): HTMLButtonElement {
  const rot = h("b", { class: "am-ch-titulo" }, titulo);
  const b = h("button", { class: "am-ch", type: "button" }, icone(ic, "font-size: 22px; color: var(--acento)"), rot, h("span", { class: "am-ch-texto" }, texto));
  b.addEventListener("click", () => f(b, rot));
  return b;
}

function montarEscolher(ctx: Contexto): Tela {
  const c = ctx.consulta;
  const erro = h("p", { class: "ft-erro", role: "alert" });
  erro.hidden = true;
  const mostrarErro = (m: string) => {
    erro.textContent = m;
    erro.hidden = !m;
  };

  const gravar = (b: HTMLButtonElement, r: HTMLElement) => {
    mostrarErro("");
    const solta = ocupar(b, r, "Abrindo o microfone…");
    comecarGravacao(ctx, mostrarErro, solta);
  };
  const sala = (b: HTMLButtonElement, r: HTMLElement) => {
    mostrarErro("");
    const solta = ocupar(b, r, "Abrindo a sala…");
    comecarSala(ctx, mostrarErro, solta);
  };
  const enviar = () => enviarGravacao({ slug: c.slug });
  const rotLink = h("span", {}, "Copiar link do paciente");
  const copiar = async () => {
    if (await copiarLink(c.id)) textoTemporario(rotLink, "Link copiado");
  };

  const aviso =
    c.fase === "falhou" && c.aviso
      ? h(
          "div",
          { class: "ft-cartao info ft-sinal vermelho am-cartao-copia", role: "status" },
          h("span", { class: "ft-fio-lado" }),
          h("b", {}, "Esta consulta parou no caminho"),
          h("small", {}, c.aviso),
        )
      : c.aviso
        ? h("p", { class: "am-apagado" }, c.aviso)
        : null;

  // Pedido do agente ou das sugestões: já começa (o clique veio de lá).
  const p = app.pendente;
  let auto: "gravar" | "sala" | null = null;
  if (p && p.consultaId === c.id && (p.fazer === "gravar" || p.fazer === "sala")) {
    auto = p.fazer;
    app.pendente = null;
  }

  if (ctx.celular) {
    const bGravar = h("button", { class: "ft-btn principal am-alto", type: "button" }, icone("mic"), h("span", {}, "Gravar o ambiente"));
    const bSala = h("button", { class: "ft-btn contorno am-alto", type: "button" }, icone("tele"), h("span", {}, "Abrir sala de vídeo"));
    bGravar.addEventListener("click", () => gravar(bGravar, bGravar.lastElementChild as HTMLElement));
    bSala.addEventListener("click", () => sala(bSala, bSala.lastElementChild as HTMLElement));
    const el = h(
      "div",
      { class: "am-tela-cheia" },
      h(
        "div",
        { class: "am-rolagem am-pronta-celular" },
        h("span", { class: "ft-ini g" }, c.iniciais || iniciaisDe(c.pacienteNome)),
        h("h1", { class: "ft-titulo-pagina am-nome-celular" }, c.pacienteNome),
        h("span", { class: "am-quando" }, quandoDaConsulta(c)),
        aviso,
        erro,
      ),
      h(
        "div",
        { class: "ft-dock am-dock" },
        bGravar,
        bSala,
        h(
          "div",
          { class: "am-dock-par" },
          h("button", { class: "ft-btn discreto", type: "button", onclick: enviar }, icone("anexo"), "Enviar gravação"),
          h("button", { class: "ft-btn discreto", type: "button", onclick: () => void copiar() }, icone("link"), rotLink),
        ),
      ),
    );
    if (auto === "gravar") gravar(bGravar, bGravar.lastElementChild as HTMLElement);
    if (auto === "sala") sala(bSala, bSala.lastElementChild as HTMLElement);
    return { el, desmontar: () => {} };
  }

  const chGravar = escolha("mic", "Gravar o ambiente", "Só o microfone. Para a consulta presencial.", gravar);
  const chSala = escolha("tele", "Abrir sala de vídeo", "A pessoa espera na sala de espera até você deixar entrar.", sala);
  const chEnviar = escolha("anexo", "Enviar gravação", "Áudio ou vídeo gravado em outro lugar.", () => enviar());
  const el = h(
    "div",
    { class: "am-escolher" },
    aviso,
    h("p", { class: "am-pergunta" }, "Como vai ser esta consulta?"),
    h("div", { class: "am-escolhas" }, chGravar, chSala, chEnviar),
    h(
      "div",
      {},
      h("button", { class: "ft-btn discreto pequeno", type: "button", onclick: () => void copiar() }, icone("link"), rotLink),
    ),
    erro,
  );
  if (auto === "gravar") gravar(chGravar, chGravar.querySelector(".am-ch-titulo") as HTMLElement);
  if (auto === "sala") sala(chSala, chSala.querySelector(".am-ch-titulo") as HTMLElement);
  return { el, desmontar: () => {} };
}

// ---------- Gravação interrompida (página recarregada no meio) ----------

function montarInterrompida(ctx: Contexto): Tela {
  const c = ctx.consulta;
  const erro = h("p", { class: "ft-erro", role: "alert" });
  erro.hidden = true;
  const mostrarErro = (m: string) => {
    erro.textContent = m;
    erro.hidden = !m;
  };
  const rotCont = h("span", {}, "Continuar gravando");
  const cont = h("button", { class: "ft-btn principal am-alto", type: "button" }, icone("mic"), rotCont);
  cont.addEventListener("click", () => {
    mostrarErro("");
    const solta = ocupar(cont, rotCont, "Abrindo o microfone…");
    if (c.fase === "sala") comecarSala(ctx, mostrarErro, solta);
    else comecarGravacao(ctx, mostrarErro, solta);
  });
  const rotEnc = h("span", {}, "Encerrar consulta");
  const enc = h("button", { class: "ft-btn contorno am-alto", type: "button" }, icone("parar"), rotEnc);
  enc.addEventListener("click", async () => {
    mostrarErro("");
    // O resto da gravação guardado neste aparelho sai antes do encerramento, que dispara a transcrição.
    const solta = ocupar(enc, rotEnc, "Enviando o resto da gravação…");
    try {
      await enviarSobrasDa(c.id);
      rotEnc.textContent = "Encerrando…";
      await api.encerrar(c.id);
      apagarNotas(c.id);
      app.marcarFase(c.id, "preparo", "Transcrevendo");
      ctx.atualizar();
    } catch (e) {
      mostrarErro(mensagemDe(e));
    } finally {
      solta();
    }
  });
  const texto = h(
    "div",
    { class: "am-interrompida" },
    ctx.celular ? h("h1", { class: "ft-titulo-pagina am-nome-celular" }, c.pacienteNome) : "",
    h(
      "div",
      { class: "ft-cartao info ft-sinal ambar am-cartao-copia" },
      h("span", { class: "ft-fio-lado" }),
      h("b", {}, "A gravação parou neste aparelho"),
      h("small", {}, "A página foi fechada ou recarregada no meio da consulta. O que já foi gravado está guardado."),
    ),
    erro,
  );
  const botoes = h("div", { class: ctx.celular ? "ft-dock am-dock" : "am-linha-botoes" }, cont, enc);
  const el = ctx.celular ? h("div", { class: "am-tela-cheia" }, h("div", { class: "am-rolagem am-pad" }, texto), botoes) : h("div", { class: "am-escolher" }, texto, botoes);
  return { el, desmontar: () => {} };
}
