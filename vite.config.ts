import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { defineConfig } from 'vite';

const require = createRequire(import.meta.url);
const { createLanRoomHub } = require('./electron/lanServer.cjs') as {
  createLanRoomHub: () => {
    handleApiRequest: (
      req: import('node:http').IncomingMessage,
      res: import('node:http').ServerResponse,
      opts?: { allowHttpControl?: boolean; port?: number },
    ) => Promise<boolean>;
    handleUpgrade: (
      req: import('node:http').IncomingMessage,
      socket: import('node:stream').Duplex,
      head: Buffer,
    ) => boolean;
  };
};

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
  version: string;
};

function lanDevServerPlugin() {
  const hub = createLanRoomHub();
  return {
    name: 'spinlab-lan-dev-server',
    configureServer(server: import('vite').ViteDevServer) {
      server.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith('/api/lan/')) {
          next();
          return;
        }
        const addr = server.httpServer?.address();
        const port =
          addr && typeof addr === 'object' ? addr.port : server.config.server.port || 5173;
        void hub
          .handleApiRequest(req, res, { allowHttpControl: true, port })
          .then((handled) => {
            if (!handled) next();
          })
          .catch(() => next());
      });

      server.httpServer?.on('upgrade', (req, socket, head) => {
        if (req.url?.startsWith('/ws/lan')) {
          hub.handleUpgrade(req, socket, head);
        }
      });
    },
  };
}

export default defineConfig({
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  plugins: [lanDevServerPlugin()],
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
        },
      },
    },
  },
});
