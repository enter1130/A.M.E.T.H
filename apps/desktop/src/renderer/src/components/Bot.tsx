// 懸浮球角色（照 animations.html 定案的待機樣子：每 6 秒眨眼；happy 是「完成」的笑眼）
export function Bot({ happy = false }: { happy?: boolean }) {
  return (
    <div className={'hbot' + (happy ? ' happy' : '')} aria-hidden="true">
      <div className="shadow" />
      <div className="body">
        <div className="hl" />
        <div className="eyes">
          <i />
          <i />
        </div>
        <div className="hp">
          <i />
          <i />
        </div>
      </div>
    </div>
  );
}
