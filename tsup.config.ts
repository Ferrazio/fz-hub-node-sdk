import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  target: 'node20',
  dts: true,
  clean: true,
  sourcemap: true,
  // The JSDoc lives in the .d.ts; the JS drops comments and blanks (1.9 MB -> ~0.5 MB).
  // Names are kept: no identifier mangling, so stack traces and error names read as in the source.
  esbuildOptions(options) {
    options.minifyWhitespace = true;
    options.minifySyntax = true;
    options.legalComments = 'none';
  },
});
