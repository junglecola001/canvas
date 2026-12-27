import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import bmp from 'bmp-js';
import sharp, { type Metadata, type Sharp } from 'sharp';

export const MAX_ASSET_BYTES = 64 * 1024 * 1024;
export const MAX_IMAGE_PIXELS = 64_000_000;
export const MAX_IMAGE_SIDE = 12_000;
export const MAX_THUMB_INPUT_PIXELS = MAX_IMAGE_PIXELS;

export interface ImageFormatInfo {
  format: 'jpeg' | 'png' | 'webp' | 'gif' | 'tiff';
  mime: string;
  ext: string;
  isLossyUploadable: boolean;
}

export const FORMAT_INFO: Record<ImageFormatInfo['format'], ImageFormatInfo> = {
  jpeg: { format: 'jpeg', mime: 'image/jpeg', ext: 'jpg', isLossyUploadable: true },
  png: { format: 'png', mime: 'image/png', ext: 'png', isLossyUploadable: true },
  webp: { format: 'webp', mime: 'image/webp', ext: 'webp', isLossyUploadable: true },
  gif: { format: 'gif', mime: 'image/gif', ext: 'gif', isLossyUploadable: false },
  tiff: { format: 'tiff', mime: 'image/tiff', ext: 'tif', isLossyUploadable: false }
};

export const SUPPORTED_IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp', '.bmp', '.gif', '.tif', '.tiff'] as const;

