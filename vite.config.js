import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks: {
          firebase: ['firebase/app', 'firebase/auth', 'firebase/firestore'],
          capacitor: [
            '@capacitor/core',
            '@capacitor/app',
            '@capacitor/browser',
            '@capacitor/clipboard',
            '@capacitor/preferences',
            '@capacitor/status-bar',
            '@capgo/capacitor-native-biometric',
            '@capgo/capacitor-social-login',
          ],
        },
      },
    },
  },
  server: {
    host: true,
    port: 5173,
  },
});
