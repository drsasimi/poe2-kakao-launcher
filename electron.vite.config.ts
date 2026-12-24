import { resolve } from 'path'
import { defineConfig } from 'electron-vite'

export default defineConfig({
  main: {
    build: { target: 'node24' }
  },
  preload: {
    build: {
      target: 'node24',
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts'),
          toolbar: resolve(__dirname, 'src/preload/toolbar.ts')
        },
        // sandbox가 켜진 화면의 preload는 ESM을 쓸 수 없어 CommonJS로 만든다.
        output: { format: 'cjs' }
      }
    }
  },
  renderer: { build: { target: 'chrome156' } }
})
