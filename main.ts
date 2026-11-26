// Entry program for token-radar-01: scores sealed snapshot.json, writes board.json & data.js,
// copies dashboard/ & screenshots/ to /output, and produces deterministic dossier.json.

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTokenRadar, parseSnapshot, validateBoard } from './lib/valuation.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };

function readArg(name: string, fallback: string): string {
  const idx = process.argv.indexOf(`--${name}`);
  if (idx >= 0 && idx + 1 < process.argv.length) return process.argv[idx + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq ? eq.slice(name.length + 3) : fallback;
}

function copyFlatDir(srcDir: string, dstDir: string): number {
  if (!existsSync(srcDir)) return 0;
  mkdirSync(dstDir, { recursive: true });
  let count = 0;
  for (const name of readdirSync(srcDir)) {
    if (name.startsWith('.')) continue;
    const srcPath = join(srcDir, name);
    if (!statSync(srcPath).isFile()) continue;
    copyFileSync(srcPath, join(dstDir, name));
    count++;
  }
  return count;
}

function main(): void {
  const inArg = readArg('input', '/input');
  const snapshotPath = inArg.endsWith('.json') ? inArg : join(inArg, 'snapshot.json');
  if (!existsSync(snapshotPath)) {
    throw new Error(`Snapshot not found at ${snapshotPath}`);
  }

  const outDir = readArg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
  const snapshot = parseSnapshot(readFileSync(snapshotPath, 'utf8'));
  const { board, radar } = buildTokenRadar(snapshot);
  validateBoard(board, snapshot);

  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
  writeFileSync(join(outDir, 'data.js'), `window.RADAR=${JSON.stringify(radar)};\n`);

  copyFlatDir(join(here, 'dashboard'), join(outDir, 'dashboard'));
  const shotCount = copyFlatDir(join(here, 'screenshots'), join(outDir, 'screenshots'));
  if (shotCount < 3) {
    throw new Error(`Expected at least 3 screenshots, found ${shotCount}`);
  }

  const dossier = buildDossier(outDir, {
    text_max_bytes: TEXT_MAX_BYTES,
    screenshots: SCREENSHOT_CAPS,
    dashboard: { max_files: 400, max_bytes: 4_194_304 },
  });
  if (dossier.length === 0) {
    throw new Error('Generated dossier is empty');
  }
  writeFileSync(join(outDir, 'dossier.json'), dossier);
}

main();
