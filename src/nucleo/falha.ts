/** Erro com status HTTP e uma mensagem que pode ir para a tela do médico (português simples). */
export class Falha extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly codigo?: string,
    readonly extra?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "Falha";
  }
}

export function respostaDeErro(e: unknown): Response {
  if (e instanceof Falha) {
    return Response.json(
      { erro: e.message, ...(e.codigo ? { codigo: e.codigo } : {}), ...(e.extra ?? {}) },
      { status: e.status, headers: { "cache-control": "no-store" } },
    );
  }
  console.error(JSON.stringify({ evento: "erro_inesperado", erro: e instanceof Error ? `${e.name}: ${e.message}` : String(e) }));
  return Response.json(
    { erro: "Algo não funcionou. Tente de novo em instantes." },
    { status: 500, headers: { "cache-control": "no-store" } },
  );
}
