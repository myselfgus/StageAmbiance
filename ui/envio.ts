// Enviar uma gravação feita em outro lugar (áudio ou vídeo): descobre a pasta do paciente,
// pergunta quando houver dúvida e envia com barra de progresso. A transcrição segue o caminho de sempre.
import type { PlanoEnvio } from "../src/contratos";
import { api, enviarArquivo, ErroTela, mensagemDe } from "./api";
import { app } from "./contexto";
import { avisar, h, icone } from "./dom";
import { iniciaisDe, type PacienteAchado } from "./estado";
import { abrirFolha, trocar, type Folha } from "./folha";

function tamanho(bytes: number): string {
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(1).replace(".", ",") + " GB";
  if (bytes >= 1024 ** 2) return Math.round(bytes / 1024 ** 2) + " MB";
  return Math.max(1, Math.round(bytes / 1024)) + " KB";
}

/** Precisa ser chamado dentro do clique: o navegador só abre o seletor de arquivo com um gesto. */
export function enviarGravacao(o: { slug?: string | null } = {}): void {
  const input = h("input", { type: "file", accept: "audio/*,video/*", class: "am-oculto", tabindex: "-1" });
  document.body.append(input);
  input.addEventListener("change", () => {
    const f = input.files?.[0];
    input.remove();
    if (f) void fluxo(f, o.slug ?? null);
  });
  input.addEventListener("cancel", () => input.remove());
  input.click();
}

async function fluxo(arquivo: File, slugInicial: string | null): Promise<void> {
  const folha = abrirFolha("Enviar uma gravação");
  const cab = h(
    "div",
    { class: "am-arquivo" },
    icone("anexo"),
    h("span", { class: "am-arquivo-nome" }, h("b", {}, arquivo.name), h("small", {}, tamanho(arquivo.size))),
  );
  const area = h("div", { class: "am-envio-area" });
  trocar(folha.corpo, cab, area);
  await planejar(folha, area, arquivo, slugInicial);
}

async function planejar(folha: Folha, area: HTMLElement, arquivo: File, slug: string | null): Promise<void> {
  trocar(area, h("p", { class: "am-apagado", role: "status" }, "Conferindo para qual paciente vai…"));
  let plano: PlanoEnvio;
  try {
    plano = await api.planoEnvio({
      nomeArquivo: arquivo.name,
      tamanho: arquivo.size,
      ...(arquivo.lastModified ? { gravadoEm: new Date(arquivo.lastModified).toISOString() } : {}),
      ...(slug ? { slug } : {}),
    });
  } catch (e) {
    trocar(
      area,
      h("p", { class: "ft-erro", role: "alert" }, mensagemDe(e)),
      h(
        "div",
        { class: "am-linha-botoes" },
        h("button", { class: "ft-btn contorno", type: "button", onclick: () => void planejar(folha, area, arquivo, slug) }, "Tentar de novo"),
      ),
    );
    return;
  }
  if (plano.pronto && plano.slug && plano.consulta && plano.arquivo) {
    confirmar(folha, area, arquivo, plano);
    return;
  }
  escolherPaciente(folha, area, arquivo, plano);
}

function confirmar(folha: Folha, area: HTMLElement, arquivo: File, plano: PlanoEnvio): void {
  const nome = plano.pacienteNome ?? "o paciente";
  const enviar = h(
    "button",
    { class: "ft-btn principal am-alto", type: "button" },
    icone("enviar"),
    h("span", {}, `Enviar para ${nome}`),
  );
  const trocarBtn = h("button", { class: "ft-btn discreto", type: "button" }, "Trocar paciente");
  trocar(
    area,
    h(
      "div",
      { class: "ft-pessoa am-estatico" },
      h("span", { class: "ft-ini" }, iniciaisDe(nome)),
      h("span", {}, h("b", {}, nome), h("small", {}, "A transcrição e os documentos ficam na pasta deste paciente.")),
    ),
    plano.aviso ? h("p", { class: "am-apagado" }, plano.aviso) : "",
    h("div", { class: "am-coluna-botoes" }, enviar, trocarBtn),
  );
  trocarBtn.addEventListener("click", () => escolherPaciente(folha, area, arquivo, { ...plano, candidatos: plano.candidatos ?? [] }));
  enviar.addEventListener("click", () => void subir(folha, area, arquivo, plano));
  enviar.focus();
}

