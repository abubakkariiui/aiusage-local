import { writeFileSync, mkdirSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
export default defineConfig({
  root: 'src/web',
  plugins: [
    react(),
    tailwind(),
    {
      name: 'bundled-licenses',
      writeBundle(_, bundle) {
        const ids = Object.values(bundle).flatMap((chunk) =>
          chunk.type === 'chunk' ? Object.keys(chunk.modules) : [],
        )
        mkdirSync('dist', { recursive: true })
        writeFileSync(
          'dist/web-modules.json',
          JSON.stringify(
            ids
              .map((id) =>
                id.replaceAll('\\', '/').split('/node_modules/').slice(1).join('/node_modules/'),
              )
              .filter(Boolean),
          ),
        )
      },
    },
  ],
  build: { outDir: '../../dist/web', emptyOutDir: true, chunkSizeWarningLimit: 1000 },
})
