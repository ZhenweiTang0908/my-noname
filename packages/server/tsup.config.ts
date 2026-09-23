import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ["src/index.ts", "src/cli.ts"],
  format: ["esm", "cjs"],
  noExternal: ["@noname/protocol"],
  dts: true,
  splitting: false,
  sourcemap: true,
  clean: true,
});
