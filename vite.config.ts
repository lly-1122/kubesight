import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const proxyTarget = env.VITE_PROXY_TARGET || 'http://127.0.0.1:8080';

  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(import.meta.dirname, 'src'),
      },
    },
    build: {
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'markdown',
                test: /node_modules[\\/](react-markdown|remark-|micromark|mdast-|unist-|vfile|hast-)/,
              },
              {
                name: 'vendor',
                test: /node_modules[\\/](react|react-dom|lucide-react)/,
              },
            ],
          },
        },
      },
    },
    server: {
      port: 5173,
      proxy: {
        '/auth': {
          target: proxyTarget,
          changeOrigin: true,
        },
        '/api': {
          target: proxyTarget,
          changeOrigin: true,
        },
        '/prom': {
          target: proxyTarget,
          changeOrigin: true,
        },
        '/dispatcher': {
          target: proxyTarget,
          changeOrigin: true,
        },
        '/guard': {
          target: proxyTarget,
          changeOrigin: true,
        },
        '/aegis': {
          target: proxyTarget,
          changeOrigin: true,
        },
        '/core': {
          target: proxyTarget,
          changeOrigin: true,
        },
        '/headlamp': {
          target: proxyTarget,
          changeOrigin: true,
          ws: true,
        },
      },
    },
  };
});
