/** Contexto de um pedido já autenticado. */
export interface Contexto {
  /** E-mail do profissional (sessão do UAE, ou o dr-doctor pelo AmbianceRPC.medico). */
  email: string;
  /** Prefixo dos endereços: "" no ambiance.exemplo.org, "/area/ambiance" dentro do dr-doctor. */
  base: string;
  /** X-Frame-Options: DENY no domínio próprio, SAMEORIGIN dentro do dr-doctor. */
  quadro: "DENY" | "SAMEORIGIN";
}
