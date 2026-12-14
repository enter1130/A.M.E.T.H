#!/bin/sh
# 技術驗證 74：依序跑「現在」和「只放原始檔」（一次一段對話，不並行）。專案根目錄執行：sh spikes/74-attachment-originals/run.sh
cfg=spikes/74-attachment-originals/vitest.config.ts
t=spikes/74-attachment-originals/measure.test.ts
d=spikes/74-attachment-originals/data
LABEL=現在 npx vitest run -c $cfg $t > $d/log-現在.txt 2>&1
SPIKE74=原始檔 LABEL=原始檔 npx vitest run -c $cfg $t > $d/log-原始檔.txt 2>&1
echo done
