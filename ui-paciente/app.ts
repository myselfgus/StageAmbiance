// Tela do paciente (aba "Consulta" do dr-clientes, desenho docs/canvas/Clientes.dc.html):
// antes de entrar → sala de espera → sala → saiu; e pagamento, sala fechada, sem consulta, conferindo.
// Sem legendas e sem transcrição. Endereços relativos à <base>.
import type { RespostaEntrar, RespostaSala } from "../src/paciente/tipos";
import { avisar, h, icone, limpar, movimentoReduzido, preencher } from "../ui/dom";
import { buscarSala, ErroPaciente, pedirEntrada } from "./api";
import {
  anuncioDa,
  etapaDaSala,
  frasesDeSaida,
  intervaloDaConferencia,
  lerMedico,
  passoDaEspera,
  oMedico,
  quando,
  textosDa,
  type Etapa,
} from "./estado";
import { Previa } from "./previa";
import { desfoqueSuportado, SalaPaciente } from "./sala";
import { montarSalaPronta } from "../ui/sala-pronta";

const medico = lerMedico(document.querySelector('meta[name="ambiance-profissional"]')?.getAttribute("content"));

// ---------- Estado da tela ----------

let etapa: Etapa = "carregando";
let sala: RespostaSala | null = null;
/** O paciente já tocou em "Entrar na sala" (a espera entra sozinha quando o médico liberar). */
let pediuEntrada = false;
let previa: Previa | null = null;
let rtk: SalaPaciente | null = null;
let desfocar = false;
let desfoqueOk: boolean | null = null;
let saidaTexto: string | null = null;
let falhasSeguidas = 0;
let tempoConferencia = 0;
let conferindo = false;
let interagiu = false;
/** Solta o ouvinte da sala (sair da espera não deve passar pela tela "Você saiu da sala"). */
let soltarOuvinte: (() => void) | null = null;

interface Parte {
  el: HTMLElement;
  atualizar: () => void;
  desmontar: () => void;
}
let parte: Parte | null = null;

// ---------- Esqueleto fixo ----------

const titulo = h("h1", { class: "pc-titulo", id: "pc-titulo", tabindex: "-1" });
const subtitulo = h("p", { class: "pc-sub" });
const corpo = h("div", { class: "pc-corpo" });
const erroEl = h("p", { class: "ft-erro pc-erro", role: "alert" });
const legenda = h(
  "p",
  { class: "ft-legenda pc-legenda" },
  `A consulta é gravada para ${oMedico(medico)} registrar o atendimento. Os documentos que ele liberar aparecem em Documentos e Receitas.`,
);
const anuncio = h("div", { class: "pc-so-leitor", "aria-live": "polite", "aria-atomic": "true" });
const raiz = h(
  "main",
  { class: "pc", "aria-labelledby": "pc-titulo" },
  h("header", { class: "pc-cab" }, titulo, subtitulo),
  corpo,
  erroEl,
  legenda,
);

function mostrarErro(t: string | null): void {
  erroEl.textContent = t ?? "";
}

// ---------- Peças ----------

type Rotulado = { b: HTMLButtonElement; r: HTMLSpanElement };

function alternador(ic: string, aoClicar: () => Promise<void> | void, classe = "ft-btn contorno pc-cheio"): Rotulado {
  const r = h("span", {});
  const b = h("button", { class: classe, type: "button", "aria-pressed": "false" }, icone(ic), r);
  b.addEventListener("click", () => {
    void Promise.resolve(aoClicar()).catch(() => avisar("Não deu para trocar agora. Tente de novo.", "erro"));
  });
  return { b, r };
}

function marcar(t: Rotulado, ligado: boolean, ligadoTxt: string, desligadoTxt: string): void {
  t.b.setAttribute("aria-pressed", ligado ? "true" : "false");
  t.r.textContent = ligado ? ligadoTxt : desligadoTxt;
}

