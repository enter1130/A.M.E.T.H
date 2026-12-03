// 懸浮球角色（照 animations.html 定案的待機樣子：每 6 秒眨眼；happy 是「完成」的笑眼）
// 換了造型時換成那個造型（09 §22）：身體、光環、髮飾由造型包提供（ballSkin.ts），樣式在包的 style.css 的 .hbot.<造型>
import type { BallSkin } from '@projecta/shared';
import { skinModule, useBallSkin } from '../ballSkin';

/** show：畫指定的造型（設定頁的造型縮圖）；沒給就是目前用的 */
export function Bot({ happy = false, show }: { happy?: boolean; show?: BallSkin }) {
  const cur = useBallSkin();
  const skin = show ?? cur;
  const m = skin ? skinModule(skin) : null;
  return (
    <div className={'hbot' + (happy ? ' happy' : '') + (m ? ' ' + m.cls : '')} aria-hidden="true">
      <div className="shadow" />
      <div className="body">
        {m && <div dangerouslySetInnerHTML={{ __html: m.bodyBack }} />}
        <div className="hl" />
        <div className="eyes">
          <i />
          <i />
        </div>
        <div className="hp">
          <i />
          <i />
        </div>
        {m && <div dangerouslySetInnerHTML={{ __html: m.face + m.accessories }} />}
      </div>
      {m?.outside && <div dangerouslySetInnerHTML={{ __html: m.outside }} />}
    </div>
  );
}
