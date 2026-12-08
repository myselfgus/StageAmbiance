/**
 * Servidor MCP do Ambiance: um McpServer novo por pedido (o SDK proíbe reaproveitar a instância entre
 * pedidos). Só lê e aponta para o Ambiance: gravar, entrar na sala e encerrar acontecem no navegador,
 * com o médico vendo. Os textos aqui vão para o Claude e para o médico: nada de nome interno (regra 1).
 *
 * SDK v2 (@modelcontextprotocol/server): é o McpServer que o ext-apps 2.x aceita em registerAppTool e
 * o que o createMcpHandler de agents/mcp/server serve sem estado.
 */
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer, type CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import { ambi } from "../agentes/acesso";
import type { AcaoTela, ConsultaResumo, TipoDocumento } from "../contratos";
import type { Env } from "../env";
import * as nucleo from "../nucleo/consultas";
import { Falha } from "../nucleo/falha";
import { APP_HTML } from "./app.gerado";
import {
  type CartaoConsulta,
  type ConsultaMcp,
  type DocumentoMcp,
  type EstadoCartao,
  FERRAMENTA_CONSULTA,
  type HojeMcp,
  linkDaConsulta,
  RECURSO_APP,
  URL_AMBIANCE,
} from "./cartao";

const ID_CONSULTA = z
  .string()
  .regex(/^[A-Za-z0-9_-]{6,80}$/, "Id de consulta inválido.")
  .describe("Id da consulta, como vem em ambiance_hoje.");

const TIPOS: readonly [TipoDocumento, ...TipoDocumento[]] = [
  "nota",
  "receita",
  "exames",
  "atestado",
  "encaminhamento",
  "laudo",
  "relatorio",
  "transcricao",
  "outro",
];

const NOME_TIPO: Record<TipoDocumento, string> = {
  nota: "nota SOAP",
  receita: "receita",
  exames: "pedido de exames",
  atestado: "atestado",
  encaminhamento: "encaminhamento",
  laudo: "laudo",
  relatorio: "relatório",
  transcricao: "transcrição",
  outro: "outro documento",
};

const SO_LEITURA = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
/**
 * Lê, mas o andamento pode pedir a escrita dos documentos (o preparo chama a documentação quando a
 * transcrição ficou pronta e nada começou). Repetir não cria outro pedido.
 */
const PODE_PEDIR_DOCUMENTOS = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

const INSTRUCOES =
  "Ambiance do Dr. Gustavo: consultas de hoje, andamento depois de encerrar e documentos prontos " +
  "(nota SOAP, receita, pedido de exames, transcrição e outros). Comece por ambiance_hoje para achar o id " +
  "da consulta. Liberar a consulta (o paciente entra e a gravação começa sozinha) e encerrar (a gravação vai para a " +
  "transcrição) são pedidos ao agente do Ambiance: ambiance_liberar e ambiance_encerrar; encerrar só depois do sim do " +
  "médico. Gravar o ambiente e entrar na sala de vídeo acontecem no Ambiance, no navegador: use ambiance_abrir e mostre o link.";

// ---------- saídas ----------

function texto(t: string): CallToolResult["content"] {
  return [{ type: "text", text: t }];
}

/** Erro para o médico: a mensagem do núcleo (já em português simples) ou uma genérica. */
function erro(e: unknown, evento: string): CallToolResult {
  let msg = "Algo não funcionou. Tente de novo em instantes.";
  if (e instanceof Falha) msg = e.message;
  else console.error(JSON.stringify({ evento, erro: e instanceof Error ? `${e.name}: ${e.message}` : String(e) }));
  return { content: texto(msg), isError: true };
}

function consultaMcp(c: ConsultaResumo): ConsultaMcp {
  return {
    id: c.id,
    pacienteNome: c.pacienteNome,
    iniciais: c.iniciais,
    hora: c.hora,
    inicio: c.inicio,
    modalidade: c.modalidade,
    fase: c.fase,
    situacao: c.situacao,
    linkPaciente: c.linkPaciente,
    aviso: c.aviso ?? null,
    link: linkDaConsulta(c.id),
  };
}

function linhaDe(c: ConsultaMcp): string {
  const nome = c.pacienteNome || "Sem nome";
  return `${c.hora} · ${nome} · ${c.modalidade} · ${c.situacao} [id: ${c.id}]`;
}

function dataCurta(dia: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dia);
  return m ? `${m[3]}/${m[2]}` : dia;
}