function botao(texto: string, classe: string, ic: string | null, aoClicar: (b: HTMLButtonElement, r: HTMLSpanElement) => void): Rotulado {
  const r = h("span", {}, texto);
  const b = h("button", { class: classe, type: "button" }, ic ? icone(ic) : null, r);
  b.addEventListener("click", () => aoClicar(b, r));
  return { b, r };
}

function ocupar(t: Rotulado, texto: string): () => void {
  const antes = t.r.textContent ?? "";
  t.b.disabled = true;
  t.b.setAttribute("aria-busy", "true");
  t.r.textContent = texto;
  return () => {
    t.b.disabled = false;
    t.b.removeAttribute("aria-busy");
    t.r.textContent = antes;
  };
}

/** Quadro escuro de vídeo (4:3), com rótulo embaixo à esquerda. */
function quadro(...filhos: (Node | null | false)[]): HTMLDivElement {
  return h("div", { class: "pc-quadro" }, ...filhos);
}

function iniciais(texto: string, extra = ""): HTMLSpanElement {
  return h("span", { class: "ft-ini g pc-ini " + extra, "aria-hidden": "true" }, texto);
}

/** Quatro barras do nível do microfone (como no desenho). */
function barras(): { el: HTMLDivElement; pintar: (nivel: number, ligado: boolean) => void } {
  const bs = [6, 10, 14, 18].map((a) => h("span", { style: `height:${a}px` }));
  const el = h("div", { class: "pc-nivel", "aria-hidden": "true" }, ...bs);
  return {
    el,
    pintar: (nivel, ligado) => {
      const acesas = ligado ? Math.max(1, Math.round(nivel * 4)) : 0;
      bs.forEach((b, i) => b.classList.toggle("aceso", i < acesas));
    },
  };
}

// ---------- Antes de entrar e sala de espera (prévia deste aparelho) ----------

function garantirPrevia(): Previa {
  if (!previa) {
    previa = new Previa();
    void previa.iniciar().then(() => parte?.atualizar());
  }
  return previa;
}

function soltarPrevia(): void {
  previa?.parar();
  previa = null;
}

function seletor(rotulo: string, aoTrocar: (id: string) => Promise<void>): { el: HTMLLabelElement; sel: HTMLSelectElement } {
  const sel = h("select", { class: "ft-campo pc-sel" });
  sel.addEventListener("change", () => {
    sel.disabled = true;
    void aoTrocar(sel.value)
      .catch(() => avisar("Não deu para trocar o aparelho. Escolha outro.", "erro"))
      .finally(() => {
        sel.disabled = false;
        parte?.atualizar();
      });
  });
  return { el: h("label", { class: "ft-rotulo pc-rotulo" }, rotulo, sel), sel };
}

function encherSeletor(sel: HTMLSelectElement, itens: { id: string; nome: string }[], atual: string | null): void {
  const chave = itens.map((i) => i.id + i.nome).join("|") + "#" + atual;
  if (sel.dataset.chave === chave) return;
  sel.dataset.chave = chave;
  limpar(sel);
  for (const i of itens) {
    const o = h("option", { value: i.id }, i.nome);
    if (i.id === atual) o.selected = true;
    sel.append(o);
  }
}

