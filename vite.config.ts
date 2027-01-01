import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { apiProxy } from './server/dev/api-proxy.ts'
import { mobileGateway } from './server/dev/mobile-gateway.ts'
import { prepareMobileDev } from './server/dev/mobile-setup.ts'

const backendPort = process.env.PI_LIVECRAFT_BACKEND_PORT ?? '43121'

export default defineConfig(({ command, isPreview }) => {
  const mobile = command === 'serve' && !isPreview ? prepareMobileDev() : undefined
  return {
    plugins: [react(), mobile && mobileGateway(mobile)],
    server: {
      host: '127.0.0.1',
      https: mobile && { cert: mobile.cert, key: mobile.key },
      proxy: {
        '/api': apiProxy(`http://127.0.0.1:${backendPort}`),
      },
    },
  }
})