function estadoDaFase(c: ConsultaResumo): EstadoCartao {
  switch (c.fase) {
    case "agendada":
      return "agendada";
    case "aberta":
      return "aberta";
    case "gravando":
    case "sala":
      return "gravando";
    case "preparo":
      return "preparando";
    case "pronta":
      return "documentos";
    case "falhou":
      return "falhou";
  }
}

/** Resumo + andamento + documentos (se prontos). Partes que falham viram aviso, sem perder o resto. */
export async function montarCartao(env: Env, consultaId: string): Promise<CartaoConsulta> {
  const resumo = await nucleo.resumoDe(env, consultaId);
  const cartao: CartaoConsulta = {
    ...consultaMcp(resumo),
    estado: estadoDaFase(resumo),
    gravandoDesde: null,
    transcricao: null,
    documentosEtapa: null,
    textoPreparo: null,
    documentos: [],
  };
  if (cartao.estado !== "preparando" && cartao.estado !== "documentos" && cartao.estado !== "falhou") return cartao;

  let prontos = cartao.estado === "documentos";
  if (cartao.estado !== "documentos") {
    try {
      const p = await nucleo.preparo(env, consultaId);
      cartao.transcricao = p.transcricao;
      cartao.documentosEtapa = p.documentos;
      cartao.textoPreparo = p.texto;
      if (p.aviso) cartao.aviso = p.aviso;
      if (p.transcricao === "falhou" || p.documentos === "falhou") {
        cartao.estado = "falhou";
        cartao.aviso = cartao.aviso ?? p.texto;
      } else if (p.documentos === "prontos") {
        prontos = true;
      } else if (cartao.estado === "falhou") {
        // A agenda marcou falha, mas o andamento segue: mostra o andamento.
        cartao.estado = "preparando";
      }
    } catch (e) {
      if (!(e instanceof Falha)) console.error(JSON.stringify({ evento: "mcp_preparo_falhou", consultaId, erro: e instanceof Error ? e.message : String(e) }));
      cartao.aviso = e instanceof Falha ? e.message : "Não deu para ver o andamento agora.";
    }
  }
  if (!prontos) return cartao;

  try {
    const d = await nucleo.documentos(env, consultaId);
    if (d.prontos) {
      cartao.estado = "documentos";
      cartao.documentosEtapa = "prontos";
      cartao.documentos = d.documentos;
    } else if (cartao.estado === "documentos") {
      cartao.estado = "preparando";
    }
  } catch (e) {
    if (!(e instanceof Falha)) console.error(JSON.stringify({ evento: "mcp_documentos_falhou", consultaId, erro: e instanceof Error ? e.message : String(e) }));
    cartao.aviso = e instanceof Falha ? e.message : "Os documentos não abriram agora. Tente de novo em instantes.";
    if (cartao.estado === "documentos") cartao.estado = "preparando";
  }
  return cartao;
}

function resumoDoCartao(c: CartaoConsulta): string {
  const cabeca = `${c.pacienteNome || "Consulta"}, hoje às ${c.hora} (${c.modalidade}).`;
  switch (c.estado) {
    case "agendada":
      return `${cabeca} Ainda não começou. Para gravar ou abrir a sala: ${c.link}`;
    case "aberta":
      return `${cabeca} Aberta, sem gravar. Para gravar ou abrir a sala: ${c.link}`;
    case "gravando":
      return `${cabeca} Gravando agora. Para encerrar: ${c.link}`;
    case "preparando":
      return `${cabeca} ${c.textoPreparo ?? "Preparando os documentos."}${c.aviso ? ` ${c.aviso}` : ""}`;
    case "documentos":
      return `${cabeca} Documentos prontos: ${c.documentos.map((d) => d.titulo).join(", ")}. Para ler um deles, use ambiance_documento.`;
    case "falhou":
      return `${cabeca} ${c.aviso ?? "Algo parou no caminho."} Veja no Ambiance: ${c.link}`;
  }
}

const ROTULO_ACAO: Record<AcaoTela["tipo"], string> = {
  abrir_consulta: "Abrir a consulta",
  gravar_ambiente: "Gravar o ambiente",
  abrir_sala: "Abrir a sala de vídeo",
  mostrar_documentos: "Ver os documentos",
  copiar_link: "Copiar o link do paciente",
  enviar_gravacao: "Enviar uma gravação",
  ir_para_consultas: "Ver as consultas",
};

