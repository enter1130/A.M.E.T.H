# 把 Mastra 真正送出的請求，套進使用者 SGLang 的 Gemma 4 樣板，看模型實際收到什麼
# 用法：uv run --with jinja2 python spikes/13-gemma-template/render.py
# 跟 HF / SGLang 套樣板的方式一樣：trim_blocks、lstrip_blocks、loopcontrols、raise_exception
import json
import pathlib
import sys

from jinja2 import Environment
from jinja2.exceptions import TemplateError

here = pathlib.Path(__file__).parent
src = (here / "gemma4_chat_template.jinja").read_text(encoding="utf-8")
# 使用者貼上的樣板最後少一個 {%- endif -%}（關 add_generation_prompt）；伺服器上的檔案能載入，應該是複製時漏掉
if src.count("{%- if add_generation_prompt -%}") and not src.rstrip().endswith("{%- endif -%}\n{%- endif -%}"):
    src = src.rstrip() + "\n{%- endif -%}\n"


def raise_exception(msg):
    raise TemplateError(msg)


env = Environment(trim_blocks=True, lstrip_blocks=True, extensions=["jinja2.ext.loopcontrols"])
env.globals["raise_exception"] = raise_exception
tpl = env.from_string(src)

mode = sys.argv[1] if len(sys.argv) > 1 else "parse-args"
for req_file in sorted((here / "captured").glob("*-request.json")):
    req = json.loads(req_file.read_text(encoding="utf-8"))
    msgs = json.loads(json.dumps(req["messages"]))
    if mode == "parse-args":
        # SGLang 在套樣板前把 tool_calls 的 arguments（JSON 字串）轉成物件；不轉的話樣板會丟錯
        for m in msgs:
            for tc in m.get("tool_calls") or []:
                a = tc["function"].get("arguments")
                if isinstance(a, str):
                    tc["function"]["arguments"] = json.loads(a) if a.strip() else {}
    try:
        out = tpl.render(messages=msgs, tools=req.get("tools"), add_generation_prompt=True, bos_token="<bos>")
    except TemplateError as e:
        out = f"!!! 樣板丟出錯誤：{e}"
    (here / "captured" / req_file.name.replace("-request.json", f"-prompt-{mode}.txt")).write_text(out, encoding="utf-8")
    print(req_file.name, len(out), "字")
