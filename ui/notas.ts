// Notas da sala de vídeo: ficam só nesta aba do navegador (sessionStorage) e são apagadas ao
// encerrar a consulta. Nada vai para o servidor. Sem armazenamento, a caixa funciona sem guardar.

interface Armazem {
  getItem(chave: string): string | null;
  setItem(chave: string, valor: string): void;
  removeItem(chave: string): void;
}

function armazem(nome: "sessionStorage" | "localStorage"): Armazem | null {
  try {
    return (globalThis as unknown as Record<string, Armazem | undefined>)[nome] ?? null;
  } catch {
    return null;
  }
}

export function chaveNotas(consultaId: string): string {
  return "ambiance-notas-" + consultaId;
}

export function lerNotas(consultaId: string): string {
  // Versões antigas guardavam no localStorage, que fica no aparelho para sempre: apaga.
  try {
    armazem("localStorage")?.removeItem(chaveNotas(consultaId));
  } catch {
    /* sem armazenamento */
  }
  try {
    return armazem("sessionStorage")?.getItem(chaveNotas(consultaId)) ?? "";
  } catch {
    return "";
  }
}

export function guardarNotas(consultaId: string, texto: string): void {
  try {
    armazem("sessionStorage")?.setItem(chaveNotas(consultaId), texto);
  } catch {
    /* sem armazenamento */
  }
}

/** Ao encerrar a consulta: as notas não ficam no aparelho. */
export function apagarNotas(consultaId: string): void {
  for (const nome of ["sessionStorage", "localStorage"] as const) {
    try {
      armazem(nome)?.removeItem(chaveNotas(consultaId));
    } catch {
      /* sem armazenamento */
    }
  }
}
