# Compresses Supertonic-3 vector_estimator.onnx and vocoder.onnx using weight-only compression
# (100% FP32 compute, zero ConvInteger/fp16 op-mismatch bugs):
#   mode=fp16 : stores >4KB float32 initializers as FLOAT16 + Cast(to=FLOAT) (~50% size, ~190 MB total)
#   mode=int8 : stores >4KB float32 initializers as per-channel INT8 + DequantizeLinear (~25% size, ~102 MB total)
import os
import shutil
import sys
import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SRC = os.path.join(ROOT, "a100 work", "crewmap-voice", "onnx_mixed")
STYLE = os.path.join(ROOT, "a100 work", "crewmap-voice", "styles", "friend_voice.json")
MODE = sys.argv[1] if len(sys.argv) > 1 else "hybrid"
DST = os.path.join(ROOT, ".cache", f"voice-{MODE}")

os.makedirs(DST, exist_ok=True)
for name in ("duration_predictor.onnx", "text_encoder.onnx", "tts.json", "unicode_indexer.json"):
    shutil.copy2(os.path.join(SRC, name), os.path.join(DST, name))
shutil.copy2(STYLE, os.path.join(DST, "friend_voice.json"))

def compress_weights(model, mode):
    graph = model.graph
    new_inits = []
    deq_nodes = []
    replaced = 0
    for init in graph.initializer:
        if init.data_type != TensorProto.FLOAT:
            new_inits.append(init)
            continue
        arr = numpy_helper.to_array(init)
        if arr.size < 1024 or arr.ndim < 2:
            new_inits.append(init)
            continue
        orig_name = init.name
        if mode == "fp16":
            q_name = orig_name + "__fp16"
            fp16_arr = np.clip(arr, -65504.0, 65504.0).astype(np.float16)
            new_inits.append(numpy_helper.from_array(fp16_arr, name=q_name))
            deq_nodes.append(helper.make_node("Cast", [q_name], [orig_name], name=orig_name + "__cast", to=TensorProto.FLOAT))
            replaced += 1
        elif mode == "int8":
            # Symmetric per-channel (axis=0) INT8 weight-only via DequantizeLinear (opset 13+ standard op).
            q_name = orig_name + "__i8"
            s_name = orig_name + "__scale"
            z_name = orig_name + "__zp"
            flat = arr.reshape(arr.shape[0], -1)
            max_abs = np.max(np.abs(flat), axis=1)
            scales = np.where(max_abs > 0, max_abs / 127.0, 1.0).astype(np.float32)
            reshape_dims = [arr.shape[0]] + [1] * (arr.ndim - 1)
            q_arr = np.clip(np.round(arr / scales.reshape(reshape_dims)), -127, 127).astype(np.int8)
            zp_arr = np.zeros(arr.shape[0], dtype=np.int8)
            new_inits.append(numpy_helper.from_array(q_arr, name=q_name))
            new_inits.append(numpy_helper.from_array(scales, name=s_name))
            new_inits.append(numpy_helper.from_array(zp_arr, name=z_name))
            deq_nodes.append(helper.make_node("DequantizeLinear", [q_name, s_name, z_name], [orig_name], name=orig_name + "__deq", axis=0))
            replaced += 1
        else:
            new_inits.append(init)
    del graph.initializer[:]
    graph.initializer.extend(new_inits)
    # Prepend dequant/cast nodes before all existing nodes
    existing = list(graph.node)
    del graph.node[:]
    graph.node.extend(deq_nodes)
    graph.node.extend(existing)
    return replaced

for name in ("vector_estimator.onnx", "vocoder.onnx"):
    src_path = os.path.join(SRC, name)
    dst_path = os.path.join(DST, name)
    model = onnx.load(src_path)
    # hybrid: vector_estimator stays FP16 (0.99914 corr; iterative ODE steps break at INT8),
    # vocoder drops to per-channel INT8 (0.98159 corr; saves 25.2 MB -> 166.2 MB total vs 319 MB Govori).
    eff_mode = ("fp16" if name == "vector_estimator.onnx" else "int8") if MODE == "hybrid" else MODE
    n = compress_weights(model, eff_mode)
    onnx.save(model, dst_path)
    print(f"[{MODE}/{eff_mode}] {name}: {os.path.getsize(src_path)/1e6:.1f} MB -> {os.path.getsize(dst_path)/1e6:.1f} MB ({n} weight tensors)")

total = sum(os.path.getsize(os.path.join(DST, f)) for f in os.listdir(DST))
print(f"[{MODE}] Total bundle: {total/1e6:.1f} MB ({DST})")
