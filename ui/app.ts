// Tela do navegador do Ambiance (módulo G). Monta o topo, troca as telas pela rota e cuida do que
// atravessa as telas: consultas de hoje (a cada 30 s), gravação em andamento e o botão do canto.
import { app } from "./contexto";
import { celular, h, icone, limpar, logo, preencher } from "./dom";
import { MEDICO, primeiroNome } from "./estado";
import { enviarSobras } from "./copia";
import { montarFlutuante } from "./flutuante";
import { aoMudarSessao, sessaoAtual } from "./sala";
import { montarConsulta } from "./telas/consulta";
import { montarLista, type Tela } from "./telas/consultas";
import { montarInicio } from "./telas/inicio";

function iniciar(): void {
  const raiz = document.getElementById("app") ?? document.body.appendChild(h("div", { id: "app" }));

  // ---------- Topo ----------
  const voltar = h("button", { class: "ft-ic am-voltar", type: "button", "aria-label": "Voltar para a lista" }, icone("ant"));
  voltar.addEventListener("click", () => app.ir({ tela: "consultas" }));
  const marca = h(
    "a",
    { class: "am-marca", href: "./", "aria-label": "Ambiance, início" },
    h("span", { class: "ft-marca-ic" }, logo(22, 1.6)),
    h("span", { class: "ft-marca" }, "Ambiance"),
  );
  marca.addEventListener("click", (e) => {
    e.preventDefault();
    app.ir({ tela: "inicio" });
  });
  const rotNav = h("span", {}, "Início");
  const icNav = icone("voltar");
  const nav = h("button", { class: "ft-btn discreto pequeno am-nav", type: "button" }, icNav, rotNav);
  nav.addEventListener("click", () => app.ir(app.rota.tela === "inicio" ? { tela: "consultas" } : { tela: "inicio" }));
  const topo = h(
    "header",
    { class: "ft-barra am-topo" },
    voltar,
    marca,
    h("span", { class: "ft-espaco" }),
    nav,
    h("span", { class: "ft-ini p", role: "img", "aria-label": MEDICO.tratamento }, MEDICO.iniciais),
  );

  // Faixa: gravação em andamento enquanto o médico olha outra tela.
  const faixaTexto = h("span", { class: "am-faixa-texto" });
  const faixaBtn = h("button", { class: "ft-btn principal pequeno", type: "button" }, "Voltar à consulta");
  const faixa = h("div", { class: "am-faixa", role: "status", hidden: true }, h("span", { class: "ft-vivo" }, h("span", { class: "ft-ponto" })), faixaTexto, faixaBtn);
  faixaBtn.addEventListener("click", () => {
    const s = sessaoAtual();
    if (s) app.ir({ tela: "consulta", id: s.consulta.id });
  });

  const corpo = h("div", { class: "am-corpo" });
  const pagina = h(
    "div",
    { class: "ft-pagina am-pagina" },
    h("div", { class: "ft-luz ft-refletor", "aria-hidden": "true" }),
    h("div", { class: "ft-luz ft-cone", "aria-hidden": "true" }),
    topo,
    faixa,
    corpo,
    h("div", { class: "ft-luz ft-cone-base", "aria-hidden": "true" }),
  );
  const flutuante = montarFlutuante();
  limpar(raiz);
  raiz.append(pagina, flutuante.el);

  // ---------- Telas ----------
  let telas: Tela[] = [];
  let desenho = "";

  const desenhar = () => {
    const r = app.rota;
    const cel = celular();
    pagina.classList.toggle("celular", cel);
    document.body.classList.toggle("am-celular", cel);
    pagina.dataset.tela = r.tela;
    const chave = `${r.tela}:${r.tela === "consulta" ? r.id : ""}:${cel ? "c" : "g"}`;

    // Topo
    voltar.hidden = !(cel && r.tela === "consulta");
    rotNav.textContent = r.tela === "inicio" ? "Consultas de hoje" : "Início";
    icNav.hidden = r.tela === "inicio" || cel;
    flutuante.mostrar(r.tela !== "inicio");
    desenharFaixa();
    preencher(topo);

    if (chave === desenho) return;
    // No computador, a coluna da lista fica montada entre "consultas" e "consulta/<id>".
    const comColuna = !cel && r.tela !== "inicio";
    const tinhaColuna = !desenho.endsWith(":c") && (desenho.startsWith("consultas") || desenho.startsWith("consulta:"));
    desenho = chave;
    if (comColuna && tinhaColuna && telas.length === 2) {
      telas[1]!.desmontar();
      const principal = r.tela === "consulta" ? montarConsulta(r.id) : vazioConsultas();
      const main = corpo.querySelector(".am-principal")!;
      limpar(main);
      main.append(principal.el);
      telas[1] = principal;
      preencher(main);
      (main as HTMLElement).scrollTop = 0;
      return;
    }
    for (const t of telas) t.desmontar();
    telas = [];
    limpar(corpo);
    if (r.tela === "inicio") {
      const t = montarInicio();
      telas = [t];
      corpo.append(t.el);
    } else if (cel) {
      const t = r.tela === "consulta" ? montarConsulta(r.id) : montarLista("cheia");
      telas = [t];
      corpo.append(t.el);
      if (r.tela === "consultas") document.title = "Hoje, Ambiance";
    } else {
      const lista = montarLista("coluna");
      const principal = r.tela === "consulta" ? montarConsulta(r.id) : vazioConsultas();
      telas = [lista, principal];
      corpo.append(h("div", { class: "am-duas" }, lista.el, h("main", { class: "am-principal" }, principal.el)));
    }
    preencher(corpo);
  };

  const desenharFaixa = () => {
    const s = sessaoAtual();
    const r = app.rota;
    const mostrar = !!s && s.etapa !== "preparando" && !(r.tela === "consulta" && r.id === s.consulta.id);
    faixa.hidden = !mostrar;
    if (s && mostrar) {
      faixaTexto.textContent =
        s.modo === "video"
          ? `Sala aberta com ${primeiroNome(s.consulta.pacienteNome)}.`
          : `Gravando a consulta de ${primeiroNome(s.consulta.pacienteNome)}.`;
    }
  };

  app.aoMudarRota(desenhar);
  aoMudarSessao(desenharFaixa);
  window.addEventListener("popstate", () => {
    app.rota = app.lerRota();
    desenhar();
  });
  const mq = window.matchMedia("(max-width: 767px)");
  mq.addEventListener("change", () => {
    // Não desmonta a sala no meio da consulta só porque a janela mudou de largura.
    if (sessaoAtual()?.etapa === "na_sala") return;
    desenhar();
  });

  // Gravação em andamento: avisa antes de fechar a página.
  window.addEventListener("beforeunload", (e) => {
    const s = sessaoAtual();
    if (s && (s.etapa === "na_sala" || s.etapa === "encerrando" || s.etapa === "caiu")) {
      e.preventDefault();
      e.returnValue = "";
    }
  });

  app.rota = app.lerRota();
  app.ir(app.rota, { substituir: true });
  void app.recarregarHoje();
  window.setInterval(() => {
    if (document.visibilityState === "visible") void app.recarregarHoje();
  }, 30_000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void app.recarregarHoje();
  });

  // Botão do canto acima do dock do celular: mede o dock da tela atual.
  let dockObservado: Element | null = null;
  const medidor = new ResizeObserver(() => {
    const alt = dockObservado instanceof HTMLElement ? dockObservado.offsetHeight : 0;
    document.documentElement.style.setProperty("--sobre-dock", alt + "px");
  });
  const acharDock = () => {
    const d = corpo.querySelector(".ft-dock");
    if (d === dockObservado) return;
    if (dockObservado) medidor.unobserve(dockObservado);
    dockObservado = d;
    if (d) medidor.observe(d);
    else document.documentElement.style.setProperty("--sobre-dock", "0px");
  };
  new MutationObserver(acharDock).observe(corpo, { childList: true, subtree: true });
  acharDock();

  // Sobras da cópia de segurança de uma vez anterior (página fechada no meio).
  void enviarSobras();
}

function vazioConsultas(): Tela {
  const el = h(
    "div",
    { class: "ft-vazio am-vazio-consulta" },
    h("h3", {}, "Escolha uma consulta na lista"),
    h("p", {}, "Para gravar sem horário marcado, busque o paciente no alto da lista."),
  );
  return { el, desmontar: () => {} };
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", iniciar);
else iniciar();
