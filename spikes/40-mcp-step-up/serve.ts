// 技術驗證 40：把假的機密 MCP 伺服器跑起來，給使用者在 dev 模式手動測「需要驗證身分」的卡（UI-14）
// 只聽 127.0.0.1、不連外。執行（專案根目錄）：node spikes/40-mcp-step-up/serve.ts [過期秒數，預設 30]
import { startFakeStepUp } from './fake-step-up.ts';

const sec = Number(process.argv[2] ?? 30) || 30;
const fake = await startFakeStepUp({ secretLifeMs: sec * 1000, port: 39540, interactive: true });
console.log(`假的機密 MCP 伺服器（HR）已啟動，登入 ${sec} 秒後過期`);
console.log(`  網址：${fake.secretUrl}`);
console.log(`  用戶端 ID：${fake.clientId}`);
console.log('按 Ctrl+C 結束');
