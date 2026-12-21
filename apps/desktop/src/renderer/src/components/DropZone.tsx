// 拖檔案到對話區（10 §6.4）：虛線框從迴紋針展開到整個區域，放開後縮回迴紋針、收進附件球。
// 收哪些檔案、不支援的怎麼說由 ChatBox 的 addFiles 決定（跟拖到懸浮球上同一套，UI-38 ③）。
// 小面板沒有（2026-12-21 使用者決定）：從檔案總管拖檔案時小面板一失去焦點就收起，拖到球上就好
import { useRef, useState, type CSSProperties, type DragEvent, type RefObject } from 'react';
import { IcClip } from './icons';
import { MS, reducedMotion } from '../page';

export function useDropZone(b: {
  noLlm: boolean;
  attRef: RefObject<HTMLButtonElement | null>;
  addFiles: (list: File[]) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const [origin, setOrigin] = useState({ x: 24, y: 0 });
  const depth = useRef(0);
  const ref = useRef<HTMLDivElement>(null);
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files');
  /** 虛線框的圓心放在迴紋針上 */
  const placeOrigin = () => {
    const d = ref.current?.getBoundingClientRect();
    const a = b.attRef.current?.getBoundingClientRect();
    if (d && a) setOrigin({ x: a.left + a.width / 2 - d.left, y: a.top + a.height / 2 - d.top });
  };
  // 沒設定 LLM 不收（輸入欄也不能用）
  const handlers = {
    onDragEnter: (e: DragEvent) => {
      if (!hasFiles(e) || b.noLlm) return;
      e.preventDefault();
      if (depth.current++ === 0) placeOrigin();
      setDragging(true);
    },
    onDragOver: (e: DragEvent) => {
      // 一律接住（不然 Chromium 會直接打開那個檔案）；不收時游標顯示禁止
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (b.noLlm) e.dataTransfer.dropEffect = 'none';
    },
    onDragLeave: () => {
      if (--depth.current <= 0) {
        depth.current = 0;
        setDragging(false);
      }
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      depth.current = 0;
      setDragging(false);
      if (b.noLlm || !e.dataTransfer.files.length) return;
      // 等虛線框縮回迴紋針再收進去，數字才跳出來
      const list = Array.from(e.dataTransfer.files);
      setTimeout(() => b.addFiles(list), reducedMotion() ? 0 : MS.dropZone);
    },
  };
  const el = (
    <div
      ref={ref}
      className={'drop' + (dragging ? ' on' : '')}
      style={{ '--ox': `${origin.x}px`, '--oy': `${origin.y}px` } as CSSProperties}
    >
      <div>
        <IcClip />
        放開以加入附件
      </div>
    </div>
  );
  return { handlers, el };
}
