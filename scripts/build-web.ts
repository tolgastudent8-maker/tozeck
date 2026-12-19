// npm run build:web   static page in web/dist
// npm run web         the same, served at http://127.0.0.1:8080
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { NAME } from '../src/core/brand.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = path.join(root, 'web', 'dist');

/** Shown in the footer, so that anyone can compare the page with the repository. */
function version(): string {
  try {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
    return git('rev-parse', '--short=7', 'HEAD') + (git('status', '--porcelain') ? ' with local changes' : '');
  } catch {
    return 'unknown';
  }
}

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
for (const file of ['index.html', 'style.css', 'favicon.svg']) copyFileSync(path.join(root, 'web', file), path.join(dist, file));
await build({
  entryPoints: [path.join(root, 'web', 'src', 'app.ts')],
  outfile: path.join(dist, 'app.js'),
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  legalComments: 'none',
  logLevel: 'warning',
  define: { BUILD_VERSION: JSON.stringify(version()) },
  plugins: [
    {
      // A browser cannot read brand/name.txt.
      name: 'brand',
      setup(b) {
        b.onLoad({ filter: /[\\/]brand\.ts$/ }, () => ({ contents: `export const NAME = ${JSON.stringify(NAME)};` }));
      },
    },
  ],
});
console.log(`web/dist built, version ${version()}`);

if (process.argv.includes('--serve')) {
  const types: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
  const files = ['index.html', 'app.js', 'style.css', 'favicon.svg'];
  createServer((request, response) => {
    const name = new URL(request.url ?? '/', 'http://localhost').pathname.slice(1) || 'index.html';
    if (!files.includes(name)) return void response.writeHead(404).end('not found');
    response.writeHead(200, { 'content-type': types[path.extname(name)]!, 'cache-control': 'no-store' });
    response.end(readFileSync(path.join(dist, name)));
  }).listen(8080, '127.0.0.1', () => console.log('http://127.0.0.1:8080/'));
}
