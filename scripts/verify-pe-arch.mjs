// 校验 Windows PE 可执行文件的架构（x64=0x8664 / arm64=0xAA64）
// 用法：node scripts/verify-pe-arch.mjs <exe 路径> <x64|arm64>
import { readFileSync } from 'node:fs';

const [file, expected] = process.argv.slice(2);
const EXPECTED = { x64: 0x8664, arm64: 0xaa64 };

if (!file || !expected || !(expected in EXPECTED)) {
  console.error('用法：node scripts/verify-pe-arch.mjs <exe 路径> <x64|arm64>');
  process.exit(2);
}

const buffer = readFileSync(file);
if (buffer.length < 0x40 || buffer.toString('ascii', 0, 2) !== 'MZ') {
  console.error(`不是有效的 PE 文件：${file}`);
  process.exit(1);
}
const peOffset = buffer.readUInt32LE(0x3c);
if (peOffset + 6 > buffer.length || buffer.toString('ascii', peOffset, peOffset + 4) !== 'PE\0\0') {
  console.error(`缺少 PE 头：${file}`);
  process.exit(1);
}
const machine = buffer.readUInt16LE(peOffset + 4);
const actual = machine === 0x8664 ? 'x64' : machine === 0xaa64 ? 'arm64' : machine === 0x14c ? 'x86' : `0x${machine.toString(16)}`;
if (actual !== expected) {
  console.error(`架构不匹配：${file} 期望 ${expected}，实际 ${actual}`);
  process.exit(1);
}
console.log(`OK ${file}: PE machine = ${actual}`);
