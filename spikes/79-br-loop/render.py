# 把請求 JSON 套進伺服器的樣板（spikes/13 的 gemma4_chat_template.jinja，2026-11-26 使用者提供），輸出模型收到的文字
# 用法：uv run --with jinja2 python spikes/79-br-loop/render.py <請求.json> <輸出.txt>
import json, pathlib, sys
from jinja2 import Environment
from jinja2.exceptions import TemplateError
tpl = pathlib.Path(__file__).parent.parent / "13-gemma-template" / "gemma4_chat_template.jinja"
src = tpl.read_text(encoding="utf-8").rstrip() + "\n{%- endif -%}\n"
def raise_exception(msg): raise TemplateError(msg)
env = Environment(trim_blocks=True, lstrip_blocks=True, extensions=["jinja2.ext.loopcontrols"])
env.globals["raise_exception"] = raise_exception
req = json.loads(pathlib.Path(sys.argv[1]).read_text(encoding="utf-8"))
for m in req["messages"]:
    for tc in m.get("tool_calls") or []:
        a = tc["function"].get("arguments")
        if isinstance(a, str): tc["function"]["arguments"] = json.loads(a) if a.strip() else {}
kw = req.get("chat_template_kwargs") or {}
out = env.from_string(src).render(messages=req["messages"], tools=req.get("tools"), add_generation_prompt=True, bos_token="", **kw)
pathlib.Path(sys.argv[2]).write_text(out, encoding="utf-8")
print(len(out), "chars")
