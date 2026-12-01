import { defineConfig } from 'vite';
import {fileURLToPath} from 'node:url';
import {precompressWeb} from './scripts/maps/precompress-web.mjs';
export default defineConfig({
  base: './',
  plugins: [{
    name:'game-entry-assets',
    apply:'build',
    transformIndexHtml:{order:'post',handler(_html,context){
      if(!context.filename.endsWith('private.html')||!context.bundle)return;
      const runtime=Object.values(context.bundle).find(chunk=>chunk.type==='chunk'&&chunk.moduleIds.some(id=>id.endsWith('/client/main.js')));
      if(runtime)return [{tag:'link',attrs:{rel:'modulepreload',crossorigin:true,href:'./'+runtime.fileName},injectTo:'head'}];
    }},
    writeBundle({dir}){return precompressWeb(dir);},
  }],
  server: { proxy: { '/ws': { target: 'ws://127.0.0.1:3000', ws: true }, '/api': 'http://127.0.0.1:3000' } },
  build: {
    target: 'es2022',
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
