/**
 * Módulos do Node para os testes que leem arquivos ou rodam scripts. O tsconfig só tem os tipos dos
 * Workers, então o import é dinâmico e tipado aqui, no mínimo que os testes usam.
 */
interface Fs {
  readFileSync(caminho: string, codificacao: "utf8"): string;
}
interface ChildProcess {
  execFileSync(arquivo: string, args: string[], opcoes: { env: Record<string, string>; encoding: "utf8" }): string;
}
interface Processo {
  execPath: string;
  env: Record<string, string | undefined>;
  cwd(): string;
}

export const fs = (await import("node:" + "fs")) as unknown as Fs;
export const childProcess = (await import("node:" + "child_process")) as unknown as ChildProcess;
export const processo = (globalThis as unknown as { process: Processo }).process;

/** Raiz do repositório (o vitest roda a partir dela). */
export const RAIZ = processo.cwd();

export function lerArquivo(relativo: string): string {
  return fs.readFileSync(`${RAIZ}/${relativo}`, "utf8");
}
