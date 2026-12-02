// 懸浮球角色（照 animations.html 定案的待機樣子：每 6 秒眨眼；happy 是「完成」的笑眼）
// 彩蛋造型開著時換成那個造型（09 §22）：身體、光環、髮飾由 ball/<造型> 提供，樣式在各自的 css 的 .hbot.<造型>
import { skinModule, useBallSkin } from '../ballSkin';

export function Bot({ happy = false }: { happy?: boolean }) {
  const skin = useBallSkin();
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
