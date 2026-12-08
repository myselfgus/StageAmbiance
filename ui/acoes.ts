// Executor único das ações pedidas pelo agente (voz, sugestões, janela flutuante).
// O agente não clica por ninguém: cada ação vira um botão, e o clique do médico executa aqui.
import type { AcaoTela } from "../src/contratos";
import { api, mensagemDe } from "./api";
import { app } from "./contexto";
import { avisar, copiarTextoDe } from "./dom";
import { enviarGravacao } from "./envio";

/** Deve ser chamado dentro do clique (abrir arquivo e ligar o áudio pedem um gesto). */
export function executar(a: AcaoTela): void {
  switch (a.tipo) {
    case "abrir_consulta":
      app.ir({ tela: "consulta", id: a.consultaId });
      return;
    case "gravar_ambiente":
      app.pendente = { consultaId: a.consultaId, fazer: "gravar" };
      app.ir({ tela: "consulta", id: a.consultaId });
      return;
    case "abrir_sala":
      app.pendente = { consultaId: a.consultaId, fazer: "sala" };
      app.ir({ tela: "consulta", id: a.consultaId });
      return;
    case "mostrar_documentos":
      app.pendente = { consultaId: a.consultaId, fazer: "documentos" };
      app.ir({ tela: "consulta", id: a.consultaId });
      return;
    case "copiar_link":
      void copiarLink(a.consultaId);
      return;
    case "enviar_gravacao": {
      const r = app.rota;
      const slug = r.tela === "consulta" ? (app.consulta(r.id)?.slug ?? null) : null;
      enviarGravacao({ slug });
      return;
    }
    case "ir_para_consultas":
      app.ir({ tela: "consultas" });
      return;
  }
}

/** Pede o link à API e copia. A cópia começa no clique (Safari só deixa copiar dentro do gesto). */
export async function copiarLink(consultaId: string): Promise<boolean> {
  const salvo = app.consulta(consultaId)?.linkPaciente ?? null;
  let erro: unknown = null;
  const link = api.link(consultaId).catch((e) => {
    erro = e;
    if (salvo) return salvo;
    throw e;
  });
  const ok = await copiarTextoDe(link);
  if (ok) avisar("Link do paciente copiado.");
  else avisar(erro ? mensagemDe(erro) : "Não deu para copiar. Tente de novo.", "erro");
  return ok;
}
