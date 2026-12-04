import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import http from 'node:http'
import { spawn } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// Automatic development backend runner ensures Django on 127.0.0.1:8000 is always available
function djangoAutoStartPlugin() {
  let backendProc = null
  return {
    name: 'django-auto-start',
    configureServer(server) {
      if (process.env.NODE_ENV === 'production' || process.env.VITE_API_URL) return

      const backendDir = path.resolve(__dirname, '../backend')
      const isWin = process.platform === 'win32'
      const pythonPath = isWin
        ? path.join(backendDir, '.venv', 'Scripts', 'python.exe')
        : path.join(backendDir, '.venv', 'bin', 'python')

      if (!fs.existsSync(pythonPath)) return

      // Check if backend is already active on port 8000
      const checkReq = http.get('http://127.0.0.1:8000/api/health/', { timeout: 1500 }, (res) => {
        if (res.statusCode === 200) {
          console.log('[Django Auto-Start] Django backend is healthy on 127.0.0.1:8000.')
        }
      })
      checkReq.on('error', () => {
        console.log('[Django Auto-Start] Django is offline. Launching development backend on 127.0.0.1:8000...')
        try {
          backendProc = spawn(pythonPath, ['manage.py', 'runserver', '127.0.0.1:8000', '--noreload'], {
            cwd: backendDir,
            stdio: 'ignore',
            windowsHide: true,
          })
          backendProc.on('error', (err) => console.warn('[Django Auto-Start] Spawn warning:', err.message))
          backendProc.on('exit', (code) => {
            if (code !== null && code !== 0) console.warn('[Django Auto-Start] Django process exited with code:', code)
          })
        } catch (e) {
          console.warn('[Django Auto-Start] Spawn error:', e.message)
        }
      })
      checkReq.on('timeout', () => checkReq.destroy())

      const cleanUp = () => {
        if (backendProc && !backendProc.killed) {
          try {
            backendProc.kill()
          } catch {}
          backendProc = null
        }
      }

      process.on('exit', cleanUp)
      process.on('SIGINT', () => { cleanUp(); process.exit(); })
      process.on('SIGTERM', () => { cleanUp(); process.exit(); })
      server.httpServer?.on('close', cleanUp)
    },
  }
}

// https://vite.dev/config/
const proxyTarget = process.env.VITE_API_URL
  ? process.env.VITE_API_URL.replace(/\/api\/?$/, '')
  : 'http://127.0.0.1:8000';

// Route metadata-only STAGE_META consumers directly to lightweight stageMeta.js in Vite builds
// so non-Academy routes never preload or parse the 13MB 7,000-lesson curriculum bundle.
function stageMetaTreeShakePlugin() {
  const stageMetaPath = path.resolve(__dirname, 'src/data/stageMeta.js').replace(/\\/g, '/')
  return {
    name: 'keyflow-stagemeta-treeshake',
    enforce: 'pre',
    resolveId(source, importer) {
      if (!importer || !source.includes('curriculumEngine')) {
        return null
      }
      const normalizedImporter = importer.replace(/\\/g, '/').split('?')[0]
      if (
        normalizedImporter.endsWith('/src/components/landing/HeroSection.jsx') ||
        normalizedImporter.endsWith('/src/components/landing/CTASection.jsx') ||
        normalizedImporter.endsWith('/src/components/landing/FeaturesSection.jsx') ||
        normalizedImporter.endsWith('/src/components/common/Footer.jsx') ||
        normalizedImporter.endsWith('/src/utils/placementEngine.js')
      ) {
        return stageMetaPath
      }
      return null
    },
  }
}

export default defineConfig({
  plugins: [
    stageMetaTreeShakePlugin(),
    react(),
    tailwindcss(),
    djangoAutoStartPlugin(),
  ],
  server: {
    proxy: {
      '/api': {
        target: proxyTarget,
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on('error', (err, _req, res) => {
            console.error(`[Vite Proxy Error] Backend at ${proxyTarget} is unreachable:`, err.message);
            if (!res.headersSent && typeof res.writeHead === 'function') {
              res.writeHead(502, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({
                error: `Backend service unreachable at ${proxyTarget}. In local development, ensure Django is running (manage.py runserver).`,
                code: 'BACKEND_OFFLINE',
                target: proxyTarget
              }));
            }
          });
        },
      },
    },
  },
  preview: {
    proxy: {
      '/api': {
        target: proxyTarget,
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on('error', (err, _req, res) => {
            console.error(`[Vite Preview Proxy Error] Backend at ${proxyTarget} is unreachable:`, err.message);
            if (!res.headersSent && typeof res.writeHead === 'function') {
              res.writeHead(502, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({
                error: `Backend service unreachable at ${proxyTarget}. Ensure backend is running.`,
                code: 'BACKEND_OFFLINE',
                target: proxyTarget
              }));
            }
          });
        },
      },
    },
  },
  build: {
    chunkSizeWarningLimit: 15000,
    rollupOptions: {
      output: {
        codeSplitting: {
          minSize: 0,
          groups: [
            { name: 'vendor-react', test: /[\\/]node_modules[\\/](react|react-dom|scheduler|react-router|react-router-dom)[\\/]/, priority: 50 },
            { name: 'vendor-three', test: /[\\/]node_modules[\\/]three[\\/]/, priority: 45 },
            { name: 'vendor-clerk', test: /[\\/]node_modules[\\/]@clerk[\\/]/, priority: 35 },
            { name: 'vendor-lucide', test: /[\\/]node_modules[\\/]lucide-react[\\/]/, priority: 25 },
            { name: 'vendor', test: /[\\/]node_modules[\\/]/, priority: 10 },
            { name: 'stage-meta', test: /[\\/]src[\\/]data[\\/]stageMeta\.js/, priority: 28 },
            { name: 'stage-units-index', test: /[\\/]src[\\/]data[\\/]stageUnitsIndex\.js/, priority: 21 },
            ...Array.from({ length: 10 }, (_, idx) => {
              const stageNum = idx + 1;
              return {
                name: `academy-stage-${stageNum}`,
                test: new RegExp(`[\\\\/]src[\\\\/]data[\\\\/]curriculum[\\\\/]stage${stageNum}Data\\.js`),
                priority: 22,
              };
            }),
            { name: 'academy-curriculum', test: /[\\/]src[\\/]data[\\/]curriculumEngine\.js/, priority: 15 },
          ],
        },
      },
    },
  },
})
