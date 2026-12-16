# PhotoCraft 引擎 WASM 对照

固定上游 `47907b0986c3e9bd42342bee476d73658bae2ec9`，引擎版本 0.24.3。构建目录与 target 均在仓库外。依赖树见 `raw/photocraft-dependencies.txt`。入口只链接 engine，包含 engine-core、engine-paint、engine-vector 和文件格式依赖。普通依赖树中无 egui 应用。wrapper 只承载照片读入、引擎命令和单次烟测。

| 输入和图层 | JPEG 读入 ms | 128 px 画笔 ms | flatten ms | 最终线性内存 B |
|---|---:|---:|---:|---:|
|9504×6336，10 层|537.9|11.8|3,381.8|973,602,816|
|8192²，20 层|585.4|11.6|6,409.1|962,396,160|

输入均取自 Orion 缓存，以 Pillow 12.2 `quality=92` 生成 JPEG。每张图在独立 Node 进程打开，依次复制图层并编辑最上层。复制的未改动区域可共享；这些数字不能代表 20 张独立照片全部脏写的内存。每一步的线性内存与耗时见原始 JSON。浏览器原生路径的 rAF 呈现延迟与引擎命令耗时口径不同。

release 原始模块 **51,822,222 B**，wasm-bindgen 后 **49,970,494 B**，gzip -9 **16,891,477 B**（含 gzip 文件头）。第一次将 engine 作为外部 workspace 的 path 依赖时，未继承 hayro 的锁定补丁，craft-pdf 编译失败；把薄包装放入上游 crates 后，继承相同 Cargo.lock 和 patch 配置，首次 release 用时 6m56s，增加密集照片接口的增量编译 1m50s。开场到 64² JS 烟测约 18 分钟，约 23 分钟内已取得两档基准，提前满足 2h 调用检查点与 4h 停止条件。

建议 I1 继续使用浏览器分块管线。引擎首次下载和整图合并成本高，且需要将 PhotoCraft 自有文档、撤销历史、像素表面映射到已经冻结的账号持有与修订协议。wasm32 只有 4 GiB 线性寻址；20 张完全独立的 8192² RGBA8 平面本身已达 5 GiB。是否能用稀疏或按需外存覆盖照片工作集，需另有持久化与工作集证据。

## 重放

从上游下载冻结提交归档，在独立构建根解压，在其 `crates/i0-probe` 写入下面两个文件。使用上游固定 Rust 1.100.0、wasm32-unknown-unknown 和 wasm-bindgen-cli 0.2.130。保留上游 workspace 根的 patches。

```toml
[package]
name = "i0-probe"
version = "0.1.0"
edition = "2021"
[lib]
crate-type = ["cdylib"]
[dependencies]
photocraft-engine = { path = "../engine" }
serde_json = "1"
wasm-bindgen = "=0.2.130"
```

```rust
use serde_json::json;

#[no_mangle]
pub extern "C" fn stroke_and_flatten(edge: u32) -> u32 {
    let mut session = photocraft_engine::Session::new();
    let commands = [
        ("file.new", json!({"width":edge,"height":edge})),
        ("paint.stroke", json!({"points":[[2,10],[38,10]],"size":8,"color":"#ff0000"})),
        ("layer.flattenImage", json!({})),
    ];
    for (index, (name, args)) in commands.into_iter().enumerate() {
        if session.execute(name, args).is_err() { return index as u32 + 1 }
    }
    0
}

use std::cell::RefCell;
use wasm_bindgen::prelude::*;
thread_local! { static SESSION: RefCell<Option<photocraft_engine::Session>> = const { RefCell::new(None) }; }

#[wasm_bindgen]
pub fn open_photo(bytes: &[u8]) -> Result<(), JsValue> {
    let mut session = photocraft_engine::Session::new();
    photocraft_engine::file_cmds::open_bytes_as(&mut session, "orion.jpg", bytes, None, None)
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    SESSION.with(|slot| *slot.borrow_mut() = Some(session));
    Ok(())
}

#[wasm_bindgen]
pub fn command(name: &str, args: &str) -> Result<(), JsValue> {
    SESSION.with(|slot| {
        let mut state = slot.borrow_mut();
        let s = state.as_mut().ok_or_else(|| JsValue::from_str("no document"))?;
        let value = serde_json::from_str(args).map_err(|e| JsValue::from_str(&e.to_string()))?;
        s.execute(name, value).map_err(|e| JsValue::from_str(&e.to_string()))?;
        Ok(())
    })
}
```

```sh
export CARGO_TARGET_DIR=/tmp/photocraft-wasm-spike/target
cargo tree -p i0-probe --edges normal --target wasm32-unknown-unknown
cargo build -p i0-probe --release --target wasm32-unknown-unknown -j2
wasm-bindgen --target nodejs --out-dir dense "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/i0_probe.wasm"
wc -c dense/i0_probe_bg.wasm
gzip -c -9 dense/i0_probe_bg.wasm | wc -c
```

复制 `dense/i0_probe.js` 为同目录 `run.cjs`，在文件末尾追加以下测试驱动，以便读取该实例的真实线性内存。依次运行 `node dense/run.cjs /path/to/orion-9504.jpg 10` 和 `node dense/run.cjs /path/to/orion-8192.jpg 20`。

```js
const [file,count]=process.argv.slice(2);
const timing=(stage,fn)=>{
 const t=performance.now();
 try{fn();console.log(JSON.stringify({stage,ms:performance.now()-t,memory:wasm.memory.buffer.byteLength}));}
 catch(e){console.log(JSON.stringify({stage,error:String(e),memory:wasm.memory.buffer.byteLength}));throw e;}
};
timing('open',()=>module.exports.open_photo(require('fs').readFileSync(file)));
for(let i=1;i<+count;i++)timing('layer-'+i,()=>module.exports.command('layer.duplicate','{}'));
timing('brush',()=>module.exports.command('paint.stroke',JSON.stringify({points:[[256,512],[1024,512]],size:128,color:'#ed2244'})));
timing('flatten',()=>module.exports.command('layer.flattenImage','{}'));
```
