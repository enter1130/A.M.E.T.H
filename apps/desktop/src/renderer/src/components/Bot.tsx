// 懸浮球角色（照 animations.html 定案的待機樣子：每 6 秒眨眼；happy 是「完成」的笑眼）
// 彩蛋「小愛」開著時換成小愛（09 §22）：身體、光環、髮飾由 ball/xiaoai 提供，樣式在 xiaoai.css 的 .hbot.xiaoai
import { useBallSkin, xiaoai } from '../ballSkin';

export function Bot({ happy = false }: { happy?: boolean }) {
  const skin = useBallSkin();
  const xa = skin === 'xiaoai' ? xiaoai : null;
  return (
    <div className={'hbot' + (happy ? ' happy' : '') + (xa ? ' xiaoai' : '')} aria-hidden="true">
      <div className="shadow" />
      <div className="body">
        {xa && <div dangerouslySetInnerHTML={{ __html: xa.bodyBack }} />}
        <div className="hl" />
        <div className="eyes">
          <i />
          <i />
        </div>
        <div className="hp">
          <i />
          <i />
        </div>
        {xa && <div dangerouslySetInnerHTML={{ __html: xa.face + xa.accessories }} />}
      </div>
    </div>
  );
}
