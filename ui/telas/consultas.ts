// Lista "Hoje": coluna à esquerda no computador, tela inteira no celular.
// Busca filtra as consultas de hoje e acha outros pacientes para uma consulta sem horário.
import type { ConsultaResumo } from "../../src/contratos";
import { api, mensagemDe } from "../api";
import { app } from "../contexto";
import { h, icone, limpar, ocupar, preencher } from "../dom";
import { enviarGravacao } from "../envio";
import { combinaBusca, corDaFase, iniciaisDe, textoModalidade, type PacienteAchado } from "../estado";
import { emAndamento } from "../sala";

export interface Tela {
  el: HTMLElement;
  desmontar(): void;
}

function situacaoVista(c: ConsultaResumo): { texto: string; cor: string } {
  const local = emAndamento(c.id);
  if (local === "ambiente") return { texto: "Gravando", cor: "var(--ao-vivo)" };
  if (local === "video") return { texto: "Na sala", cor: "var(--ao-vivo)" };
  const agora = c.situacao === "Agora";
  return { texto: c.situacao, cor: corDaFase(c.fase, agora) };
}

/** Abre uma consulta nova (sem horário) para o paciente achado na busca. */
async function novaConsulta(p: PacienteAchado, botao: HTMLButtonElement, rotulo: HTMLElement, erro: HTMLElement): Promise<void> {
  const solta = ocupar(botao, rotulo, "Abrindo…");
  erro.textContent = "";
  try {
    if (!p.userId) throw new Error("sem cadastro");
    const c = await api.novaConsulta(p.userId);
    app.guardarConsulta(c);
    if (app.gravarAgora) {
      app.gravarAgora = false;
      app.pendente = { consultaId: c.id, fazer: "gravar" };
    }
    app.ir({ tela: "consulta", id: c.id });
    void app.recarregarHoje();
  } catch (e) {
    erro.textContent = e instanceof Error && e.message === "sem cadastro" ? "Este paciente ainda não tem cadastro completo." : mensagemDe(e);
  } finally {
    solta();
  }
}

