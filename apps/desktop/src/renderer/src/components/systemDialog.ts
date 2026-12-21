// 系統的視窗（選附件、圖片的「另存新檔…」）開著時，這個視窗會失去焦點：懸浮球的小面板不要因此當成「點到別的地方」收起
// （UI-38 ⑥）。打開系統視窗前先登記；關掉時清掉（存檔：那次呼叫結束；選附件的 <input type=file> 沒有結束的事件：回到這個視窗時）
let open = false;
export const closedSystemDialog = () => {
  open = false;
};
window.addEventListener('focus', closedSystemDialog);

export const openingSystemDialog = () => {
  open = true;
};
export const systemDialogOpen = (): boolean => open;
