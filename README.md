## 中文

这是 LexDays 照片贴纸的可选资源包。安装或更新插件请前往[正式版](https://github.com/Lynn-x/LexDays/releases/latest)。在 LexDays 的贴纸设置中按需下载资源即可。抠图在设备上完成，照片不会上传。

- 本地抠图模型（model.json、weights.bin）源自 [U²-Net 的 U2NETP](https://github.com/xuebinqin/U-2-Net) 和 [rembg 的 ONNX 版本](https://github.com/danielgatis/rembg/releases/tag/v0.0.0)。LexDays 将首个显著性输出转换为 TensorFlow.js GraphModel，权重以 float16 存储，未重新训练。采用 [Apache 2.0 许可](https://github.com/Lynn-x/LexDays/releases/download/downloads-v1/LICENSE-u2netp.txt)。
- 贴纸手写字体（lexdays-kai.woff2）来自 [霞鹜文楷 v1.530 常规体](https://github.com/lxgw/LxgwWenKai/releases/tag/v1.530)。选取部分字符，转换为 WOFF2，字体改名为 LexDays Kai，保留原字形。采用 [SIL OFL 1.1 许可](https://github.com/Lynn-x/LexDays/releases/download/downloads-v1/OFL-lxgw-wenkai.txt)。

## English

These optional downloads are for LexDays photo stickers. To install or update the plugin, use the [latest plugin release](https://github.com/Lynn-x/LexDays/releases/latest). Download the resources you want in the sticker settings. Cutouts are processed on your device. Photos stay on your device.

- The cutout model (model.json and weights.bin) comes from [U²-Net’s U2NETP](https://github.com/xuebinqin/U-2-Net) via [rembg’s ONNX distribution](https://github.com/danielgatis/rembg/releases/tag/v0.0.0). LexDays converts the first saliency output to TensorFlow.js GraphModel and stores the weights as float16 without retraining. Licensed under [Apache 2.0](https://github.com/Lynn-x/LexDays/releases/download/downloads-v1/LICENSE-u2netp.txt).
- The lettering font (lexdays-kai.woff2) is a subset of [LXGW WenKai v1.530 Regular](https://github.com/lxgw/LxgwWenKai/releases/tag/v1.530), converted to WOFF2 and renamed LexDays Kai. The original outlines are unchanged. Licensed under [SIL OFL 1.1](https://github.com/Lynn-x/LexDays/releases/download/downloads-v1/OFL-lxgw-wenkai.txt).

## SHA-256
```text
a55709042f98b33b42c9c6d73cf158570452116192e0ddbff64862a8baa1cadc  model.json
865280b6a02e529735eef673c97e00d573e0399ee17a4a9cb760f9ee1c92c21f  weights.bin
25ebe6ac0326f94bb64de966c3342a24a252636b69f35cc7e3eb61078c1e2daf  LICENSE-u2netp.txt
64422bc0fc55de8dd97e50db585d469e346725262aee6f5b51f4825a43f4d128  lexdays-kai.woff2
ef55a4a48de989df127ecae8ac520e957b41ac0d8a0a1c912068a848160b801c  OFL-lxgw-wenkai.txt
```