function montarPrevia(modo: "antes" | "entrando" | "espera"): Parte {
  const p = garantirPrevia();
  const video = h("video", { class: "pc-video pc-espelho", autoplay: true, playsinline: true, muted: true });
  video.muted = true;
  const semCamera = h("span", { class: "pc-sem-camera" }, "Câmera desligada");
  const nivel = barras();
  const tentar = botao("Tentar de novo", "ft-btn contorno pequeno pc-tentar", "refazer", () => {
    void p.iniciar().then(atualizar);
  });
  const caixaErro = h("div", { class: "pc-previa-erro" }, h("span", { class: "pc-previa-erro-txt" }), tentar.b);
  const q = quadro(video, semCamera, h("span", { class: "pc-rotulo-video" }, "Você"), nivel.el, caixaErro);

  const cam = seletor("Câmera", (id) => p.trocarCamera(id));
  const mic = seletor("Microfone", (id) => p.trocarMicrofone(id));
  const desf = alternador("imagem", async () => {
    if (desfoqueOk === null) {
      desf.b.disabled = true;
      desfoqueOk = await desfoqueSuportado();
      desf.b.disabled = false;
    }
    if (!desfoqueOk) {
      desfocar = false;
      avisar("Este navegador não desfoca o fundo. A consulta segue sem o desfoque.", "erro");
    } else {
      desfocar = !desfocar;
    }
    atualizar();
  });
  desf.r.textContent = "Desfocar o fundo";
  const notaDesf = h("span", { class: "ft-legenda pc-nota", id: "pc-nota-desfoque" }, "O fundo fica desfocado quando você entrar na sala.");
  desf.b.setAttribute("aria-describedby", "pc-nota-desfoque");

  const bMic = alternador("mic", () => {
    p.ligarMicrofone(!p.audio);
    p.retomar();
    atualizar();
  });
  const bCam = alternador("tele", async () => {
    await p.ligarCamera(!p.video);
    atualizar();
  });

  const entrar = botao("Entrar na sala", "ft-btn principal pc-grande", "tele", () => {
    p.retomar();
    void fazerEntrada();
  });
  if (modo === "entrando") ocupar(entrar, "Entrando…");
  const sairEspera = botao("Sair da sala de espera", "ft-btn discreto pc-grande", null, () => {
    pediuEntrada = false;
    pararConferencia();
    mostrar("antes");
  });

  const antes = modo !== "espera";
  const el = h(
    "div",
    { class: "pc-pilha" },
    q,
    antes ? cam.el : null,
    antes ? mic.el : null,
    antes ? h("div", { class: "pc-desfoque" }, desf.b, notaDesf) : null,
    h("div", { class: "pc-par" }, bMic.b, bCam.b),
    antes ? entrar.b : sairEspera.b,
  );

  function atualizar(): void {
    const comVideo = !!p.fluxo && p.video && p.fluxo.getVideoTracks().length > 0;
    if (video.srcObject !== p.fluxo) {
      video.srcObject = p.fluxo;
      if (p.fluxo) void video.play().catch(() => {});
    }
    video.hidden = !comVideo;
    // "Câmera desligada" só quando o paciente desligou (não enquanto a câmera liga).
    semCamera.hidden = comVideo || !!p.erro || p.video;
    caixaErro.hidden = !p.erro;
    (caixaErro.firstChild as HTMLElement).textContent = p.erro ?? "";
    nivel.el.hidden = !p.fluxo;
    encherSeletor(cam.sel, p.cameras, p.camId);
    encherSeletor(mic.sel, p.mics, p.micId);
    cam.el.hidden = p.cameras.length === 0;
    mic.el.hidden = p.mics.length === 0;
    marcar(bMic, p.audio, "Microfone", "Microfone desligado");
    marcar(bCam, p.video, "Câmera", "Câmera desligada");
    bCam.b.disabled = p.cameras.length === 0 && !p.video;
    desf.b.hidden = desfoqueOk === false;
    desf.b.setAttribute("aria-pressed", desfocar ? "true" : "false");
    notaDesf.hidden = !desfocar || desfoqueOk === false;
    preencher(el);
  }

  const relogio = window.setInterval(() => nivel.pintar(p.nivel(), p.audio && !!p.fluxo), 120);
  atualizar();
  return {
    el,
    atualizar,
    desmontar: () => {
      window.clearInterval(relogio);
      video.srcObject = null;
    },
  };
}

// ---------- Sala de espera da própria sala (já com a sala aberta) ----------

