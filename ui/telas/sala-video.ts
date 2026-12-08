// Sala de vídeo: preparo (câmera, microfone, alto-falante, desfocar, reduzir ruído) e a sala
// (sala de espera, palco, controles, notas, mensagens, quem está na sala). Sem transcrição na tela.
import { app } from "../contexto";
import { avisar, h, icone, limpar, ocupar, preencher } from "../dom";
import { formatarTempo, iniciaisDe, MEDICO, primeiroNome } from "../estado";
import { abrirFolha, type Folha } from "../folha";
import { definirSessao, sessaoAtual, type Participante, type Sessao } from "../sala";
import { textoCopia } from "../copia";
import type { Contexto } from "./consulta";
import type { Tela } from "./consultas";
import { guardarNotas, lerNotas } from "../notas";
import { corDaCopia, encerrarConsulta } from "./gravando";
import { montarSalaPronta } from "../sala-pronta";

type Rotulado = { b: HTMLButtonElement; r: HTMLElement };

function alternador(ic: string, classe: string, aoClicar: () => Promise<void> | void): Rotulado {
  const r = h("span", {});
  const b = h("button", { class: classe, type: "button", "aria-pressed": "false" }, icone(ic), r);
  b.addEventListener("click", () => void Promise.resolve(aoClicar()).catch(() => {}));
  return { b, r };
}

function marcar(t: Rotulado, ligado: boolean, ligadoTxt: string, desligadoTxt: string): void {
  t.b.setAttribute("aria-pressed", ligado ? "true" : "false");
  t.r.textContent = ligado ? ligadoTxt : desligadoTxt;
}

/** Botão redondo do celular: o texto vai no aria-label. */
function redondo(ic: string, rotulo: string, aoClicar: () => void, extra = ""): HTMLButtonElement {
  const b = h("button", { class: "am-redondo " + extra, type: "button", "aria-label": rotulo, title: rotulo }, icone(ic));
  b.addEventListener("click", aoClicar);
  return b;
}

// ---------- Seleção de aparelhos ----------

function seletores(s: Sessao): { el: HTMLElement; recarregar: () => Promise<void> } {
  const cam = h("select", { class: "am-sel" });
  const mic = h("select", { class: "am-sel" });
  const fal = h("select", { class: "am-sel" });
  const lCam = h("label", { class: "ft-rotulo" }, "Câmera", cam);
  const lMic = h("label", { class: "ft-rotulo" }, "Microfone", mic);
  const lFal = h("label", { class: "ft-rotulo" }, "Alto-falante", fal);
  let lista: { cameras: MediaDeviceInfo[]; mics: MediaDeviceInfo[]; falantes: MediaDeviceInfo[] } = { cameras: [], mics: [], falantes: [] };
  const encher = (sel: HTMLSelectElement, ds: MediaDeviceInfo[], atual: string | undefined, nome: string) => {
    limpar(sel);
    ds.forEach((d, i) => {
      const o = h("option", { value: d.deviceId }, d.label || `${nome} ${i + 1}`);
      if (d.deviceId === atual) o.selected = true;
      sel.append(o);
    });
    sel.disabled = ds.length === 0;
  };
  const recarregar = async () => {
    lista = await s.dispositivos();
    const a = s.atuais();
    encher(cam, lista.cameras, a.video, "Câmera");
    encher(mic, lista.mics, a.audio, "Microfone");
    encher(fal, lista.falantes, a.speaker, "Alto-falante");
    lCam.hidden = !s.video || lista.cameras.length === 0;
    // Safari e Firefox não deixam escolher a saída de som.
    lFal.hidden = lista.falantes.length === 0;
  };
  const trocar = (sel: HTMLSelectElement, ds: () => MediaDeviceInfo[]) =>
    sel.addEventListener("change", async () => {
      const d = ds().find((x) => x.deviceId === sel.value);
      if (!d) return;
      try {
        await s.usarDispositivo(d);
      } catch {
        avisar("Não deu para trocar o aparelho. Tente outro.", "erro");
        await recarregar();
      }
    });
  trocar(cam, () => lista.cameras);
  trocar(mic, () => lista.mics);
  trocar(fal, () => lista.falantes);
  void recarregar();
  return { el: h("div", { class: "am-seletores" }, lCam, lMic, lFal), recarregar };
}

