import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

// MCP hosts load the view as one HTML document, so scripts and styles are inlined.
export default defineConfig({
  plugins: [react(), viteSingleFile()],
  build: {
    rollupOptions: { input: 'render.html' },
    outDir: 'dist',
  },
});