function montarEsperaNaSala(s: SalaPaciente): Parte {
  const self = s.reuniao.self;
  const video = h("video", { class: "pc-video pc-espelho", autoplay: true, playsinline: true, muted: true });
  video.muted = true;
  const semCamera = h("span", { class: "pc-sem-camera" }, "Câmera desligada");
  const q = quadro(video, semCamera, h("span", { class: "pc-rotulo-video" }, "Você"));
  try {
    self.registerVideoElement(video, true);
  } catch {
    /* sem vídeo */
  }
  const bMic = alternador("mic", () => s.alternarMic());
  const bCam = alternador("tele", () => s.alternarCamera());
  const sairEspera = botao("Sair da sala de espera", "ft-btn discreto pc-grande", null, () => {
    pediuEntrada = false;
    soltarOuvinte?.();
    soltarOuvinte = null;
    void s.sair().finally(() => {
      rtk = null;
      mostrar("antes");
    });
  });
  const el = h("div", { class: "pc-pilha" }, q, h("div", { class: "pc-par" }, bMic.b, bCam.b), sairEspera.b);
  const atualizar = () => {
    video.hidden = !self.videoEnabled;
    semCamera.hidden = self.videoEnabled;
    marcar(bMic, self.audioEnabled, "Microfone", "Microfone desligado");
    marcar(bCam, self.videoEnabled, "Câmera", "Câmera desligada");
    preencher(el);
  };
  atualizar();
  return {
    el,
    atualizar,
    desmontar: () => {
      try {
        self.deregisterVideoElement(video, true);
      } catch {
        /* já solto */
      }
    },
  };
}

// ---------- Na sala ----------

function montarSala(s: SalaPaciente): Parte {
  // A sala é a sala pronta da Cloudflare, a mesma do dr-teleconsulta: vídeo, som do médico,
  // microfone, câmera e conversa ficam com ela. Aqui fica só o "Sair da sala".
  const salaPronta = montarSalaPronta(s.reuniao);
  const palco = h("div", { class: "pc-palco-pronto" }, salaPronta);
  const sair = botao("Sair da sala", "ft-btn principal pc-grande", "parar", () => {
    const solta = ocupar(sair, "Saindo…");
    void s.sair().finally(solta);
  });
  const el = h("div", { class: "pc-pilha" }, palco, sair.b);
  const atualizar = () => {
    mostrarErro(s.erro);
    preencher(el);
  };
  atualizar();
  return {
    el,
    atualizar,
    desmontar: () => {
      salaPronta.remove();
    },
  };
}

// ---------- Avisos: pagamento, fechada, sem consulta, conferindo, saiu ----------

const ROTULO_DO_QUADRO: Partial<Record<Etapa, [string, string]>> = {
  carregando: ["Conferindo", ""],
  pagamento: ["Falta o pagamento", "ambar"],
  fechada: ["Sala fechada", ""],
  verificando: ["Conferindo", ""],
  sem_consulta: ["Sem consulta por vídeo", ""],
  saiu: ["Fora da sala", ""],
};

