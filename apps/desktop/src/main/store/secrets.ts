// 機密（API Key、HTTP 標頭）：safeStorage 加密後存在 secrets.bin（docs/08 §2、§5）
// 只有 Main 能用；畫面讀不回來，只知道「已設定 / 未設定」
// 用 Electron 的非同步版（2026-12-08，同步版已過時）；舊的同步版加密的資料一樣解得開（技術驗證 50）
import { isRecord, readJson } from './json-file.js';
import { writeJson } from '@projecta/shared/node';

/** Electron safeStorage 的介面（測試時換成假的） */
export interface Crypto {
  isAsyncEncryptionAvailable(): Promise<boolean>;
  encryptStringAsync(plain: string): Promise<Buffer>;
  decryptStringAsync(encrypted: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>;
}

interface LoadResult {
  /** 永久解不開、已經刪掉的機密名稱（08 §5） */
  cleared: string[];
  /** 暫時讀不到（加密功能不能用）：不刪，提示重新啟動 */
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
   * 再逐筆解密。永久解不開的刪掉；暫時讀不到的不刪；Electron 說金鑰換了的重新加密存回去。
   */
  async load(): Promise<LoadResult> {
    this.encrypted = readJson<Record<string, string>>(this.file, {}, isRecord);
    this.plain.clear();
    if (!(await this.crypto.isAsyncEncryptionAvailable())) {
      this._unavailable = true;
      return { cleared: [], unavailable: true };
    }
    this._unavailable = false;
    await this.crypto.encryptStringAsync('warm-up');
    const cleared: string[] = [];
    let changed = false;
    for (const [name, b64] of Object.entries(this.encrypted)) {
      try {
        const r = await this.crypto.decryptStringAsync(Buffer.from(b64, 'base64'));
        this.plain.set(name, r.result);
        if (r.shouldReEncrypt) {
          this.encrypted[name] = (await this.crypto.encryptStringAsync(r.result)).toString('base64');
          changed = true;
        }
      } catch {
        cleared.push(name);
        delete this.encrypted[name];
        changed = true;
      }
    }
    if (changed) writeJson(this.file, this.encrypted);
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

  async set(name: string, value: string): Promise<void> {
    if (!(await this.crypto.isAsyncEncryptionAvailable()))
      throw new Error('目前無法使用系統的加密功能，請重新啟動 App 再試');
    const b64 = (await this.crypto.encryptStringAsync(value)).toString('base64');
    this.encrypted[name] = b64;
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