function escolherPaciente(folha: Folha, area: HTMLElement, arquivo: File, plano: PlanoEnvio): void {
  const lista = h("div", { class: "am-lista-pacientes", role: "list" });
  const desenhar = (ps: { slug: string; nome: string }[], vazio: string) => {
    if (ps.length === 0) {
      trocar(lista, h("p", { class: "am-apagado" }, vazio));
      return;
    }
    trocar(
      lista,
      ...ps.map((p) =>
        h(
          "button",
          { class: "ft-pessoa", type: "button", role: "listitem", onclick: () => void planejar(folha, area, arquivo, p.slug) },
          h("span", { class: "ft-ini" }, iniciaisDe(p.nome)),
          h("span", {}, h("b", {}, p.nome)),
        ),
      ),
    );
  };
  const busca = h("input", { type: "search", placeholder: "Buscar paciente", "aria-label": "Buscar paciente", autocomplete: "off" });
  let tempo = 0;
  let ultima = "";
  busca.addEventListener("input", () => {
    window.clearTimeout(tempo);
    const q = busca.value.trim();
    if (q.length < 2) {
      desenhar(plano.candidatos, "Escreva o nome do paciente.");
      return;
    }
    tempo = window.setTimeout(async () => {
      ultima = q;
      try {
        const achados: PacienteAchado[] = await api.pacientes(q);
        if (ultima !== q) return;
        desenhar(
          achados.filter((p): p is PacienteAchado & { slug: string } => !!p.slug).map((p) => ({ slug: p.slug, nome: p.nome })),
          "Nenhum paciente com esse nome.",
        );
      } catch (e) {
        trocar(lista, h("p", { class: "ft-erro", role: "alert" }, mensagemDe(e)));
      }
    }, 280);
  });
  trocar(
    area,
    h("p", { class: "am-pergunta" }, plano.candidatos.length ? "De qual paciente é esta gravação?" : "Não achei o paciente pelo nome do arquivo. Escolha a pasta."),
    plano.aviso ? h("p", { class: "am-apagado" }, plano.aviso) : "",
    h("label", { class: "ft-busca" }, icone("buscar"), busca),
    lista,
  );
  desenhar(plano.candidatos, "Escreva o nome do paciente.");
  busca.focus();
}

async function subir(folha: Folha, area: HTMLElement, arquivo: File, plano: PlanoEnvio): Promise<void> {
  const nome = plano.pacienteNome ?? "o paciente";
  const barra = h("span", { class: "am-progresso-barra" });
  const pct = h("span", { class: "am-progresso-num" }, "0%");
  const progresso = h(
    "div",
    { class: "am-progresso", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": "0", "aria-label": "Envio da gravação" },
    barra,
  );
  const parar = new AbortController();
  const cancelar = h("button", { class: "ft-btn discreto", type: "button", onclick: () => parar.abort() }, "Cancelar envio");
  trocar(
    area,
    h("p", { class: "am-pergunta", role: "status" }, `Enviando para ${nome}…`),
    h("div", { class: "am-progresso-linha" }, progresso, pct),
    h("div", { class: "am-linha-botoes" }, cancelar),
  );
  folha.travar(true);
  const antesDeSair = (e: BeforeUnloadEvent) => e.preventDefault();
  window.addEventListener("beforeunload", antesDeSair);
  try {
    await enviarArquivo({ slug: plano.slug!, consulta: plano.consulta!, arquivo: plano.arquivo! }, arquivo, (f) => {
      const n = Math.round(f * 100);
      barra.style.width = n + "%";
      pct.textContent = n + "%";
      progresso.setAttribute("aria-valuenow", String(n));
    });
  } catch (e) {
    folha.travar(false);
    window.removeEventListener("beforeunload", antesDeSair);
    if (e instanceof ErroTela && e.codigo === "cancelado") {
      confirmar(folha, area, arquivo, plano);
      return;
    }
    trocar(
      area,
      h("p", { class: "ft-erro", role: "alert" }, mensagemDe(e)),
      h(
        "div",
        { class: "am-linha-botoes" },
        h("button", { class: "ft-btn principal", type: "button", onclick: () => void subir(folha, area, arquivo, plano) }, "Enviar de novo"),
      ),
    );
    return;
  }
  folha.travar(false);
  window.removeEventListener("beforeunload", antesDeSair);
  const fechar = h("button", { class: "ft-btn principal am-alto", type: "button", onclick: () => folha.fechar() }, "Fechar");
  trocar(
    area,
    h(
      "div",
      { class: "ft-cartao info ft-sinal verde am-cartao-copia" },
      h("span", { class: "ft-fio-lado" }),
      h("b", {}, "Gravação enviada"),
      h("small", {}, `A transcrição e os documentos aparecem na pasta de ${nome}.`),
    ),
    h("div", { class: "am-coluna-botoes" }, fechar),
  );
  fechar.focus();
  avisar("Gravação enviada.");
  void app.recarregarHoje();
}