/** Desfocar o fundo e reduzir ruído. Somem se o navegador não der conta. */
function efeitos(s: Sessao): { el: HTMLElement; atualizar: () => void } {
  const desf = alternador("imagem", "ft-btn contorno am-cheio", async () => {
    const ok = await s.desfocarFundo(!s.fundoDesfocado);
    if (!ok) {
      desf.b.hidden = true;
      avisar("Este navegador não desfoca o fundo.", "erro");
    }
  });
  desf.r.textContent = "Desfocar o fundo";
  const ruido = alternador("ouvir", "ft-btn contorno am-cheio", async () => {
    const ok = await s.reduzirRuido(!s.ruidoLigado);
    if (!ok) avisar("Não deu para reduzir o ruído neste navegador.", "erro");
  });
  ruido.r.textContent = "Reduzir ruído";
  const atualizar = () => {
    desf.b.setAttribute("aria-pressed", s.fundoDesfocado ? "true" : "false");
    desf.b.hidden = desf.b.hidden || !s.video;
    ruido.b.setAttribute("aria-pressed", s.ruidoLigado ? "true" : "false");
  };
  atualizar();
  return { el: h("div", { class: "am-par" }, desf.b, ruido.b), atualizar };
}

// ---------- Tela ----------

export function montarSalaVideo(ctx: Contexto): Tela {
  const s = sessaoAtual();
  if (!s) return { el: h("div"), desmontar: () => {} };
  const raiz = h("div", { class: "am-sala-raiz" });
  let parte: { nome: "preparar" | "sala"; tela: Tela } | null = null;

  const decidir = () => {
    const quer = s.etapa === "preparando" || s.etapa === "entrando" ? "preparar" : "sala";
    if (parte?.nome === quer) return;
    parte?.tela.desmontar();
    limpar(raiz);
    const t = quer === "preparar" ? montarPreparar(s, ctx) : montarSala(s, ctx);
    parte = { nome: quer, tela: t };
    raiz.append(t.el);
    preencher(raiz);
    document.body.classList.toggle("am-em-sala", quer === "sala" && ctx.celular);
  };
  decidir();
  const desligar = s.aoMudar(decidir);
  return {
    el: raiz,
    desmontar: () => {
      desligar();
      parte?.tela.desmontar();
      document.body.classList.remove("am-em-sala");
    },
  };
}

// ---------- Antes de entrar ----------

