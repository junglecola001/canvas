declare module 'bmp-js' {
  export interface BmpDecoded {
    width: number;
    height: number;
    data: Buffer;
  }
  export function decode(buffer: Buffer | Uint8Array): BmpDecoded;
  const bmp: { decode: typeof decode };
  export default bmp;
}
