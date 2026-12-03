// 造型包的暗號（09 §22）：算出要寫進 pack.json 的 phrase（SHA-256，前面加 ameth-ball:；跟 @projecta/shared 的 ballPhraseHash 一樣）
// 用法（在 apps/desktop 底下）：npm run skin:hash -- "暗號"
// 原文不要寫進任何會進 git 的檔案
import { createHash } from 'node:crypto';
import process from 'node:process';

const phrase = process.argv.slice(2).join(' ').trim();
if (!phrase || phrase.length > 24) {
  process.stderr.write('用法：npm run skin:hash -- "暗號"（1～24 個字）\n');
  process.exit(1);
}
process.stdout.write(createHash('sha256').update('ameth-ball:' + phrase).digest('hex') + '\n');