/** Busca + lista. `modo` muda o desenho (coluna ou tela cheia), não o comportamento. */
export function montarLista(modo: "coluna" | "cheia"): Tela {
  const selecionada = () => (app.rota.tela === "consulta" ? app.rota.id : null);

  const entrada = h("input", {
    type: "search",
    placeholder: "Buscar paciente",
    "aria-label": "Buscar paciente",
    autocomplete: "off",
    enterkeyhint: "search",
  });
  const busca = h("label", { class: "ft-busca am-busca" }, icone("buscar"), entrada);
  const dica = h("p", { class: "am-dica", hidden: true }, "Escolha o paciente para começar a gravar.");
  const lista = h("div", { class: "am-hoje", role: "list", "aria-label": "Consultas de hoje" });
  const outros = h("div", { class: "am-outros", "aria-live": "polite" });
  const erroNova = h("p", { class: "ft-erro am-erro-nova", role: "alert" });
  let achados: PacienteAchado[] = [];
  let buscando = false;
  let tempo = 0;
  let ultima = "";

  const desenharHoje = () => {
    limpar(lista);
    const q = entrada.value;
    if (!app.hoje && !app.erroHoje) {
      for (let i = 0; i < 4; i++) lista.append(h("div", { class: "ft-esqueleto am-esq-linha", "aria-hidden": "true" }));
      return;
    }
    if (app.erroHoje && !app.hoje) {
      lista.append(
        h("p", { class: "ft-erro", role: "alert" }, app.erroHoje),
        h("button", { class: "ft-btn contorno pequeno", type: "button", onclick: () => void app.recarregarHoje() }, "Tentar de novo"),
      );
      return;
    }
    for (const aviso of app.hoje?.avisos ?? []) lista.append(h("p", { class: "am-aviso-lista" }, aviso));
    const cs = app.consultas().filter((c) => combinaBusca(c.pacienteNome, q));
    if (cs.length === 0) {
      lista.append(h("p", { class: "am-apagado am-vazio-lista" }, q ? "Nenhuma consulta de hoje com esse nome." : "Nenhuma consulta marcada para hoje."));
    }
    for (const c of cs) {
      const s = situacaoVista(c);
      const abrir = () => {
        if (app.gravarAgora) {
          app.gravarAgora = false;
          app.pendente = { consultaId: c.id, fazer: "gravar" };
        }
        app.ir({ tela: "consulta", id: c.id });
      };
      const atual = selecionada() === c.id ? "true" : "false";
      if (modo === "coluna") {
        lista.append(
          h(
            "button",
            { class: "ft-pessoa am-item", type: "button", role: "listitem", "aria-current": atual, onclick: abrir },
            h("span", { class: "am-hora" }, c.hora),
            h(
              "span",
              { class: "am-item-texto" },
              h("b", {}, c.pacienteNome),
              h("small", {}, h("span", { class: "ft-ponto am-ponto-p", style: `--sinal: ${s.cor}` }), s.texto),
            ),
          ),
        );
      } else {
        lista.append(
          h(
            "button",
            { class: "ft-pessoa am-item-cheio", type: "button", role: "listitem", "aria-current": atual, onclick: abrir },
            h("span", { class: "ft-ini" }, c.iniciais || iniciaisDe(c.pacienteNome)),
            h("span", { class: "am-item-texto" }, h("b", {}, c.pacienteNome), h("small", {}, `${c.hora}, ${textoModalidade(c)}. ${s.texto}`)),
            h("span", { class: "ft-ponto", style: `--sinal: ${s.cor}`, "aria-hidden": "true" }),
          ),
        );
      }
    }
  };

  const desenharOutros = () => {
    limpar(outros);
    const q = entrada.value.trim();
    if (q.length < 2) return;
    const deHoje = new Set(app.consultas().map((c) => c.slug ?? c.userId ?? ""));
    // Consulta sem horário precisa do cadastro (userId).
    const lista2 = achados.filter((p) => p.userId && !deHoje.has(p.slug ?? p.userId ?? "-"));
    outros.append(h("span", { class: "ft-coluna-cab am-cab" }, "Consulta sem horário"));
    if (buscando && lista2.length === 0) {
      outros.append(h("p", { class: "am-apagado" }, "Buscando…"));
      return;
    }
    if (lista2.length === 0) {
      outros.append(h("p", { class: "am-apagado" }, "Nenhum outro paciente com esse nome."));
      return;
    }
    for (const p of lista2.slice(0, 8)) {
      const rotulo = h("small", {}, app.gravarAgora ? "Gravar agora" : "Abrir uma consulta agora");
      const b = h(
        "button",
        { class: "ft-pessoa am-item", type: "button" },
        h("span", { class: "ft-ini p" }, iniciaisDe(p.nome)),
        h("span", { class: "am-item-texto" }, h("b", {}, p.nome), rotulo),
      );
      b.addEventListener("click", () => void novaConsulta(p, b, rotulo, erroNova));
      outros.append(b);
    }
    outros.append(erroNova);
  };

  entrada.addEventListener("input", () => {
    desenharHoje();
    window.clearTimeout(tempo);
    const q = entrada.value.trim();
    if (q.length < 2) {
      achados = [];
      desenharOutros();
      return;
    }
    buscando = true;
    desenharOutros();
    tempo = window.setTimeout(async () => {
      ultima = q;
      try {
        const r = await api.pacientes(q);
        if (ultima !== q) return;
        achados = r;
      } catch (e) {
        achados = [];
        erroNova.textContent = mensagemDe(e);
      } finally {
        buscando = false;
        desenharOutros();
      }
    }, 280);
  });

  const enviarBtn = h(
    "button",
    { class: "ft-btn discreto am-enviar", type: "button", onclick: () => enviarGravacao() },
    icone("anexo"),
    "Enviar uma gravação",
  );

  let el: HTMLElement;
  if (modo === "coluna") {
    el = h(
      "nav",
      { class: "ft-coluna am-coluna", "aria-label": "Consultas de hoje" },
      busca,
      h("span", { class: "ft-coluna-cab am-cab" }, "Hoje"),
      lista,
      outros,
      h("span", { class: "ft-espaco" }),
      enviarBtn,
    );
  } else {
    const gravarAgora = h(
      "button",
      {
        class: "ft-btn principal am-alto",
        type: "button",
        onclick: () => {
          app.gravarAgora = true;
          dica.hidden = false;
          entrada.focus();
          desenharOutros();
        },
      },
      icone("mic"),
      "Gravar agora",
    );
    el = h(
      "div",
      { class: "am-tela-lista" },
      h(
        "div",
        { class: "am-rolagem am-lista-cheia" },
        h("h1", { class: "ft-titulo-pagina am-titulo-hoje" }, "Hoje"),
        busca,
        dica,
        lista,
        outros,
      ),
      h("div", { class: "ft-dock am-dock" }, gravarAgora, enviarBtn),
    );
  }

  desenharHoje();
  preencher(el);
  const desligar = app.aoMudarHoje(() => {
    desenharHoje();
    preencher(lista);
  });
  const desligarRota = app.aoMudarRota(() => desenharHoje());
  return {
    el,
    desmontar: () => {
      desligar();
      desligarRota();
      window.clearTimeout(tempo);
      app.gravarAgora = false;
    },
  };
}
