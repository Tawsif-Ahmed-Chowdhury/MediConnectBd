import { cpSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

export default defineConfig(() => {
  const pages = readdirSync(process.cwd())
    .filter((file) => file.endsWith('.html'))
    .map((file) => [file.replace(/\.html$/, ''), resolve(process.cwd(), file)]);

  return {
    plugins: [{
      name: 'copy-legacy-js',
      closeBundle() {
        cpSync(resolve(process.cwd(), 'js'), resolve(process.cwd(), 'dist', 'js'), { recursive: true });
      }
    }],
    build: {
      rollupOptions: { input: Object.fromEntries(pages) }
    }
  };
});
