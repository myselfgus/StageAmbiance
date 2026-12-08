/**
 * Ferramentas do AmbiAgent (ToolSet do `ai`). Leem, pedem uma ação à tela (pedir_tela) ou liberam e
 * encerram a consulta (liberar_consulta, encerrar_consulta: a mesma ação dos botões, agentes/comandos.ts).
 * Toda saída é curta e sem nomes internos; uma falha vira { erro } em português simples, nunca exceção
 * para o modelo.
 */
import { tool, type ToolSet } from "ai";
import { z } from "zod";
import type { AcaoTela, ConsultaResumo, TipoDocumento } from "../contratos";
import type { Env } from "../env";
import { buscarPacientes, documentos, hoje, preparo, resumoDe } from "../nucleo/consultas";
import { Falha } from "../nucleo/falha";
import { executarComando, type ResultadoComando } from "./comandos";
import { DESCRICOES, type NomeFerramenta } from "../prompts";
import { clientes, doctor, wsm } from "../servicos";
import type { FalaAoVivo } from "./acesso";
import {
  ACOES_MAX,
  CONSULTORIO_PERMITIDAS,
  RECUSA_CONSULTORIO,
  RE_CONSULTA_ID,
  RE_SLUG,
  SAIDA_MAX,
  TIPOS_ACAO,
  argumentosConsultorio,
  cortar,
  enxugar,
  ferramentaConsultorioPermitida,
  formatarFala,
  mesmaAcao,
  resumirResposta,
  validarAcao,
} from "./ambi-logica";

export interface ContextoFerramentas {
  /** Consulta em que o médico está agora (falas ao vivo só desta). */
  consultaAtualId?: string;
  /** Ações pedidas à tela neste turno (pedir_tela empurra aqui). */
  acoes: AcaoTela[];
  /** Falas ao vivo guardadas pelo agente (mais antigas primeiro). */
  falasAoVivo?: (consultaId: string, limite: number) => FalaAoVivo[];
}

type Saida = Record<string, unknown>;

const TIPOS_DOCUMENTO = ["nota", "receita", "exames", "atestado", "encaminhamento", "laudo", "relatorio", "transcricao", "outro"] as const satisfies readonly TipoDocumento[];

const consultaId = z.string().regex(RE_CONSULTA_ID).describe("Id da consulta, como veio em consultas_hoje.");
const pacienteId = z.string().regex(RE_SLUG).describe("Id do paciente, como veio em buscar_paciente ou consulta.");

/** Erros viram texto simples para o modelo; o detalhe vai só para o log (sem dado clínico). */
async function seguro(nome: NomeFerramenta, f: () => Promise<Saida>): Promise<Saida> {
  try {
    return await f();
  } catch (e) {
    if (e instanceof Falha) return { erro: e.message };
    console.error(JSON.stringify({ evento: "ambi_ferramenta_erro", ferramenta: nome, erro: e instanceof Error ? e.message : String(e) }));
    return { erro: "Não consegui ler isso agora. Tente de novo em instantes." };
  }
}

/** Consulta como o modelo a vê: sem link, sem ids de sistema. */
function consultaParaModelo(c: ConsultaResumo): Saida {
  return {
    consultaId: c.id,
    paciente: c.pacienteNome,
    ...(c.slug ? { pacienteId: c.slug } : {}),
    hora: c.hora,
    modalidade: c.modalidade,
    fase: c.fase,
    situacao: c.situacao,
    ...(c.aviso ? { aviso: c.aviso } : {}),
  };
}

/** Resultado de liberar/encerrar como o modelo vê. */
function resultadoParaModelo(r: ResultadoComando): Saida {
  if (!r.ok) return { erro: r.texto };
  return enxugar({ ok: true, feito: r.texto, ...(r.aviso ? { aviso: r.aviso } : {}), ...(r.consulta ? { consulta: consultaParaModelo(r.consulta) } : {}) }) as Saida;
}

/** Pasta do paciente a partir do id do paciente ou da consulta. */
async function pastaDe(env: Env, entrada: { pacienteId?: string; consultaId?: string }): Promise<string | null> {
  if (entrada.pacienteId) return entrada.pacienteId;
  if (entrada.consultaId) return (await resumoDe(env, entrada.consultaId)).slug;
  return null;
}