function montarAviso(e: Etapa): Parte {
  const [rotulo, sinal] = ROTULO_DO_QUADRO[e] ?? ["", ""];
  const q = quadro(
    iniciais(medico.iniciais),
    h("span", { class: "pc-rotulo-video" }, h("span", { class: `ft-ponto pc-ponto-quadro ${sinal}` }), rotulo),
  );
  q.classList.add("pc-quadro-quieto");
  const el = h("div", { class: "pc-pilha" }, q);
  const conferir = botao("Conferir de novo", "ft-btn contorno pc-grande", "refazer", (b, r) => {
    const solta = ocupar({ b, r }, "Conferindo…");
    void conferirAgora().finally(solta);
  });

  if (e === "pagamento") {
    const pg = sala?.pagamento;
    const q2 = quando(sala);
    el.append(
      h(
        "div",
        { class: "ft-cartao info ft-sinal ambar pc-cartao" },
        h("span", { class: "ft-fio-lado" }),
        h("b", {}, pg?.valor ?? "Pagamento da consulta"),
        h("small", {}, q2 ? `Consulta ${sala?.hoje === false ? "de" : "de hoje,"} ${q2}, com ${oMedico(medico)}` : `Consulta com ${oMedico(medico)}`),
      ),
    );
    if (pg?.link) {
      el.append(
        h(
          "a",
          { class: "ft-btn principal pc-grande", href: pg.link, target: "_blank", rel: "noopener noreferrer" },
          icone("pagamentos"),
          "Pagar a consulta",
          h("span", { class: "pc-so-leitor" }, " (abre em outra aba)"),
        ),
      );
    } else {
      el.append(h("p", { class: "pc-apagado" }, "Para pagar, fale com o consultório."));
    }
    const paguei = botao("Já paguei", "ft-btn contorno pc-grande", "refazer", (b, r) => {
      const solta = ocupar({ b, r }, "Conferindo o pagamento…");
      void conferirAgora().then(() => {
        solta();
        if (etapa === "pagamento") avisar("O pagamento ainda não apareceu. Se você acabou de pagar, espere um minuto e toque em Já paguei de novo.");
      });
    });
    el.append(paguei.b);
  } else if (e === "saiu") {
    el.append(
      botao("Entrar de novo", "ft-btn principal pc-grande", "tele", (b, r) => {
        const solta = ocupar({ b, r }, "Conferindo…");
        saidaTexto = null;
        void conferirAgora().finally(solta);
      }).b,
    );
  } else if (e === "fechada" || e === "sem_consulta" || e === "verificando") {
    el.append(conferir.b);
  }
  preencher(el);
  return { el, atualizar: () => preencher(el), desmontar: () => {} };
}

// ---------- Troca de etapa ----------

function mostrar(nova: Etapa): void {
  const mudou = nova !== etapa || !parte;
  const foco = document.activeElement;
  const focoPerdido = !foco || foco === document.body || corpo.contains(foco);
  etapa = nova;
  raiz.dataset.etapa = nova;
  document.body.dataset.etapa = nova;
  const t = textosDa(nova, sala, medico, saidaTexto);
  titulo.textContent = t.titulo;
  subtitulo.textContent = t.subtitulo;
  if (!mudou) {
    parte?.atualizar();
    return;
  }
  if (nova !== "sala") mostrarErro(null);
  parte?.desmontar();
  limpar(corpo);
  // A câmera só fica ligada onde a prévia aparece.
  const comPrevia = nova === "antes" || nova === "entrando" || (nova === "espera" && !rtk);
  if (!comPrevia) soltarPrevia();
  parte =
    nova === "sala" && rtk
      ? montarSala(rtk)
      : nova === "espera" && rtk
        ? montarEsperaNaSala(rtk)
        : comPrevia
          ? montarPrevia(nova === "espera" ? "espera" : nova === "entrando" ? "entrando" : "antes")
          : montarAviso(nova);
  corpo.append(parte.el);
  preencher(corpo);
  anuncio.textContent = anuncioDa(nova, medico);
  // Leva o foco ao título só depois de o paciente agir (o botão que ele tocou sumiu com a troca).
  if (interagiu && focoPerdido && nova !== "carregando") titulo.focus({ preventScroll: true });
}

// ---------- Conferência da sala ----------

function pararConferencia(): void {
  window.clearTimeout(tempoConferencia);
  tempoConferencia = 0;
}

function agendarConferencia(ms: number): void {
  pararConferencia();
  tempoConferencia = window.setTimeout(() => void conferir(), ms);
}

/** Conferência pedida por um botão: na hora. */
async function conferirAgora(): Promise<void> {
  pararConferencia();
  await conferir();
}

async function conferir(): Promise<void> {
  if (conferindo || rtk) return;
  conferindo = true;
  try {
    const s = await buscarSala();
    falhasSeguidas = s.estado === "verificando" ? falhasSeguidas + 1 : 0;
    aplicarSala(s);
  } catch (e) {
    falhasSeguidas++;
    if (etapa === "carregando") {
      sala = null;
      mostrar("verificando");
    }
    if (e instanceof ErroPaciente && (etapa === "antes" || etapa === "pagamento" || etapa === "fechada" || etapa === "sem_consulta")) mostrarErro(e.message);
    agendarConferencia(intervaloDaConferencia(falhasSeguidas));
  } finally {
    conferindo = false;
  }
}

