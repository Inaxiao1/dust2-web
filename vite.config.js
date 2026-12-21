import { defineConfig } from 'vite';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {releaseNotices, noticeText} from './scripts/release-notices.mjs';
const notices = releaseNotices();
export default defineConfig({
  define: { __CS2_RELEASE_NOTICES__: JSON.stringify(notices) },
  plugins: [{
    name: 'release-notices',
    generateBundle() {
      this.emitFile({type: 'asset', fileName: 'NOTICE.txt', source: noticeText(notices)});
      for (const fileName of ['LICENSE.md', 'THIRD-PARTY-NOTICES.md']) {
        this.emitFile({type: 'asset', fileName, source: readFileSync(new URL(fileName, import.meta.url))});
      }
    },
  }],
  base: './',
  server: { proxy: { '/ws': { target: 'ws://127.0.0.1:3000', ws: true }, '/api': 'http://127.0.0.1:3000' } },
  build: {
    // Downlevel ES2022+ syntax (e.g. Three.js r185 `static { ... }` class static blocks)
    // so iOS/iPadOS < 16.4 WKWebView & Android WebView < 94 don't throw
    // `SyntaxError: Unexpected token '{'` when entering a match.
    target: ['es2020', 'safari14', 'chrome87', 'ios14'],
    chunkSizeWarningLimit: 900,
    copyPublicDir: process.env.DUSTII_REVIEW_BUILD !== '1',
    rolldownOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        private: fileURLToPath(new URL('./private.html', import.meta.url)),
        'lobby-hub': fileURLToPath(new URL('./client/lobby-hub.js', import.meta.url)),
      },
      output: {
        entryFileNames: (chunk) => chunk.name === 'lobby-hub' ? 'assets/lobby-hub.js' : 'assets/[name]-[hash].js',
        assetFileNames: (asset) => (asset.names?.includes('lobby-hub.css') || asset.name === 'lobby-hub.css') ? 'assets/lobby-hub.css' : 'assets/[name]-[hash][extname]',
      },
    },
  },
});
