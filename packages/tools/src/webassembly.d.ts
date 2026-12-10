// Node 本身有 WebAssembly，但 TypeScript 把它的型別放在 DOM 裡、@types/node 沒有；
// Agent 這邊的程式不載入 DOM 的型別，這裡只宣告用到的（table.ts：QuickJS 的固定大小記憶體）
declare global {
  namespace WebAssembly {
    class Memory {
      /** initial、maximum 的單位是頁（一頁 64 KiB） */
      constructor(descriptor: { initial: number; maximum?: number });
      readonly buffer: ArrayBuffer;
    }
  }
}
export {};
