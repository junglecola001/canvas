// 生成应用图标：build/icons/icon.png（512）与 build/icons/icon.ico（多尺寸）
// 用法：pnpm --filter @canvas/desktop icon
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import pngToIco from 'png-to-ico';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'build', 'icons');
mkdirSync(outDir, { recursive: true });

const svg = (size) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#ea580c"/>
      <stop offset="1" stop-color="#9a3412"/>
    </linearGradient>
  </defs>
  <rect x="24" y="24" width="464" height="464" rx="112" fill="url(#bg)"/>
  <rect x="24" y="24" width="464" height="464" rx="112" fill="none" stroke="rgba(255,255,255,0.18)" stroke-width="6"/>
  <rect x="128" y="150" width="220" height="170" rx="30" fill="rgba(255,255,255,0.28)"/>
  <rect x="164" y="196" width="220" height="170" rx="30" fill="rgba(255,255,255,0.5)"/>
  <rect x="118" y="196" width="280" height="196" rx="36" fill="#fff7ed"/>
  <circle cx="192" cy="270" r="30" fill="#fb923c"/>
  <path d="M160 356 L242 290 L296 336 L336 302 L360 356 Z" fill="#fdba74"/>
  <circle cx="340" cy="250" r="13" fill="#c2410c" opacity="0.55"/>
  <rect x="196" y="408" width="120" height="20" rx="10" fill="rgba(255,255,255,0.75)"/>
</svg>`;

const sizes = [256, 128, 64, 48, 32, 24, 16];
const buffers = [];
for (const size of sizes) {
  const png = await sharp(Buffer.from(svg(size))).resize(size, size).png().toBuffer();
  buffers.push(png);
}
const png512 = await sharp(Buffer.from(svg(512))).resize(512, 512).png().toBuffer();
writeFileSync(path.join(outDir, 'icon.png'), png512);
const ico = await pngToIco(buffers);
writeFileSync(path.join(outDir, 'icon.ico'), ico);
console.log(`icons written: ${path.join(outDir, 'icon.ico')} (${ico.length} bytes), icon.png (${png512.length} bytes)`);
