import {execFileSync} from 'node:child_process';
import {copyFileSync,mkdirSync,rmSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url)),dist=path.join(root,'web/dist');
mkdirSync(dist,{recursive:true});
execFileSync('cargo',['build','--locked','--release','--target','wasm32-wasip1','--manifest-path','rust/bindings/Cargo.toml'],{cwd:root,stdio:'inherit'});
copyFileSync(path.join(root,'rust/bindings/target/wasm32-wasip1/release/mcu_flash_core.wasm'),path.join(dist,'core.wasm'));
rmSync(path.join(dist,'wasm_exec.js'),{force:true});
mkdirSync(path.join(dist,'licenses'),{recursive:true});
rmSync(path.join(dist,'licenses/Go-LICENSE'),{force:true});
for(const name of ['PROVENANCE.md','LICENSE-stub-MIT','LICENSE-stub-APACHE','THIRD-PARTY-LICENSES.txt','RUST-LIBRARY-COPYRIGHT.html'])
    copyFileSync(path.join(root,'go/assets',name),path.join(dist,'licenses',name));

copyFileSync(path.join(root,'LICENSE'),path.join(dist,'licenses','LICENSE-CodeCraft'));
