/**
 * Contratos entre a tela (ui/), a API (/api/*), o AmbiAgent, o MCP e o AmbianceRPC.
 * Este arquivo não importa nada: a tela compila com ele (ui/tsconfig.json).
 * Mudou aqui, mude o resto junto. Textos para o médico ficam em português simples, sem nome de
 * sistema interno (nada de WTM, WSM, Clef, bucket, worker, job).
 */

/** Como a consulta acontece. */
export type Modalidade = "presencial" | "online";

/** Modo de gravação escolhido na hora: só áudio (sala Voice) ou sala de vídeo. */
export type ModoSala = "ambiente" | "video";

/**
 * Fase da consulta vista pelo médico.
 * - agendada: horário de hoje, ainda não aberta
 * - aberta: aberta, ninguém gravando ainda (tela "pronta": três escolhas)
 * - gravando: gravando o ambiente (só áudio)
 * - sala: na sala de vídeo
 * - preparo: encerrada; transcrição e documentos a caminho
 * - pronta: documentos prontos
 * - falhou: algo parou no caminho (mensagem em `aviso`)
 */
export type Fase = "agendada" | "aberta" | "gravando" | "sala" | "preparo" | "pronta" | "falhou";

export interface ConsultaResumo {
  id: string;
  pacienteNome: string;
  /** Iniciais para o avatar (ex.: "MA"). */
  iniciais: string;
  /** Pasta do paciente (dr-clientes); null se a consulta não tem cadastro ligado. */
  slug: string | null;
  userId: string | null;
  /** ISO 8601. */
  inicio: string;
  /** "10:30" no fuso de São Paulo. */
  hora: string;
  modalidade: Modalidade;
  fase: Fase;
  /** Uma linha para a lista ("Documentos prontos", "Agora", "Mais tarde", "Transcrevendo"...). */
  situacao: string;
  /** ISO de quando a gravação começou (sala aberta e gravando), para o cronômetro. */
  gravandoDesde?: string;
  /** Link que o paciente usa para entrar (copiar e mandar). */
  linkPaciente: string | null;
  aviso?: string;
}

export interface Hoje {
  /** AAAA-MM-DD em São Paulo. */
  dia: string;
  consultas: ConsultaResumo[];
  /** Avisos curtos para mostrar (ex.: "A agenda não respondeu; mostrando o que deu."). */
  avisos: string[];
}

/** Resposta de abrir a consulta: o que o navegador precisa para entrar na sala. */
export interface Entrada {
  consulta: ConsultaResumo;
  modo: ModoSala;
  meetingId: string;
  /** Token do participante (RealtimeKit). Só vai para o navegador do médico. */
  authToken: string;
  /** "ambiente" usa o preset Voice quando existe; senão o de vídeo, só com microfone. */
  somenteAudio: boolean;
  /** Número do próximo pedaço da cópia de segurança (não regravar pedaços já enviados). */
  proximoPedaco: number;
  /** Minutos entre envios da cópia de segurança. */
  copiaMinutos: number;
}

/** Resposta de PUT api/consultas/:id/copia/:n */
export interface CopiaRecebida {
  ok: true;
  numero: number;
  repetido?: boolean;
}

export type EtapaTranscricao = "aguardando" | "transcrevendo" | "pronta" | "falhou";
export type EtapaDocumentos = "aguardando" | "escrevendo" | "prontos" | "falhou";

export interface Preparo {
  consultaId: string;
  transcricao: EtapaTranscricao;
  documentos: EtapaDocumentos;
  /** Frase para a tela ("Transcrevendo a consulta…", "Escrevendo os documentos…"). */
  texto: string;
  aviso?: string;
}

/** Tipos que a tela sabe mostrar com nome próprio; outros caem em "outro". */
export type TipoDocumento =
  | "nota"
  | "receita"
  | "exames"
  | "atestado"
  | "encaminhamento"
  | "laudo"
  | "relatorio"
  | "transcricao"
  | "outro";

export interface Documento {
  tipo: TipoDocumento;
  /** "Nota SOAP", "Receita", "Pedido de exames", "Transcrição"... */
  titulo: string;
  texto: string;
}

export interface Documentos {
  consultaId: string;
  prontos: boolean;
  documentos: Documento[];
}

/** Ações que o agente pede à tela (a tela executa; o agente não clica por ninguém). */
export type AcaoTela =
  | { tipo: "abrir_consulta"; consultaId: string }
  | { tipo: "gravar_ambiente"; consultaId: string }
  | { tipo: "abrir_sala"; consultaId: string }
  | { tipo: "mostrar_documentos"; consultaId: string }
  | { tipo: "copiar_link"; consultaId: string }
  | { tipo: "enviar_gravacao" }
  | { tipo: "ir_para_consultas" };

export interface Sugestao {
  id: string;
  /** Título curto, verbo no infinitivo: "Deixar a Marina entrar". */
  titulo: string;
  /** Uma linha de contexto: "Está na sala de espera desde 10:28." */
  detalhe: string;
  iniciais?: string;
  acao: AcaoTela;
}

export interface RespostaAgente {
  /** O que a tela mostra e fala (curto, falável). */
  texto: string;
  /** Linha de apoio opcional, menor. */
  apoio?: string;
  acoes: AcaoTela[];
}

/** POST api/agente */
export interface PedidoAgente {
  texto: string;
  /** Onde o médico está: ajuda o agente a entender "ela", "essa consulta". */
  contexto?: { tela: "inicio" | "consultas" | "consulta"; consultaId?: string };
}

/** POST api/envio/plano: para onde vai um arquivo enviado. */
export interface PedidoPlanoEnvio {
  nomeArquivo: string;
  tamanho: number;
  /** ISO, de file.lastModified. */
  gravadoEm?: string;
  /** Pasta escolhida pelo médico, se escolheu. */
  slug?: string;
}

export interface PlanoEnvio {
  /** Pode enviar sem perguntar nada. */
  pronto: boolean;
  slug: string | null;
  pacienteNome: string | null;
  /** Pasta da consulta (AAAA-MM-DD_N). */
  consulta: string | null;
  /** Nome que o arquivo vai ter. */
  arquivo: string | null;
  /** Quando o médico precisa escolher o paciente. */
  candidatos: Array<{ slug: string; nome: string }>;
  aviso?: string;
}

/** Linha de gravação para o DoctorAgent (contrato antigo do AmbianceRPC.gravacoes). */
export interface LinhaGravacao {
  slug: string | null;
  consulta: string | null;
  quando: string;
  estado: string;
  temDocumentos: boolean;
  nome: string;
}

/** Erro da API: { erro, codigo? } com status HTTP. */
export interface ErroApi {
  erro: string;
  codigo?: string;
}
