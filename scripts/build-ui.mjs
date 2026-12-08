// Empacota a tela do médico (ui/) em public/app.js, a do paciente (ui-paciente/) em public/paciente.js e o app do MCP (ui-mcp/) em src/mcp/app.gerado.ts.
import { build } from "esbuild";
import { readFile, writeFile } from "node:fs/promises";

await build({
  entryPoints: ["ui/app.ts"],
  bundle: true,
  format: "esm",
  target: "es2022",
  minify: true,
  sourcemap: true,
  outfile: "public/app.js",
  logLevel: "warning",
});

await build({
  entryPoints: ["ui-paciente/app.ts"],
  bundle: true,
  format: "esm",
  target: "es2022",
  minify: true,
  sourcemap: true,
  outfile: "public/paciente.js",
  logLevel: "warning",
});

// O app do MCP vai inteiro (HTML + JS) para dentro do worker, como texto.
const mcp = await build({
  entryPoints: ["ui-mcp/app.ts"],
  bundle: true,
  format: "esm",
  target: "es2022",
  minify: true,
  write: false,
  logLevel: "warning",
});
const js = mcp.outputFiles[0].text;
const html = (await readFile("ui-mcp/app.html", "utf8")).replace(
  "<!--APP-->",
  // Função, não string: o bundle tem "$&" e "$`" (regex do zod), que replace expandiria.
  () => `<script type="module">${js.replace(/<\/script/gi, "<\\/script")}</script>`,
);
await writeFile(
  "src/mcp/app.gerado.ts",
  `// Gerado por scripts/build-ui.mjs a partir de ui-mcp/. Não edite.\nexport const APP_HTML = ${JSON.stringify(html)};\n`,
);
