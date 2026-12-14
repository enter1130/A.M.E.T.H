// 印出模型實際讀到的計算說明（Mastra 產生的），存到 data/（不進版本控制）
import fs from 'node:fs';
import { it } from 'vitest';
import { codeModeInstructions } from '@projecta/tools';

it('印出計算的說明', async () => {
  fs.mkdirSync('spikes/73-code-quality/data', { recursive: true });
  const s = await codeModeInstructions();
  fs.writeFileSync('spikes/73-code-quality/data/instructions.txt', s);
  console.log('字數', s.length);
});
