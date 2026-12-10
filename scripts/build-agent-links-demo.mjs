#!/usr/bin/env node
/**
 * Builds the Agent Links+ concept demo into one self-contained HTML file.
 *
 * The engine (policy, service, simulator, notification copy, serializers) is
 * bundled from src/agent-links, so the demo always runs the real code.
 *
 *   npm run build:demo   →   public/agent-links-demo.html   (served by the API at /demo)
 *   npm run build:site   →   site/index.html                (static hosting: Vercel, Netlify, …)
 */
import { build } from 'esbuild';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const demoDir = path.join(root, 'demo/agent-links');
const outFile = path.resolve(root, process.argv[2] ?? 'public/agent-links-demo.html');

const result = await build({
  entryPoints: [path.join(demoDir, 'main.ts')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['es2020'],
  minify: true,
  write: false,
  charset: 'utf8',
  legalComments: 'none',
  // The service hashes tokens with node:crypto; the shim provides the same API in the browser.
  alias: { crypto: path.join(demoDir, 'crypto-shim.ts') },
  logLevel: 'warning',
});

const js = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const template = await readFile(path.join(demoDir, 'index.html'), 'utf8');
if (!template.includes('<!-- BUNDLE -->')) throw new Error('index.html has no <!-- BUNDLE --> placeholder');
const html = template.replace('<!-- BUNDLE -->', () => `<script>\n${js}</script>`);

await mkdir(path.dirname(outFile), { recursive: true });
await writeFile(outFile, html);
console.log(`Wrote ${path.relative(root, outFile)} (${(Buffer.byteLength(html) / 1024).toFixed(1)} KB)`);