function montarPreparar(s: Sessao, ctx: Contexto): Tela {
  const c = ctx.consulta;
  const self = s.reuniao.self;
  const video = h("video", { class: "am-video am-espelho", autoplay: true, playsinline: true, muted: true });
  video.muted = true;
  const ini = h("span", { class: "ft-ini g am-ini-palco" }, MEDICO.iniciais);
  const nivel = h("div", { class: "am-nivel", "aria-hidden": "true" }, ...[6, 10, 14, 18, 22].map((a) => h("span", { style: `height:${a}px` })));
  const previa = h("div", { class: "am-previa" }, video, ini, h("span", { class: "am-rotulo-video" }, "Você"), nivel);
  if (s.video) self.registerVideoElement(video, true);
  if (self.audioEnabled) s.misturador?.ligar("mic", self.audioTrack);

  const mic = alternador("mic", "ft-btn contorno am-cheio", () => s.alternarMic());
  const cam = alternador("tele", "ft-btn contorno am-cheio", () => s.alternarCamera());
  const sel = seletores(s);
  const ef = efeitos(s);
  const erro = h("p", { class: "ft-erro", role: "alert" });
  erro.hidden = true;
  const rotAbrir = h("span", {}, "Abrir a sala");
  const abrir = h("button", { class: "ft-btn principal am-abrir", type: "button" }, icone("tele"), rotAbrir);
  abrir.addEventListener("click", async () => {
    erro.hidden = true;
    const solta = ocupar(abrir, rotAbrir, "Abrindo a sala…");
    try {
      await s.entrar();
      app.marcarFase(c.id, "sala", "Na sala");
    } catch (e) {
      erro.textContent = e instanceof Error ? e.message : "Não deu para abrir a sala. Tente de novo.";
      erro.hidden = false;
      solta();
    }
  });
  const voltar = h("button", { class: "ft-btn discreto", type: "button" }, "Voltar sem abrir");
  voltar.addEventListener("click", async () => {
    await s.desistir();
    definirSessao(null);
    ctx.atualizar();
  });
  const legenda = h(
    "span",
    { class: "ft-legenda am-legenda" },
    `A gravação começa quando a sala abre. ${primeiroNome(c.pacienteNome)} fica na sala de espera até você deixar entrar.`,
  );

  const atualizar = () => {
    marcar(mic, self.audioEnabled, "Microfone", "Microfone desligado");
    marcar(cam, self.videoEnabled, "Câmera", "Câmera desligada");
    cam.b.hidden = !s.video;
    const comVideo = s.video && self.videoEnabled;
    video.hidden = !comVideo;
    ini.hidden = comVideo;
    ef.atualizar();
    if (s.erro) {
      erro.textContent = s.erro;
      erro.hidden = false;
    }
  };
  atualizar();
  const desligar = s.aoMudar(atualizar);
  const aoTrocarAparelho = () => void sel.recarregar();
  navigator.mediaDevices?.addEventListener?.("devicechange", aoTrocarAparelho);

  // Nível do microfone (5 barras verdes).
  const barras = [...nivel.children] as HTMLElement[];
  const tempo = window.setInterval(() => {
    const v = self.audioEnabled ? (s.misturador?.nivel("mic") ?? 0) : 0;
    const acesas = Math.round(v * 5);
    barras.forEach((b, i) => (b.style.background = i < acesas ? "var(--sinal-verde)" : "#52525b"));
  }, 120);

  const lado = h(
    "div",
    { class: "am-preparar-lado" },
    h("span", { class: "am-preparar-titulo" }, "Antes de entrar"),
    sel.el,
    h("div", { class: "am-par" }, mic.b, cam.b),
    ef.el,
    ctx.celular ? "" : abrir,
    ctx.celular ? "" : legenda,
    erro,
    ctx.celular ? "" : voltar,
  );
  const el = ctx.celular
    ? h(
        "div",
        { class: "am-tela-cheia" },
        h("div", { class: "am-rolagem am-preparar celular" }, previa, lado, legenda),
        h("div", { class: "ft-dock am-dock" }, abrir, voltar),
      )
    : h("div", { class: "am-preparar" }, previa, lado);

  return {
    el,
    desmontar: () => {
      desligar();
      window.clearInterval(tempo);
      navigator.mediaDevices?.removeEventListener?.("devicechange", aoTrocarAparelho);
      try {
        self.deregisterVideoElement(video, true);
      } catch {
        /* já solto */
      }
    },
  };
}

// ---------- Na sala ----------

