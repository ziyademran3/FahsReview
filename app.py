import os
import gradio as gr
import spaces
import uvicorn
from src.app import app as fastapi_app


@spaces.GPU
def _zero_gpu_ping(_: str = "") -> str:
    return "ok"


with gr.Blocks() as _hf_blocks:
    btn = gr.Button("Ping")
    out = gr.Textbox()
    btn.click(_zero_gpu_ping, inputs=out, outputs=out)


if __name__ == "__main__":
    # Register @spaces.GPU via Gradio's launch() on an internal port,
    # while serving the main FastAPI website on port 7860.
    _hf_blocks.launch(prevent_thread_lock=True, server_name="127.0.0.1", server_port=7861, quiet=True)
    uvicorn.run(fastapi_app, host="0.0.0.0", port=int(os.environ.get("PORT", "7860")))