export function criarFerramentas(env: Env, ctx: ContextoFerramentas): ToolSet {
  const ferramentas: Record<NomeFerramenta, ToolSet[string]> = {
    consultas_hoje: tool({
      description: DESCRICOES.consultas_hoje,
      inputSchema: z.strictObject({}),
      execute: () =>
        seguro("consultas_hoje", async () => {
          const h = await hoje(env);
          return enxugar({ dia: h.dia, consultas: h.consultas.map(consultaParaModelo), ...(h.avisos.length ? { avisos: h.avisos } : {}) }) as Saida;
        }),
    }),

    consulta: tool({
      description: DESCRICOES.consulta,
      inputSchema: z.strictObject({ consultaId }),
      execute: ({ consultaId: id }) =>
        seguro("consulta", async () => {
          const c = await resumoDe(env, id);
          const saida: Saida = consultaParaModelo(c);
          if (c.fase === "preparo" || c.fase === "pronta" || c.fase === "falhou") {
            try {
              const p = await preparo(env, id);
              saida.preparo = { transcricao: p.transcricao, documentos: p.documentos, texto: p.texto, ...(p.aviso ? { aviso: p.aviso } : {}) };
            } catch (e) {
              saida.preparo = { erro: e instanceof Falha ? e.message : "Não consegui ver o andamento agora." };
            }
          }
          return enxugar(saida) as Saida;
        }),
    }),

    documentos: tool({
      description: DESCRICOES.documentos,
      inputSchema: z.strictObject({
        consultaId,
        tipo: z.enum(TIPOS_DOCUMENTO).optional().describe("Só um tipo de documento. Sem tipo, todos."),
      }),
      execute: ({ consultaId: id, tipo }) =>
        seguro("documentos", async () => {
          const d = await documentos(env, id);
          const escolhidos = tipo ? d.documentos.filter((x) => x.tipo === tipo) : d.documentos;
          if (escolhidos.length === 0) {
            return { prontos: d.prontos, documentos: [], aviso: d.prontos ? "Nenhum documento desse tipo nesta consulta." : "Os documentos ainda não estão prontos." };
          }
          // Divide o espaço entre os documentos; cada um tem pelo menos 800 caracteres.
          const porDoc = Math.max(800, Math.floor((SAIDA_MAX - 400) / escolhidos.length));
          return enxugar({
            prontos: d.prontos,
            documentos: escolhidos.map((x) => ({ tipo: x.tipo, titulo: x.titulo, texto: cortar(x.texto, porDoc) })),
          }) as Saida;
        }),
    }),

    buscar_paciente: tool({
      description: DESCRICOES.buscar_paciente,
      inputSchema: z.strictObject({ nome: z.string().trim().min(2).max(120).describe("Nome ou parte do nome do paciente.") }),
      execute: ({ nome }) =>
        seguro("buscar_paciente", async () => {
          const r = await buscarPacientes(env, nome);
          return { pacientes: r.slice(0, 8).map((p) => ({ pacienteId: p.slug, nome: p.nome })), ...(r.length > 8 ? { mais: r.length - 8 } : {}) };
        }),
    }),

    memoria_paciente: tool({
      description: DESCRICOES.memoria_paciente,
      inputSchema: z.strictObject({
        pacienteId: pacienteId.optional(),
        consultaId: consultaId.optional(),
        pergunta: z.string().trim().min(2).max(500).describe("O que procurar na memória do paciente."),
      }),
      execute: (entrada) =>
        seguro("memoria_paciente", async () => {
          const slug = await pastaDe(env, entrada);
          if (!slug) return { erro: "Diga de qual paciente: o nome ou a consulta." };
          const texto = await clientes(env).recall(slug, entrada.pergunta);
          return { memoria: cortar(typeof texto === "string" ? texto.trim() : resumirResposta(texto, SAIDA_MAX), SAIDA_MAX) || "Nada guardado sobre isso." };
        }),
    }),

    falas_ao_vivo: tool({
      description: DESCRICOES.falas_ao_vivo,
      inputSchema: z.strictObject({ limite: z.number().int().min(1).max(60).optional().describe("Quantas falas, das mais recentes. Padrão 30.") }),
      execute: ({ limite }) =>
        seguro("falas_ao_vivo", async () => {
          if (!ctx.consultaAtualId) return { erro: "Nenhuma consulta em andamento agora." };
          const falas = ctx.falasAoVivo?.(ctx.consultaAtualId, limite ?? 30) ?? [];
          if (falas.length === 0) return { falas: [], aviso: "Ainda não há falas desta consulta." };
          return enxugar({ falas: falas.map(formatarFala) }) as Saida;
        }),
    }),

    perguntar_documentacao: tool({
      description: DESCRICOES.perguntar_documentacao,
      inputSchema: z.strictObject({
        consultaId: consultaId.optional(),
        pacienteId: pacienteId.optional(),
        pergunta: z.string().trim().min(2).max(1000),
      }),
      execute: (entrada) =>
        seguro("perguntar_documentacao", async () => {
          const slug = await pastaDe(env, entrada);
          if (!slug) return { erro: "Diga de qual paciente: o nome ou a consulta." };
          const r = await wsm(env).consult({ patientId: slug, message: entrada.pergunta });
          return { resposta: resumirResposta(r) || "A documentação não trouxe resposta." };
        }),
    }),

    pedir_tela: tool({
      description: DESCRICOES.pedir_tela,
      inputSchema: z.strictObject({
        tipo: z.enum(TIPOS_ACAO),
        consultaId: consultaId.optional().describe("Obrigatório, menos em enviar_gravacao e ir_para_consultas."),
      }),
      execute: async (entrada) => {
        const acao = validarAcao(entrada);
        if (!acao) return { erro: "Falta dizer qual consulta." };
        if (ctx.acoes.some((a) => mesmaAcao(a, acao))) return { ok: true, aviso: "Esse pedido já está na tela." };
        if (ctx.acoes.length >= ACOES_MAX) return { erro: "A tela já tem pedidos demais neste turno." };
        ctx.acoes.push(acao);
        return { ok: true, aviso: "A tela mostra o botão; o médico confirma com um toque." };
      },
    }),

    liberar_consulta: tool({
      description: DESCRICOES.liberar_consulta,
      inputSchema: z.strictObject({
        consultaId: consultaId.optional().describe("O horário. Sem ele, use pacienteId."),
        pacienteId: pacienteId.optional().describe("O paciente. Com consultaId, liga o horário sem paciente a ele."),
      }),
      execute: async ({ consultaId: id, pacienteId: slug }) => {
        if (!id && !slug) return { erro: "Diga qual consulta ou qual paciente liberar." };
        return resultadoParaModelo(await executarComando(env, { acao: "liberar", ...(id ? { consultaId: id } : {}), ...(slug ? { pacienteId: slug } : {}) }));
      },
    }),

    encerrar_consulta: tool({
      description: DESCRICOES.encerrar_consulta,
      inputSchema: z.strictObject({ consultaId }),
      execute: async ({ consultaId: id }) => resultadoParaModelo(await executarComando(env, { acao: "encerrar", consultaId: id })),
    }),

    consultorio: tool({
      description: DESCRICOES.consultorio,
      inputSchema: z.strictObject({
        ferramenta: z.enum(CONSULTORIO_PERMITIDAS),
        argumentos: z.looseObject({}).optional().describe("Argumentos da ferramenta do consultório."),
      }),
      execute: ({ ferramenta, argumentos }) =>
        seguro("consultorio", async () => {
          // A lista é fechada também aqui, não só no esquema; e só ações de leitura passam.
          if (!ferramentaConsultorioPermitida(ferramenta)) return { erro: RECUSA_CONSULTORIO };
          const args = argumentosConsultorio(ferramenta, argumentos);
          if (!args) return { erro: RECUSA_CONSULTORIO };
          const r = await doctor(env).ferramenta(ferramenta, args);
          return enxugar(r) as Saida;
        }),
    }),
  };
  return ferramentas;
}
