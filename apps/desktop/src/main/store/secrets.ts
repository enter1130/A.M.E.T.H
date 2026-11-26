// 機密（API Key、HTTP 標頭）：safeStorage 加密後存在 secrets.bin（docs/08 §2、§5）
// 只有 Main 能用；畫面讀不回來，只知道「已設定 / 未設定」
import { readJson, writeJson } from './json-file.js';

/** Electron safeStorage 的介面（測試時換成假的） */
export interface Crypto {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export interface LoadResult {
  /** 永久解不開、已經刪掉的機密名稱（08 §5） */
  cleared: string[];
  /** 暫時讀不到（isEncryptionAvailable 是 false）：不刪，提示重新啟動 */
  unavailable: boolean;
}

export class SecretStore {
  private encrypted: Record<string, string> = {};
  private plain = new Map<string, string>();
  private _unavailable = false;

  constructor(
    private readonly file: string,
    private readonly crypto: Crypto,
  ) {}

  /**
   * 啟動時呼叫：先暖機（加密一次假資料，讓金鑰在使用者輸入 Key 之前就產生並存好，08 §5），
   * 再逐筆解密。永久解不開的刪掉；暫時讀不到的不刪。
   */
  load(): LoadResult {
    this.encrypted = readJson<Record<string, string>>(this.file, {});
    this.plain.clear();
    if (!this.crypto.isEncryptionAvailable()) {
      this._unavailable = true;
      return { cleared: [], unavailable: true };
    }
    this._unavailable = false;
    this.crypto.encryptString('warm-up');
    const cleared: string[] = [];
    for (const [name, b64] of Object.entries(this.encrypted)) {
      try {
        this.plain.set(name, this.crypto.decryptString(Buffer.from(b64, 'base64')));
      } catch {
        cleared.push(name);
        delete this.encrypted[name];
      }
    }
    if (cleared.length) writeJson(this.file, this.encrypted);
    return { cleared, unavailable: false };
  }

  get unavailable(): boolean {
    return this._unavailable;
  }

  has(name: string): boolean {
    return this.plain.has(name) || (this._unavailable && name in this.encrypted);
  }

  get(name: string): string | undefined {
    return this.plain.get(name);
  }

  set(name: string, value: string): void {
    if (!this.crypto.isEncryptionAvailable()) throw new Error('目前無法使用系統的加密功能，請重新啟動 App 再試');
    this.encrypted[name] = this.crypto.encryptString(value).toString('base64');
    this.plain.set(name, value);
    writeJson(this.file, this.encrypted);
  }

  delete(name: string): void {
    if (!(name in this.encrypted) && !this.plain.has(name)) return;
    delete this.encrypted[name];
    this.plain.delete(name);
    writeJson(this.file, this.encrypted);
  }

  /** 名稱開頭是 prefix 的全部刪掉（刪除提供者時） */
  deletePrefix(prefix: string): void {
    for (const n of Object.keys(this.encrypted)) if (n.startsWith(prefix)) this.delete(n);
  }
}
