import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

/**
 * 跳过 main/preload 合并后整包 chunk 的二次 esbuild 转译（renderChunk）：
 * 每个 .ts 模块在 transform 阶段已经由 esbuild 转成原生 Node 22 JS，无需在 renderChunk
 * 把 >1MB 的整包再喂给 esbuild（在 Windows 上会触发 %TEMP%/esbuild-* 临时文件被占用报 Access is denied）。
 */
function skipChunkEsbuildTranspile() {
  return {
    name: 'skip-chunk-esbuild-transpile',
    enforce: 'pre' as const,
    renderChunk(_code: string, _chunk: unknown, opts: object) {
      ;(opts as Record<string, unknown>).__vite_skip_esbuild__ = true
      return null
    }
  }
}

export default defineConfig({
  main: {
    plugins: [skipChunkEsbuildTranspile()],
    build: {
      // pi SDK 系列是 ESM-only（exports 只给 import 条件），外部化成 CJS require 会炸，
      // 全部打进 bundle；node:sqlite 是 Electron 内置模块，交给运行时解析
      externalizeDeps: {
        // umzug 一起打进 bundle：打包只带 out/ ，不落 node_modules
        exclude: ['@earendil-works/pi-agent-core', '@earendil-works/pi-ai', 'typebox', 'umzug']
      },
      rollupOptions: {
        // node:sqlite 为 Electron 内置；openai / @anthropic-ai/sdk / @google/genai 均为 @earendil-works/pi-ai
        // 的生产依赖且自带 CJS 入口，外部化显著缩小主进程体积并提速
        external: [
          'node:sqlite',
          /^openai(\/|$)/,
          /^@anthropic-ai\/sdk(\/|$)/,
          /^@google\/genai(\/|$)/
        ]
      }
    }
  },
  preload: {
    plugins: [skipChunkEsbuildTranspile()]
  },
  renderer: {
    resolve: {
      alias: {
        '@': resolve('src/renderer/src')
      }
    },
    plugins: [skipChunkEsbuildTranspile(), react(), tailwindcss()],
    build: {
      rollupOptions: {
        output: {
          // 富文本渲染（streamdown）与图表库（echarts）按需拆块，减小首屏核心包体积
          manualChunks(id: string) {
            if (id.includes('echarts') || id.includes('zrender')) return 'echarts'
            if (id.includes('mermaid')) return 'mermaid'
            if (id.includes('shiki') || id.includes('@shikijs')) return 'shiki'
            // streamdown 核心（含 unified/remark/rehype 生态与 katex）单独成块：
            // 不拆的话会跟 mermaid 合成一个 ~1MB 的异步包，第一次渲染回复就得整包下载
            if (
              id.includes('streamdown') ||
              id.includes('hast-util') ||
              id.includes('mdast-util') ||
              id.includes('micromark') ||
              id.includes('remark-') ||
              id.includes('rehype-') ||
              id.includes('/unified/') ||
              id.includes('katex') ||
              id.includes('remend')
            ) {
              return 'markdown'
            }
            return undefined
          }
        }
      }
    }
  }
})
