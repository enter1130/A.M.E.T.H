// 技術驗證 74 的測試資料（程式產生的假資料）：長合約（Word、PDF 同一份內容）
// 12 章、每章 10 條，共 120 條，每條約 500 字（全文約 6 萬字：超過訊息裡附的量，也超過讀文件一次讀的 3 萬字）
import fs from 'node:fs';
import path from 'node:path';

let seed = 20261210;
const rnd = (n: number) => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return Math.floor(seed / 65536) % n;
};
const pick = <T>(a: readonly T[]) => a[rnd(a.length)]!;

const CHAPTERS = [
  '總則', '服務範圍', '交付與驗收', '價金與付款', '保固', '維護與支援',
  '保密', '智慧財產權', '資料安全與個人資料保護', '責任限制', '契約終止', '其他約定',
];
const FILL = [
  '雙方應本誠信原則履行本契約之各項義務，並應配合對方合理之要求提供必要之協助。',
  '前項所稱之通知，應以書面為之，並送達本契約所載之地址或雙方另行約定之電子郵件信箱。',
  '本條所定之期間，如遇國定假日或主管機關公告停止上班之日，順延至次一工作日。',
  '乙方應指派具備相當專業能力之人員執行本契約，並應事先將人員名單提交甲方備查。',
  '甲方得隨時以書面要求乙方說明執行情形，乙方應於收到通知後五個工作日內回覆。',
  '雙方因本條所生之費用，除本契約另有約定外，由各自負擔，不得向他方請求。',
  '本條之約定於本契約終止或解除後，就已發生之權利義務仍繼續有效。',
  '乙方執行本條義務時，應遵守甲方之現場安全規定及相關法令，如有違反應自負其責。',
];

/** 有特定內容的條：題目的答案 */
export const SPECIAL: Record<number, string> = {
  87: '乙方應於每季結束後十五日內，將系統存取紀錄之稽核報告送交甲方資訊安全主管，報告應包含異常登入次數、權限變更清單及處理結果；稽核紀錄應保存至少七年。',
  12: '乙方未依約定期限完成交付者，每逾一日，應按契約總價千分之二計付違約金，最高以契約總價百分之十為限。',
  47: '保固期間內，乙方未於接獲通知後四十八小時內派員到場處理者，每逾一小時應給付新臺幣五千元之違約金。',
  88: '乙方違反本章資料保護義務致甲方受有損害者，除應負損害賠償責任外，並應給付新臺幣二百萬元之懲罰性違約金。',
  113: '任一方未依本條約定期間通知他方而逕行終止契約者，應給付他方相當於三個月服務費用之違約金。',
};
/** 第 9 章的重點：每一條各有一個主題，摘要要提到大部分 */
export const CH9_TOPICS = ['加密', '存取權限', '異地備份', '資安事件通報', '稽核報告', '違約金', '個資刪除', '滲透測試', '委外人員', '資料回傳'];
const CH9: Record<number, string> = {
  81: '乙方傳輸及儲存甲方資料時，應採用 AES-256 以上之加密機制。',
  82: '乙方應依最小權限原則設定存取權限，並每半年檢視一次。',
  83: '乙方應每日執行異地備份，備份資料應存放於距主機房三十公里以上之地點。',
  84: '發生資安事件時，乙方應於一小時內以電話通報甲方，並於二十四小時內提出書面報告。',
  85: '乙方應每年進行一次滲透測試，並將結果及改善計畫送交甲方。',
  86: '乙方之委外人員接觸甲方資料前，應簽署保密切結書。',
  89: '本契約終止後三十日內，乙方應刪除所有含個人資料之檔案，並出具刪除證明。',
  90: '本契約終止時，乙方應將甲方資料以甲方指定之格式回傳。',
};

const NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];
export const ARTICLES = 120;
export const PENALTY_ARTICLES = [12, 47, 88, 113];

export function contractMd(): string {
  const out = ['# 資訊系統委外服務契約', ''];
  for (let c = 0; c < 12; c++) {
    out.push(`## 第${NUM[c]}章 ${CHAPTERS[c]}`, '');
    for (let k = 1; k <= 10; k++) {
      const n = c * 10 + k;
      const head = SPECIAL[n] ?? CH9[n] ?? `本條規範${CHAPTERS[c]}之第 ${k} 項事項，雙方同意依下列方式辦理。`;
      const body = Array.from({ length: 12 }, () => pick(FILL)).join('');
      out.push(`第 ${n} 條　${head}${body}`, '');
    }
  }
  return out.join('\n');
}

/**
 * Word（officeparser 從 Markdown 轉）、PDF（make-pdf.cjs 用 Electron 印，要先跑）；已經有就不重做
 */
export async function makeContract(dir: string): Promise<{ docx: string; pdf: string }> {
  fs.mkdirSync(dir, { recursive: true });
  const md = path.join(dir, '契約.md');
  if (!fs.existsSync(md)) fs.writeFileSync(md, contractMd());
  const files = { docx: path.join(dir, '委外服務契約.docx'), pdf: path.join(dir, '委外服務契約.pdf') };
  if (!fs.existsSync(files.docx)) {
    const { convert } = await import('officeparser');
    fs.writeFileSync(files.docx, Buffer.from((await convert(md, 'docx')).value as unknown as Uint8Array));
  }
  if (!fs.existsSync(files.pdf)) throw new Error('先跑 make-pdf.cjs 產生 PDF');
  return files;
}