function montarSala(s: Sessao, ctx: Contexto): Tela {
  const c = ctx.consulta;
  const nomePaciente = c.pacienteNome;

  // A sala em si é a sala pronta da Cloudflare, a mesma do dr-teleconsulta (vídeo, áudio, sala de
  // espera, controles). Em volta, só o que é do Ambiance: gravando, encerrar e as notas.
  const salaPronta = montarSalaPronta(s.reuniao);
  const tempo = h("span", { class: "am-tempo-sala" }, "00:00");
  const selo = h("span", { class: "am-selo-gravando am-selo-barra" }, h("span", { class: "ft-ponto", style: "background: var(--ao-vivo)" }), ctx.celular ? "" : "Gravando ", tempo);
  const caiu = h("div", { class: "am-caiu", role: "alert", hidden: true });
  const rotEnc = h("span", {}, "Encerrar consulta");
  const cEnc = h("button", { class: "ft-btn principal am-enc-todos", type: "button" }, icone("parar"), rotEnc);
  const erroEnc = h("p", { class: "ft-erro am-erro-sala", role: "alert", hidden: true });
  const encerrar = async (b: HTMLButtonElement, rot: HTMLElement | null) => {
    const solta = rot ? ocupar(b, rot, "Encerrando…") : ((b.disabled = true), () => (b.disabled = false));
    erroEnc.hidden = true;
    try {
      await encerrarConsulta(s, ctx);
    } catch {
      erroEnc.textContent = s.erro ?? "Não deu para encerrar. Tente de novo.";
      erroEnc.hidden = false;
      solta();
    }
  };
  cEnc.addEventListener("click", () => void encerrar(cEnc, rotEnc));

  const painel = ctx.celular ? null : montarPainel(s, ctx);
  const barra = h(
    "div",
    { class: "am-barra-sala" },
    selo,
    h("span", { class: "am-barra-nome" }, nomePaciente),
    ctx.celular ? redondo("conversas", "Notas e mensagens", () => abrirPainel(s, ctx)) : "",
    cEnc,
  );
  const palco = h("div", { class: "am-palco-pronto" }, salaPronta);
  const el = h(
    "div",
    { class: ctx.celular ? "am-sala-celular am-sala-pronta-raiz" : "am-sala am-sala-pronta-raiz" },
    barra,
    caiu,
    erroEnc,
    h("div", { class: "am-sala-linha" }, palco, painel ? painel.el : ""),
  );

  const atualizar = () => {
    if (s.etapa === "caiu") {
      limpar(caiu);
      const sair = h("button", { class: "ft-btn principal pequeno", type: "button" }, "Encerrar consulta");
      sair.addEventListener("click", () => void encerrar(sair, null));
      caiu.append(h("span", {}, s.erro ?? "A sala caiu."), sair);
      caiu.hidden = false;
    } else {
      caiu.hidden = true;
    }
    painel?.atualizar();
    preencher(el);
  };
  atualizar();
  const desligar = s.aoMudar(atualizar);
  const relogio = window.setInterval(() => {
    tempo.textContent = formatarTempo(s.segundos);
  }, 500);
  document.title = `Sala: ${primeiroNome(nomePaciente)}, Ambiance`;

  return {
    el,
    desmontar: () => {
      desligar();
      window.clearInterval(relogio);
      painel?.desmontar();
      salaPronta.remove();
    },
  };
}

// ---------- Painel: Notas, Mensagens, Na sala ----------

type Aba = "notas" | "mensagens" | "sala";