/** Ações que o assistente pede à tela viram links: quem faz é o médico, no Ambiance. */
function linkDaAcao(a: AcaoTela): { rotulo: string; link: string } {
  const rotulo = ROTULO_ACAO[a.tipo];
  if ("consultaId" in a) return { rotulo, link: linkDaConsulta(a.consultaId) };
  if (a.tipo === "ir_para_consultas") return { rotulo, link: `${URL_AMBIANCE}/consultas` };
  return { rotulo, link: `${URL_AMBIANCE}/` };
}

// ---------- servidor ----------

export function criarServidorMcp(env: Env, email: string): McpServer {
  // Um profissional por worker: o e-mail (do login) só identifica quem autorizou o Claude.
  void email;
  const server = new McpServer({ name: "ambiance", title: "Ambiance", version: "0.1.0" }, { instructions: INSTRUCOES });

  server.registerTool(
    "ambiance_hoje",
    {
      title: "Consultas de hoje",
      description:
        "Lista as consultas de hoje no Ambiance: horário, paciente, presencial ou online, e em que pé está cada uma " +
        "(agendada, gravando, preparando os documentos, documentos prontos). Traz o id de cada consulta, usado nas outras ferramentas.",
      annotations: SO_LEITURA,
    },
    async (): Promise<CallToolResult> => {
      try {
        const h = await nucleo.hoje(env);
        const dados: HojeMcp = { dia: h.dia, consultas: h.consultas.map(consultaMcp), avisos: h.avisos };
        const linhas = dados.consultas.map(linhaDe);
        const cabeca =
          dados.consultas.length === 0
            ? `Hoje, ${dataCurta(dados.dia)}: nenhuma consulta.`
            : `Hoje, ${dataCurta(dados.dia)}: ${dados.consultas.length} ${dados.consultas.length === 1 ? "consulta" : "consultas"}.`;
        const t = [cabeca, ...linhas, ...dados.avisos].join("\n");
        return { content: texto(t), structuredContent: { ...dados } };
      } catch (e) {
        return erro(e, "mcp_hoje_falhou");
      }
    },
  );

  registerAppTool(
    server,
    FERRAMENTA_CONSULTA,
    {
      title: "Consulta no Ambiance",
      description:
        "Mostra uma consulta num cartão do Ambiance: paciente e horário, se está gravando, o andamento da transcrição e " +
        "dos documentos depois de encerrar, e os documentos prontos (nota SOAP, receita, pedido de exames, transcrição...). " +
        "O cartão se atualiza sozinho até os documentos ficarem prontos.",
      inputSchema: z.object({ consultaId: ID_CONSULTA }),
      annotations: PODE_PEDIR_DOCUMENTOS,
      _meta: { ui: { resourceUri: RECURSO_APP } },
    },
    async ({ consultaId }): Promise<CallToolResult> => {
      try {
        const c = await montarCartao(env, consultaId);
        return { content: texto(resumoDoCartao(c)), structuredContent: { ...c } };
      } catch (e) {
        return erro(e, "mcp_consulta_falhou");
      }
    },
  );

  server.registerTool(
    "ambiance_documento",
    {
      title: "Documento da consulta",
      description:
        "Devolve o texto inteiro de um documento pronto da consulta: nota (nota SOAP), receita, exames (pedido de exames), " +
        "atestado, encaminhamento, laudo, relatorio, transcricao ou outro.",
      inputSchema: z.object({
        consultaId: ID_CONSULTA,
        tipo: z.enum(TIPOS).describe("Qual documento: nota, receita, exames, atestado, encaminhamento, laudo, relatorio, transcricao ou outro."),
      }),
      annotations: SO_LEITURA,
    },
    async ({ consultaId, tipo }): Promise<CallToolResult> => {
      try {
        const d = await nucleo.documentos(env, consultaId);
        if (!d.prontos) return { content: texto("Os documentos desta consulta ainda não ficaram prontos.") };
        const doc = d.documentos.find((x) => x.tipo === tipo);
        if (!doc) {
          const tem = d.documentos.map((x) => x.titulo).join(", ");
          return { content: texto(`Esta consulta não tem ${NOME_TIPO[tipo]}.${tem ? ` Tem: ${tem}.` : ""}`) };
        }
        const dados: DocumentoMcp = { consultaId, tipo: doc.tipo, titulo: doc.titulo, texto: doc.texto };
        return { content: texto(`${doc.titulo}\n\n${doc.texto}`), structuredContent: { ...dados } };
      } catch (e) {
        return erro(e, "mcp_documento_falhou");
      }
    },
  );

  server.registerTool(
    "ambiance_abrir",
    {
      title: "Abrir no Ambiance",
      description:
        "Devolve o link para o médico abrir a consulta no Ambiance. Gravar o ambiente e entrar na sala de vídeo acontecem lá, " +
        "no navegador. Para liberar ou encerrar a consulta, use ambiance_liberar ou ambiance_encerrar. Mostre o link ao médico.",
      inputSchema: z.object({ consultaId: ID_CONSULTA }),
      annotations: SO_LEITURA,
    },
    async ({ consultaId }): Promise<CallToolResult> => {
      try {
        const c = consultaMcp(await nucleo.resumoDe(env, consultaId));
        const t = `Consulta de ${c.pacienteNome || "sem nome"}, hoje às ${c.hora}. Abra no Ambiance para gravar, entrar na sala ou encerrar: ${c.link}`;
        return { content: texto(t), structuredContent: { consultaId: c.id, pacienteNome: c.pacienteNome, hora: c.hora, link: c.link } };
      } catch (e) {
        return erro(e, "mcp_abrir_falhou");
      }
    },
  );

  server.registerTool(
    "ambiance_liberar",
    {
      title: "Liberar consulta",
      description:
        "Pede ao agente do Ambiance para liberar a consulta: o paciente já pode entrar na sala, e a gravação começa quando a " +
        "primeira pessoa entra. Recebe consultaId (o horário) e/ou pacienteId (a pasta do paciente). Horário sem paciente: com " +
        "pacienteId liga a ele; sem, abre numa sala avulsa. Pode repetir sem problema.",
      inputSchema: z.object({
        consultaId: ID_CONSULTA.optional(),
        pacienteId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,139}$/).optional().describe("Pasta do paciente."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ consultaId, pacienteId }): Promise<CallToolResult> => {
      try {
        const r = await (await ambi(env)).comando({ acao: "liberar", ...(consultaId ? { consultaId } : {}), ...(pacienteId ? { pacienteId } : {}) }, "mcp");
        return { content: texto(r.aviso ? `${r.texto} ${r.aviso}` : r.texto), structuredContent: { ...r }, ...(r.ok ? {} : { isError: true }) };
      } catch (e) {
        return erro(e, "mcp_liberar_falhou");
      }
    },
  );

  server.registerTool(
    "ambiance_encerrar",
    {
      title: "Encerrar consulta",
      description:
        "Pede ao agente do Ambiance para encerrar a consulta: para a gravação, tira todos da sala e manda o áudio para a " +
        "transcrição; os documentos são escritos depois. Não se desfaz: confirme com o médico antes.",
      inputSchema: z.object({ consultaId: ID_CONSULTA }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ consultaId }): Promise<CallToolResult> => {
      try {
        const r = await (await ambi(env)).comando({ acao: "encerrar", consultaId }, "mcp");
        return { content: texto(r.aviso ? `${r.texto} ${r.aviso}` : r.texto), structuredContent: { ...r }, ...(r.ok ? {} : { isError: true }) };
      } catch (e) {
        return erro(e, "mcp_encerrar_falhou");
      }
    },
  );

  server.registerTool(
    "ambiance_perguntar",
    {
      title: "Perguntar ao assistente do Ambiance",
      description:
        "Faz uma pergunta em português ao assistente do Ambiance, que conhece as consultas de hoje, o andamento e os " +
        "documentos. Quando a resposta pede algo na tela (gravar, abrir a sala, ver documentos), vem um link para o médico abrir.",
      inputSchema: z.object({ texto: z.string().trim().min(1).max(4000).describe("A pergunta, em português.") }),
      // O assistente consulta o andamento, que pode pedir a escrita dos documentos.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ texto: pergunta }): Promise<CallToolResult> => {
      try {
        const r = await (await ambi(env)).perguntar(pergunta);
        const links = r.acoes.map(linkDaAcao);
        const t = [r.texto, ...links.map((l) => `${l.rotulo}: ${l.link}`)].join("\n");
        return { content: texto(t), structuredContent: { texto: r.texto, links } };
      } catch (e) {
        return erro(e, "mcp_perguntar_falhou");
      }
    },
  );

  registerAppResource(
    server,
    "Consulta no Ambiance",
    RECURSO_APP,
    { description: "Cartão da consulta no Ambiance." },
    async () => ({
      contents: [
        {
          uri: RECURSO_APP,
          mimeType: RESOURCE_MIME_TYPE,
          text: APP_HTML,
          // Tudo embutido no HTML: nenhum domínio externo. Copiar precisa da área de transferência.
          _meta: { ui: { csp: {}, permissions: { clipboardWrite: {} }, prefersBorder: false } },
        },
      ],
    }),
  );

  return server;
}
