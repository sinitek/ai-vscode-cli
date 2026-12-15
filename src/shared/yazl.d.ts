declare module "yazl" {
  import { EventEmitter } from "node:events";
  import type { Readable } from "node:stream";

  export class ZipFile extends EventEmitter {
    readonly outputStream: Readable;
    addBuffer(buffer: Buffer, name: string): void;
    addReadStream(stream: Readable, name: string): void;
    end(): void;
  }
}