function montarPainel(s: Sessao, ctx: Contexto, abaInicial: Aba = "notas"): { el: HTMLElement; atualizar: () => void; desmontar: () => void } {
  const c = ctx.consulta;
  const nome1 = primeiroNome(c.pacienteNome);
  let aba: Aba = abaInicial;
  const botoes = new Map<Aba, HTMLButtonElement>();
  const abas = h("div", { class: "ft-abas", role: "tablist", "aria-label": "Painel da sala" });
  const corpo = h("div", { class: "am-painel-corpo", role: "tabpanel" });
  for (const [id, nome] of [
    ["notas", "Notas"],
    ["mensagens", "Mensagens"],
    ["sala", "Na sala"],
  ] as [Aba, string][]) {
    const b = h("button", { class: "ft-aba", type: "button", role: "tab", id: "am-aba-" + id, "aria-selected": id === aba ? "true" : "false" }, nome);
    b.addEventListener("click", () => {
      aba = id;
      desenhar(true);
    });
    botoes.set(id, b);
    abas.append(b);
  }
  abas.addEventListener("keydown", (e) => {
    const ordem: Aba[] = ["notas", "mensagens", "sala"];
    const i = ordem.indexOf(aba);
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      aba = ordem[(i + (e.key === "ArrowRight" ? 1 : 2)) % 3]!;
      desenhar(true);
      botoes.get(aba)?.focus();
    }
  });

  // Notas: ficam nesta aba do aparelho (sessionStorage) e são apagadas ao encerrar a consulta.
  const notas = h("textarea", { "aria-label": "Notas da consulta", placeholder: "Combinados, orientações, próximos passos.", class: "am-notas" });
  notas.value = lerNotas(c.id);
  notas.addEventListener("input", () => guardarNotas(c.id, notas.value));
  const pNotas = h(
    "div",
    { class: "am-aba-notas" },
    h("div", { class: "ft-caixa am-caixa-linha" }, notas),
    h("span", { class: "ft-legenda" }, "Estas notas ficam guardadas neste aparelho, nesta consulta."),
  );

  // Mensagens: chat da sala.
  const lista = h("div", { class: "am-mensagens", "aria-live": "polite" });
  const msg = h("textarea", { rows: "1", "aria-label": `Mensagem para ${nome1}`, placeholder: `Escreva para ${nome1}` });
  const enviar = h("button", { class: "ft-btn principal ft-enviar", type: "button", "aria-label": "Enviar mensagem" }, icone("enviar"));
  const mandar = async () => {
    const t = msg.value.trim();
    if (!t) return;
    enviar.disabled = true;
    try {
      await s.reuniao.chat.sendTextMessage(t);
      msg.value = "";
    } catch {
      avisar("A mensagem não foi. Tente de novo.", "erro");
    } finally {
      enviar.disabled = false;
    }
  };
  enviar.addEventListener("click", () => void mandar());
  msg.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void mandar();
    }
  });
  const pMsg = h(
    "div",
    { class: "am-aba-msg" },
    lista,
    h("div", { class: "ft-caixa am-caixa-linha" }, msg, h("div", { class: "ft-caixa-linha" }, h("span", { class: "ft-espaco" }), enviar)),
  );
  let qtdMsgs = -1;
  const desenharMsgs = () => {
    const ms = s.reuniao.chat.messages;
    if (ms.length === qtdMsgs) return;
    qtdMsgs = ms.length;
    limpar(lista);
    if (ms.length === 0) {
      lista.append(h("p", { class: "am-apagado" }, `As mensagens que você e ${nome1} mandarem aparecem aqui.`));
      return;
    }
    const meu = s.reuniao.self.userId;
    for (const m of ms) {
      const texto = "message" in m && typeof m.message === "string" ? m.message : "link" in m ? m.link : "";
      if (!texto) continue;
      if (m.userId === meu) lista.append(h("div", { class: "ft-msg usuario am-msg" }, texto));
      else lista.append(h("div", { class: "ft-msg agente am-msg" }, h("small", { class: "am-msg-quem" }, m.displayName), h("p", {}, texto)));
    }
    lista.scrollTop = lista.scrollHeight;
  };

  // Na sala
  const pSala = h("div", { class: "am-aba-sala" });
  const confirmando = new Set<string>();
  const desenharSala = () => {
    limpar(pSala);
    const boaEu = s.conexaoBoa("eu");
    pSala.append(
      h(
        "div",
        { class: "ft-pessoa am-estatico" },
        h("span", { class: "ft-ini p" }, MEDICO.iniciais),
        h("span", { class: "am-item-texto" }, h("b", {}, "Você"), h("small", {}, boaEu === false ? "Conexão fraca" : "Conexão boa")),
      ),
    );
    for (const p of s.pessoas()) {
      const boa = s.conexaoBoa(p.id);
      const sit = [boa === false ? "Conexão fraca" : "Conexão boa", p.audioEnabled ? "" : "microfone desligado"].filter(Boolean).join(", ");
      const silenciar = h("button", { class: "ft-btn contorno pequeno", type: "button", disabled: !p.audioEnabled }, p.audioEnabled ? "Silenciar" : "Silenciado");
      silenciar.addEventListener("click", () => void p.disableAudio().catch(() => avisar("Não deu para silenciar.", "erro")));
      const fixado = p.isPinned;
      const fixar = h("button", { class: "ft-btn contorno pequeno", type: "button", "aria-pressed": fixado ? "true" : "false" }, fixado ? "Soltar da tela" : "Fixar na tela");
      fixar.addEventListener("click", () => void (fixado ? p.unpin() : p.pin()).catch(() => avisar("Não deu para fixar.", "erro")));
      const conf = confirmando.has(p.id);
      const tirar = h("button", { class: "ft-btn discreto pequeno" + (conf ? " am-confirmar" : ""), type: "button" }, conf ? "Confirmar: tirar da sala" : "Tirar da sala");
      tirar.addEventListener("click", () => {
        if (!confirmando.has(p.id)) {
          confirmando.add(p.id);
          desenharSala();
          preencher(pSala);
          window.setTimeout(() => {
            confirmando.delete(p.id);
            desenharSala();
          }, 4000);
          return;
        }
        confirmando.delete(p.id);
        void p.kick().catch(() => avisar("Não deu para tirar da sala.", "erro"));
      });
      pSala.append(
        h(
          "div",
          { class: "ft-pessoa am-estatico" },
          h("span", { class: "ft-ini p" }, iniciaisDe(p.name || "?")),
          h("span", { class: "am-item-texto" }, h("b", {}, p.name || "Participante"), h("small", {}, sit)),
        ),
        h("div", { class: "am-acoes-pessoa" }, silenciar, fixar, tirar),
      );
    }
    for (const p of s.esperando()) {
      const entrar = h("button", { class: "ft-btn principal pequeno", type: "button" }, "Deixar entrar");
      entrar.addEventListener("click", () => void s.deixarEntrar(p.id));
      const recusar = h("button", { class: "ft-btn discreto pequeno", type: "button" }, "Recusar");
      recusar.addEventListener("click", () => void s.recusar(p.id).catch(() => {}));
      pSala.append(
        h(
          "div",
          { class: "ft-pessoa am-estatico" },
          h("span", { class: "ft-ini p" }, iniciaisDe(p.nome)),
          h("span", { class: "am-item-texto" }, h("b", {}, p.nome), h("small", {}, "Na sala de espera")),
        ),
        h("div", { class: "am-acoes-pessoa" }, recusar, entrar),
      );
    }
    if (s.copiaLigada) {
      const copia = h(
        "div",
        { class: `ft-cartao info ft-sinal ${corDaCopia(s.estadoCopia)} am-cartao-copia am-copia-sala` },
        h("span", { class: "ft-fio-lado" }),
        h("b", {}, "Cópia de segurança"),
        h("small", {}, textoCopia(s.estadoCopia)),
      );
      pSala.append(copia);
    }
  };

  const desenhar = (trocouAba = false) => {
    for (const [id, b] of botoes) {
      b.setAttribute("aria-selected", id === aba ? "true" : "false");
      b.tabIndex = id === aba ? 0 : -1;
    }
    corpo.setAttribute("aria-labelledby", "am-aba-" + aba);
    if (trocouAba || !corpo.firstChild) {
      limpar(corpo);
      corpo.append(aba === "notas" ? pNotas : aba === "mensagens" ? pMsg : pSala);
      qtdMsgs = -1;
    }
    if (aba === "mensagens") desenharMsgs();
    if (aba === "sala") desenharSala();
    preencher(corpo);
  };
  desenhar(true);
  return {
    el: h("aside", { class: "am-painel" }, abas, corpo),
    atualizar: () => desenhar(false),
    desmontar: () => {},
  };
}

/** Celular: o painel abre numa folha por cima da sala. */
function abrirPainel(s: Sessao, ctx: Contexto): void {
  const f: Folha = abrirFolha("Na consulta");
  const p = montarPainel(s, ctx);
  f.corpo.append(p.el);
  preencher(f.corpo);
  const desligar = s.aoMudar(p.atualizar);
  f.aoFechar(() => {
    desligar();
    p.desmontar();
  });
}

/** Câmera, microfone, alto-falante e efeitos, durante a sala. */
function abrirConfig(s: Sessao): void {
  const f = abrirFolha("Câmera, microfone e alto-falante");
  const sel = seletores(s);
  const ef = efeitos(s);
  f.corpo.append(sel.el, ef.el);
  preencher(f.corpo);
  const desligar = s.aoMudar(ef.atualizar);
  f.aoFechar(desligar);
}
