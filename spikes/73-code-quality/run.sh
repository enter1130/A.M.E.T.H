#!/bin/sh
# 技術驗證 73：依序跑新題目的基準、甲、乙（一次一段對話，不並行）。專案根目錄執行：sh spikes/73-code-quality/run.sh
cfg=spikes/73-code-quality/vitest.config.ts
t=spikes/73-code-quality/measure.test.ts
d=spikes/73-code-quality/data
TIMES=2 LABEL=基準2 ONLY=F,K npx vitest run -c $cfg $t > $d/log-基準2.txt 2>&1
TIMES=2 SPIKE73=甲 LABEL=甲 ONLY=M,G,F,K npx vitest run -c $cfg $t > $d/log-甲.txt 2>&1
TIMES=2 SPIKE73=乙 LABEL=乙 ONLY=M,G,F,K npx vitest run -c $cfg $t > $d/log-乙.txt 2>&1
echo done