function aplicarSala(s: RespostaSala): void {
  sala = s;
  if (pediuEntrada && etapa === "espera") {
    const passo = passoDaEspera(s.estado);
    if (passo === "entrar") {
      void fazerEntrada();
      return;
    }
    if (passo === "esperar") {
      mostrar("espera");
      agendarConferencia(s.estado === "verificando" ? intervaloDaConferencia(falhasSeguidas) : 5000);
      return;
    }
    pediuEntrada = false;
  }
  mostrarErro(null);
  mostrar(etapaDaSala(s.estado, false));
  if (s.estado === "verificando") agendarConferencia(intervaloDaConferencia(falhasSeguidas));
  else if (s.estado === "fechada" || s.estado === "pagamento") agendarConferencia(15000);
  else pararConferencia();
}

// ---------- Entrar ----------

async function fazerEntrada(): Promise<void> {
  if (rtk || etapa === "sala") return;
  pararConferencia();
  pediuEntrada = true;
  mostrarErro(null);
  mostrar("entrando");
  let entrada: RespostaEntrar;
  try {
    entrada = await pedirEntrada();
  } catch (e) {
    if (e instanceof ErroPaciente && e.sala) {
      sala = e.sala;
      if (e.sala.estado === "espera") {
        mostrar("espera");
        agendarConferencia(5000);
        return;
      }
      pediuEntrada = false;
      if (e.sala.estado === "verificando") {
        mostrar("antes");
        mostrarErro("Não deu para conferir a sua consulta agora. Tente de novo.");
        return;
      }
      aplicarSala(e.sala);
      return;
    }
    pediuEntrada = false;
    mostrar("antes");
    mostrarErro(e instanceof Error ? e.message : "Não deu para abrir a sua entrada. Tente de novo.");
    return;
  }

  // Solta a câmera da prévia antes de a sala pegar os aparelhos.
  const p = previa;
  const escolhas = {
    audio: p ? p.audio : true,
    video: p ? p.video : true,
    micId: p?.micId ?? null,
    camId: p?.camId ?? null,
    desfocar: desfocar && desfoqueOk !== false,
  };
  soltarPrevia();
  try {
    const { sala: s, aviso } = await SalaPaciente.abrir(entrada, escolhas);
    rtk = s;
    if (aviso) avisar(aviso, "erro");
    soltarOuvinte = s.aoMudar(aoMudarSala);
    const onde = await s.entrar();
    mostrar(onde === "espera" ? "espera" : "sala");
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Não deu para entrar na sala. Tente de novo.";
    rtk?.soltar();
    rtk = null;
    pediuEntrada = false;
    mostrar("antes");
    mostrarErro(msg);
  }
}

function aoMudarSala(): void {
  const s = rtk;
  if (!s) return;
  if (s.etapa === "saiu") {
    s.soltar();
    rtk = null;
    pediuEntrada = false;
    saidaTexto = frasesDeSaida(s.saida ?? "left", medico);
    mostrar("saiu");
    return;
  }
  if (s.etapa === "na_sala" && etapa !== "sala") return mostrar("sala");
  if (s.etapa === "espera" && etapa !== "espera") return mostrar("espera");
  parte?.atualizar();
}

// ---------- Início ----------

for (const ev of ["pointerdown", "keydown"]) document.addEventListener(ev, () => (interagiu = true), { capture: true, once: true });
document.addEventListener("visibilitychange", () => rtk?.aoTrocarAba(document.visibilityState === "hidden"));
window.addEventListener("pagehide", () => {
  if (rtk) void rtk.reuniao.leave().catch(() => {});
  previa?.parar();
});
if (movimentoReduzido()) document.documentElement.classList.add("pc-sem-movimento");

const app = document.getElementById("app") ?? document.body;
app.append(raiz, anuncio);
mostrar("carregando");
void conferir();
