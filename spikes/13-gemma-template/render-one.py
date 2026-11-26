# 把一個請求 JSON 套進樣板，輸出模型收到的完整文字（arguments 先轉成物件，跟 SGLang 一樣）
# 用法：uv run --with jinja2 python render-one.py <請求.json> <輸出.txt>
import json, pathlib, sys
from jinja2 import Environment
from jinja2.exceptions import TemplateError
here = pathlib.Path(__file__).parent
src = (here / "gemma4_chat_template.jinja").read_text(encoding="utf-8").rstrip() + "\n{%- endif -%}\n"
def raise_exception(msg): raise TemplateError(msg)
env = Environment(trim_blocks=True, lstrip_blocks=True, extensions=["jinja2.ext.loopcontrols"])
env.globals["raise_exception"] = raise_exception
req = json.loads(pathlib.Path(sys.argv[1]).read_text(encoding="utf-8"))
for m in req["messages"]:
    for tc in m.get("tool_calls") or []:
        a = tc["function"].get("arguments")
        if isinstance(a, str): tc["function"]["arguments"] = json.loads(a) if a.strip() else {}
out = env.from_string(src).render(messages=req["messages"], tools=req.get("tools"), add_generation_prompt=True, bos_token="")
pathlib.Path(sys.argv[2]).write_text(out, encoding="utf-8")
print(len(out), "字；結尾：", repr(out[-80:]))
