import { defineConfig } from "vitest/config";

// Testes de unidade em Node, com bindings falsos (test/falsos.ts). Módulos que importam "agents" ou
// "cloudflare:workers" não entram aqui direto: são trocados por vi.mock no teste.
export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.spec.ts"],
  },
});
