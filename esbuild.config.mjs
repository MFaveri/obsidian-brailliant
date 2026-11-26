import esbuild from "esbuild";
import process from "process";

const banner = `/* Brailliant — auto-generated, do not edit. https://github.com/MFaveri/obsidian-brailliant */`;

const ctx = await esbuild.context({
  banner: { js: banner },
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: ["obsidian", "electron", "@codemirror/*", "@lezer/*"],
  format: "cjs",
  target: "es2018",
  logLevel: "info",
  sourcemap: process.argv.includes("--watch") ? "inline" : false,
  treeShaking: true,
  outfile: "main.js",
  minify: !process.argv.includes("--watch"),
});

if (process.argv.includes("--watch")) {
  await ctx.watch();
} else {
  await ctx.rebuild();
  process.exit(0);
}
