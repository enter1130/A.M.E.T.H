// MCP 工具產生的圖片（UI-20、10 §6.3）：回答最後面、點開那一步都用這個
// 1 張顯示大圖；2 張以上一排小縮圖，最多 4 張，其餘收成「還有 N 張」。點一下用系統的看圖程式開啟，右鍵同檔案標籤再多「另存新檔…」「複製圖片」
import { useState } from 'react';
import type { AttachmentInfo } from '@projecta/shared';
import { FileButton, IMAGE_ACTIONS } from './FileButton';

const SHOW_MAX = 4;

function ToolImage({ img }: { img: AttachmentInfo }) {
  return (
    <FileButton path={img.path ?? ''} name="圖片" className="pic" title="點一下開啟" actions={IMAGE_ACTIONS}>
      <img src={img.url} alt="工具產生的圖片" />
    </FileButton>
  );
}

export function ToolImages({ items }: { items: readonly AttachmentInfo[] }) {
  const [all, setAll] = useState(false);
  if (!items.length) return null;
  const shown = all ? items : items.slice(0, SHOW_MAX);
  return (
    <div className={'pics' + (items.length > 1 ? ' many' : '')}>
      {shown.map((img) => (
        <ToolImage key={img.url} img={img} />
      ))}
      {shown.length < items.length && (
        <button className="more" onClick={() => setAll(true)}>
          還有 {items.length - shown.length} 張
        </button>
      )}
    </div>
  );
}
