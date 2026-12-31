import { defineConfig } from 'vite';

export default defineConfig({
  server: {
    port: 5173,
    host: true,
  },
  build: {
    target: 'esnext',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/three')) {
            return 'vendor-three';
          }
          if (id.includes('node_modules/@mediapipe')) {
            return 'vendor-mediapipe';
          }
          if (id.includes('node_modules/@capacitor')) {
            return 'vendor-capacitor';
          }
        },
      },
    },
  },
});
