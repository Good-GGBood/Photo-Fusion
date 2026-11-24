"""Build a tiny current-source route adapter in the existing desktop Cargo target."""
from pathlib import Path
import json,os,subprocess
ROOT=Path(__file__).resolve().parents[1]
work=ROOT/'work/phase7/catalog-contract';(work/'src').mkdir(parents=True,exist_ok=True)
(work/'Cargo.toml').write_text('[package]\nname="phase7-catalog-contract"\nversion="0.1.0"\nedition="2021"\n[dependencies]\nserde_json="1"\n',encoding='utf-8')
source=''
for module in ['sharing_contract','catalog_contract']:
    source+='#[path='+json.dumps(str(ROOT/'src-tauri/src/t_cloud'/(module+'.rs')).replace('\\','/'))+'] mod '+module+';\n'
source+='''use std::io::Read;
fn main(){let mut input=String::new();std::io::stdin().read_to_string(&mut input).unwrap();let q:serde_json::Value=serde_json::from_str(&input).unwrap();let result=catalog_contract::request(q["action"].as_str().unwrap(),&q["payload"],q["user"].as_i64().unwrap()).unwrap();println!("{}",serde_json::to_string(&result).unwrap());}
'''
(work/'src/main.rs').write_text(source,encoding='utf-8')
target=Path(os.environ.get('CARGO_TARGET_DIR',ROOT/'work/desktop-target')).resolve()
assert target.is_relative_to(ROOT.resolve()),'Use an existing target inside this checkout'
subprocess.run(['cargo','build','--manifest-path',str(work/'Cargo.toml'),'--target-dir',str(target),'--offline','-j','1'],cwd=ROOT,check=True)
print(target/'debug'/('phase7-catalog-contract.exe' if os.name=='nt' else 'phase7-catalog-contract'))
