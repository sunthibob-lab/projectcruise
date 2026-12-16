import { defineConfig } from 'vite';

export default defineConfig({
  // Relative asset URLs so the build runs from any folder or host.
  base: './',
  server: { host: true, port: 5173 },
  build: {
    target: 'es2022',
    // Rapier ships its WASM inlined in the compat build, so the vendor chunk is large by design.
    chunkSizeWarningLimit: 5500,
  },
});
