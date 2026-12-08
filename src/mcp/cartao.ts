/**
 * O que o MCP devolve em structuredContent e o app (ui-mcp/) desenha. Só tipos e constantes, sem
 * importar nada do worker: o app compila com este arquivo. Nada de nome interno nos campos (regra 1):
 * a consulta vai sem pasta do paciente nem id de cadastro.
 */
import type { Documento, EtapaDocumentos, EtapaTranscricao, Fase, Modalidade, TipoDocumento } from "../contratos";

/** Endereço público do Ambiance (o login do UAE só funciona nele). */
export const URL_AMBIANCE = "https://ambiance.exemplo.org";

/** Recurso do app do MCP. */
export const RECURSO_APP = "ui://ambiance/consulta.html";

/** Ferramenta que o app chama para atualizar o cartão. */
export const FERRAMENTA_CONSULTA = "ambiance_consulta";

export function linkDaConsulta(id: string): string {
  return `${URL_AMBIANCE}/consulta/${encodeURIComponent(id)}`;
}

/** Uma consulta como o Claude vê. */
export interface ConsultaMcp {
  id: string;
  pacienteNome: string;
  iniciais: string;
  /** "10:30" em São Paulo. */
  hora: string;
  /** ISO 8601. */
  inicio: string;
  modalidade: Modalidade;
  fase: Fase;
  situacao: string;
  /** Link que o paciente usa para entrar na sala. */
  linkPaciente: string | null;
  aviso: string | null;
  /** Onde o médico abre a consulta. */
  link: string;
}

export interface HojeMcp {
  dia: string;
  consultas: ConsultaMcp[];
  avisos: string[];
}

/**
 * Estado do cartão:
 * - agendada: ainda não abriu
 * - aberta: aberta, sem gravar
 * - gravando: gravando o ambiente ou na sala de vídeo
 * - preparando: encerrada; transcrição e documentos a caminho
 * - documentos: documentos prontos
 * - falhou: algo parou no caminho (ver aviso)
 */
export type EstadoCartao = "agendada" | "aberta" | "gravando" | "preparando" | "documentos" | "falhou";

export interface CartaoConsulta extends ConsultaMcp {
  estado: EstadoCartao;
  /** ISO de quando a gravação começou, quando se sabe (mostra o tempo). */
  gravandoDesde: string | null;
  /** Andamento depois de encerrar. */
  transcricao: EtapaTranscricao | null;
  documentosEtapa: EtapaDocumentos | null;
  /** Frase do andamento ("Transcrevendo a consulta…"). */
  textoPreparo: string | null;
  /** Documentos prontos, a transcrição por último. Vazio enquanto não ficam prontos. */
  documentos: Documento[];
}

export interface DocumentoMcp {
  consultaId: string;
  tipo: TipoDocumento;
  titulo: string;
  texto: string;
}