export function isSupportedImageFileName(name: string): boolean {
  return (SUPPORTED_IMAGE_EXTENSIONS as readonly string[]).includes(extname(name).toLowerCase());
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export class ImageCodecError extends Error {
  readonly reason: 'unsupported' | 'too_large' | 'decode_failed' | 'empty';
  constructor(reason: ImageCodecError['reason'], message: string) {
    super(message);
    this.name = 'ImageCodecError';
    this.reason = reason;
  }
}

function isBmp(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d; // "BM"
}

/** 解析 BMP 头中的宽高与位深（不完整解码）。 */
export function parseBmpHeader(bytes: Uint8Array): { width: number; height: number; bitDepth: number } | null {
  if (!isBmp(bytes) || bytes.length < 30) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getInt32(18, true);
  const rawHeight = view.getInt32(22, true);
  const bitDepth = view.getUint16(28, true);
  if (width <= 0 || rawHeight === 0) return null;
  return { width, height: Math.abs(rawHeight), bitDepth };
}

/** 将 BMP 解码为 RGBA 原始像素。 */
export function decodeBmpToRgba(bytes: Uint8Array): { width: number; height: number; data: Buffer } {
  const decoded = bmp.decode(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  return { width: decoded.width, height: decoded.height, data: decoded.data };
}

/** 根据图片字节与（可选）原文件名推断 MIME。 */
export function guessMimeFromName(name: string): string | null {
  const ext = extname(name).toLowerCase();
  const found = SUPPORTED_IMAGE_EXTENSIONS.find((item) => item === ext);
  if (!found) return null;
  if (found === '.jpg' || found === '.jpeg') return 'image/jpeg';
  if (found === '.tif' || found === '.tiff') return 'image/tiff';
  return `image/${found.slice(1)}`;
}

/**
 * 解码为 sharp 实例（BMP 通过 bmp-js 转成 RGBA 原始像素再交给 sharp）。
 */
export async function openImageForSharp(bytes: Uint8Array, opts?: { autoOrient?: boolean }): Promise<Sharp> {
  if (bytes.length === 0) throw new ImageCodecError('empty', '图片内容为空');
  if (isBmp(bytes)) {
    let rgba: { width: number; height: number; data: Buffer };
    try {
      rgba = decodeBmpToRgba(bytes);
    } catch {
      throw new ImageCodecError('decode_failed', 'BMP 图片解码失败');
    }
    if (rgba.width * rgba.height > MAX_IMAGE_PIXELS) {
      throw new ImageCodecError('too_large', '图片像素数超过上限');
    }
    const instance = sharp(rgba.data, { raw: { width: rgba.width, height: rgba.height, channels: 4 }, limitInputPixels: MAX_IMAGE_PIXELS });
    return instance;
  }
  const instance = sharp(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), {
    limitInputPixels: MAX_IMAGE_PIXELS,
    animated: false
  });
  return opts?.autoOrient === false ? instance : instance.rotate();
}

export interface NormalizedImage {
  format: ImageFormatInfo['format'];
  mime: string;
  ext: string;
  width: number;
  height: number;
  /** 需要入库的最终字节（BMP 会被转成 PNG；其余保持原样）。 */
  bytes: Buffer;
  convertedFrom?: 'bmp';
}

/**
 * 校验图片、识别格式与（按 EXIF 方向修正后的）尺寸。
 * 仅接受 JPEG/PNG/WebP/GIF/TIFF/BMP；BMP 会转码成 PNG 入库；拒绝 SVG 等矢量格式。
 */
export async function normalizeImageBytes(
  input: Uint8Array,
  opts?: { maxBytes?: number; maxSide?: number; maxPixels?: number }
): Promise<NormalizedImage> {
  const maxBytes = opts?.maxBytes ?? MAX_ASSET_BYTES;
  const maxSide = opts?.maxSide ?? MAX_IMAGE_SIDE;
  const maxPixels = opts?.maxPixels ?? MAX_IMAGE_PIXELS;
  if (input.length === 0) throw new ImageCodecError('empty', '图片内容为空');
  if (input.length > maxBytes) throw new ImageCodecError('too_large', '图片文件超过大小上限');

  if (isBmp(input)) {
    const header = parseBmpHeader(input);
    if (!header) throw new ImageCodecError('decode_failed', 'BMP 文件头无效');
    if (header.width > maxSide || header.height > maxSide || header.width * header.height > maxPixels) {
      throw new ImageCodecError('too_large', '图片尺寸超过上限');
    }
    let rgba: { width: number; height: number; data: Buffer };
    try {
      rgba = decodeBmpToRgba(input);
    } catch {
      throw new ImageCodecError('decode_failed', 'BMP 图片解码失败');
    }
    // 转成 PNG 入库（保留透明通道）
    let pngBytes: Buffer;
    try {
      pngBytes = await sharp(rgba.data, { raw: { width: rgba.width, height: rgba.height, channels: 4 }, limitInputPixels: maxPixels })
        .png({ compressionLevel: 6 })
        .toBuffer();
    } catch {
      throw new ImageCodecError('decode_failed', 'BMP 转码失败');
    }
    return { format: 'png', mime: 'image/png', ext: 'png', width: rgba.width, height: rgba.height, bytes: pngBytes, convertedFrom: 'bmp' };
  }

  let meta: Metadata;
  try {
    meta = await sharp(Buffer.from(input.buffer, input.byteOffset, input.byteLength), {
      limitInputPixels: maxPixels,
      animated: false
    }).metadata();
  } catch (error) {
    const message = error instanceof Error ? error.message.toLowerCase() : '';
    if (message.includes('pixel limit') || message.includes('limit')) {
      throw new ImageCodecError('too_large', '图片像素数超过上限');
    }
    throw new ImageCodecError('decode_failed', '无法识别的图片格式或文件已损坏');
  }
  const format = meta.format as ImageFormatInfo['format'] | undefined;
  if (!format || !(format in FORMAT_INFO)) {
    throw new ImageCodecError('unsupported', '仅支持 JPEG、PNG、WebP、GIF、TIFF 与 BMP 图片');
  }
  const info = FORMAT_INFO[format];
  const orientation = meta.orientation ?? 1;
  let width = meta.width ?? 0;
  let height = meta.height ?? 0;
  if (orientation >= 5 && orientation <= 8) {
    [width, height] = [height, width];
  }
  if (!width || !height) throw new ImageCodecError('decode_failed', '无法读取图片尺寸');
  if (width > maxSide || height > maxSide || width * height > maxPixels) {
    throw new ImageCodecError('too_large', '图片尺寸超过上限');
  }
  return { format, mime: info.mime, ext: info.ext, width, height, bytes: Buffer.from(input) };
}

export interface ProbeResult {
  status: 'ok' | 'too_large' | 'decode_failed';
  width: number | null;
  height: number | null;
  format: string | null;
  reason: string | null;
}

/** 只读文件头探测文件夹图片（不整图解码），供索引与监听使用。 */
export async function probeImageFile(filePath: string, opts?: { maxFileBytes?: number; maxSide?: number; maxPixels?: number }): Promise<ProbeResult> {
  const maxBytes = opts?.maxFileBytes ?? MAX_ASSET_BYTES;
  const maxSide = opts?.maxSide ?? MAX_IMAGE_SIDE;
  const maxPixels = opts?.maxPixels ?? MAX_IMAGE_PIXELS;
  const { stat } = await import('node:fs/promises');
  const size = (await stat(filePath)).size;
  if (size > maxBytes) {
    return { status: 'too_large', width: null, height: null, format: null, reason: `文件超过 ${Math.round(maxBytes / 1024 / 1024)} MiB，不处理` };
  }
  const ext = extname(filePath).toLowerCase();
  if (ext === '.bmp') {
    try {
      const handle = await readFile(filePath);
      const header = parseBmpHeader(handle);
      if (!header) return { status: 'decode_failed', width: null, height: null, format: 'bmp', reason: 'BMP 文件头无效' };
      if (header.width > maxSide || header.height > maxSide || header.width * header.height > maxPixels) {
        return { status: 'too_large', width: null, height: null, format: 'bmp', reason: '图片尺寸超过上限，不处理' };
      }
      return { status: 'ok', width: header.width, height: header.height, format: 'bmp', reason: null };
    } catch {
      return { status: 'decode_failed', width: null, height: null, format: 'bmp', reason: 'BMP 读取失败' };
    }
  }
  try {
    const meta = await sharp(filePath, { limitInputPixels: maxPixels, animated: false, failOn: 'error' }).metadata();
    const format = meta.format as ImageFormatInfo['format'] | undefined;
    if (!format || !(format in FORMAT_INFO)) {
      return { status: 'decode_failed', width: null, height: null, format: null, reason: '不支持的图片编码' };
    }
    let width = meta.width ?? 0;
    let height = meta.height ?? 0;
    const orientation = meta.orientation ?? 1;
    if (orientation >= 5 && orientation <= 8) [width, height] = [height, width];
    if (!width || !height) return { status: 'decode_failed', width: null, height: null, format, reason: '无法读取图片尺寸' };
    if (width > maxSide || height > maxSide || width * height > maxPixels) {
      return { status: 'too_large', width: null, height: null, format, reason: '图片尺寸超过上限，不处理' };
    }
    return { status: 'ok', width, height, format, reason: null };
  } catch (error) {
    const message = error instanceof Error ? error.message.toLowerCase() : '';
    if (message.includes('limit') || message.includes('too large')) {
      return { status: 'too_large', width: null, height: null, format: null, reason: '图片尺寸超过上限，不处理' };
    }
    return { status: 'decode_failed', width: null, height: null, format: null, reason: '解码失败，已跳过' };
  }
}

/** 生成缩略图 JPEG（自动按 EXIF 方向旋转；透明区域铺白底）。 */
export async function createThumbnailJPEG(bytes: Uint8Array, size = 256): Promise<Buffer> {
  const image = await openImageForSharp(bytes, { autoOrient: true });
  return image
    .resize(size, size, { fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 78 })
    .toBuffer();
}

/** 完整解码校验（用于确认监听到的文件不是半成品/损坏文件）。 */
export async function verifyDecodable(bytes: Uint8Array): Promise<boolean> {
  try {
    const image = await openImageForSharp(bytes, { autoOrient: true });
    await image.resize(512, 512, { fit: 'inside', withoutEnlargement: true }).raw().toBuffer();
    return true;
  } catch {
    return false;
  }
}

/** 把任意受支持图片转成 PNG（保留透明通道并应用 EXIF 方向）。 */
export async function convertToPng(bytes: Uint8Array): Promise<{ bytes: Buffer; width: number; height: number }> {
  const image = await openImageForSharp(bytes, { autoOrient: true });
  const { data, info } = await image.png({ compressionLevel: 6 }).toBuffer({ resolveWithObject: true });
  return { bytes: data, width: info.width, height: info.height };
}

/**
 * 把图片字节编码为目标扩展名对应的格式（用于 PhotoCraft 写回用户源文件时保持原扩展名）。
 * 如果字节本身已经是目标格式，直接原样返回，避免不必要的重编码与画质损失。
 */
export async function convertImageToExtension(bytes: Uint8Array, ext: string): Promise<Buffer> {
  const normalized = ext.toLowerCase().replace(/^\./, '');
  const buf = Buffer.from(bytes);
  if (normalized === 'png' && buf.length >= 8 && buf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return buf;
  if ((normalized === 'jpg' || normalized === 'jpeg') && buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xd8) return buf;
  if (normalized === 'webp' && buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return buf;
  if (normalized === 'gif' && buf.length >= 6 && buf.subarray(0, 3).toString('ascii') === 'GIF') return buf;
  const image = await openImageForSharp(buf, { autoOrient: true });
  if (normalized === 'jpg' || normalized === 'jpeg') return image.jpeg({ quality: 92 }).toBuffer();
  if (normalized === 'webp') return image.webp({ quality: 90 }).toBuffer();
  return image.png({ compressionLevel: 6 }).toBuffer();
}
