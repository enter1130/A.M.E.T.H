---
name: quote-calc
description: "使用者要算報價單的小計、稅額、總金額時使用"
metadata: {"displayName":"報價單計算","fields":[{"label":"品項和金額","type":"multiline","required":true},{"label":"稅率","type":"select","required":true,"options":["5%","0%（免稅）"]},{"label":"報價日期","type":"date","required":false}]}
---

# 報價單計算

1. 列出每個品項和金額，算出小計。
2. 照使用者選的稅率算稅額，四捨五入到整數。
3. 總金額 ＝ 小計 ＋ 稅額，用 NT$ 表示，千分位加逗號。
4. 有報價日期的話，最後加一行「報價日期：…，有效期限 30 天」。
