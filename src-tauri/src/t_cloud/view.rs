//! A capability-free remote client inside the existing native window.
use serde_json::{Value,json};
use tauri::{Manager,LogicalPosition,LogicalSize,WebviewUrl,webview::{WebviewBuilder,NewWindowResponse}};
use super::{CloudState,api};

const BRIDGE:&str=include_str!("theme.js");
fn theme(value:&Value)->Result<Value,String>{
    let mut result=json!({});
    for key in ["bg","panel","surface","text","muted","primary","onPrimary","border"] {
        let color=value[key].as_str().ok_or("主题缺少颜色")?;
        if color.len()!=7 || !color.starts_with('#') || !color[1..].chars().all(|c|c.is_ascii_hexdigit()) {return Err("主题颜色无效".into());}
        result[key]=json!(color);
    }
    result["dark"]=json!(value["dark"].as_bool().unwrap_or(false));
    result["radius"]=json!(value["radius"].as_f64().unwrap_or(8.).clamp(0.,32.));
    result["lang"]=json!(if value["lang"]=="en" {"en"}else{"zh_Hans"});
    Ok(result)
}
fn route(value:&Value)->Result<&'static str,String>{
    match value.as_str().unwrap_or("photos") {
        "photos"=>Ok("/"),"people"=>Ok("/faces"),"search"=>Ok("/search"),
        "albums"=>Ok("/album/user"),"jobs"=>Ok("/jobs"),"settings"=>Ok("/settings"),
        "library"=>Ok("/library"),"admin"=>Ok("/admin"),"sharing"=>Ok("/sharing"),
        _=>Err("不支持的图库页面".into())
    }
}

#[tauri::command]
pub async fn cloud_view(app:tauri::AppHandle,state:tauri::State<'_,CloudState>,action:String,payload:Option<Value>)->Result<(),String>{
    // add_child dispatches to the UI thread and waits: this command must stay async.
    let _guard=state.view_lock.lock().map_err(|_|"图库窗口正在关闭")?;
    let data=payload.unwrap_or(json!({}));
    if action=="hide" || action=="close" {
        if let Some(view)=app.get_webview("fusion-cloud") {
            if action=="close" {view.close()}else{view.hide()}.map_err(|e|e.to_string())?;
        }
        return Ok(());
    }
    if action=="theme" {
        let colors=theme(&data)?;
        *state.theme.lock().map_err(|_|"主题状态不可用")?=colors.clone();
        if let Some(view)=app.get_webview("fusion-cloud") {
            view.eval(format!("window.__fusionApplyTheme?.({colors});")).map_err(|e|e.to_string())?;
        }
        return Ok(());
    }
    if !["show","resize","navigate","reload"].contains(&action.as_str()) {return Err("图库窗口操作无效".into());}
    let session=api::read_session(&app,&state)?;
    let window=app.get_window("main").ok_or("桌面窗口不可用")?;
    let base:tauri::Url=session.origin.parse().map_err(|_|"相册地址无效")?;
    let mut view=app.get_webview("fusion-cloud");
    if action=="show" && view.is_none() {
        let path=route(&data["route"])?;
        let url=base.join(path).map_err(|_|"相册页面无效")?;
        let allowed=base.origin();
        let colors=state.theme.lock().map_err(|_|"主题状态不可用")?.clone();
        let script=format!("{BRIDGE}\nwindow.__fusionApplyTheme({colors});");
        let handle=app.clone();
        let builder=WebviewBuilder::new("fusion-cloud",WebviewUrl::External(url))
            .initialization_script(script)
            .on_navigation(move |url|url.origin()==allowed)
            .on_new_window(|_,_|NewWindowResponse::Deny)
            .on_page_load(move |view,_|{
                let state=handle.state::<CloudState>();
                if let Ok(colors)=state.theme.lock() {
                    let _=view.eval(format!("window.__fusionApplyTheme?.({colors});"));
                }
            });
        view=Some(window.add_child(builder,LogicalPosition::new(0.,0.),LogicalSize::new(1.,1.)).map_err(|e|e.to_string())?);
    }
    let view=view.ok_or("请先打开智能图库")?;
    if action=="show" || action=="resize" {
        let bounds=&data["bounds"];
        let number=|key:&str|bounds[key].as_f64().filter(|n|n.is_finite()&&*n>=0.&&*n<=30_000.).ok_or("图库窗口尺寸无效");
        let scale=window.scale_factor().map_err(|e|e.to_string())?;
        let size=window.inner_size().map_err(|e|e.to_string())?.to_logical::<f64>(scale);
        // CSS pixels also include WebView page zoom. Convert to window DIPs;
        // system DPI alone would place the child incorrectly after Ctrl+plus.
        let zoom=bounds["dpr"].as_f64().filter(|n|n.is_finite()&&*n>0.&&*n<=16.).unwrap_or(scale)/scale;
        let x=(number("x")?*zoom).min(size.width);let y=(number("y")?*zoom).min(size.height);
        let width=(number("width")?*zoom).min(size.width-x);let height=(number("height")?*zoom).min(size.height-y);
        if width<1. || height<1. {view.hide().map_err(|e|e.to_string())?;return Ok(());}
        view.set_position(LogicalPosition::new(x,y)).map_err(|e|e.to_string())?;
        view.set_size(LogicalSize::new(width,height)).map_err(|e|e.to_string())?;
        if action=="show" {view.show().map_err(|e|e.to_string())?;}
    } else if action=="navigate" {
        view.navigate(base.join(route(&data["route"])?).map_err(|_|"相册页面无效")?).map_err(|e|e.to_string())?;
    } else if action=="reload" {view.reload().map_err(|e|e.to_string())?;}
    Ok(())
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]fn no_arbitrary_routes_or_script_colors(){
        assert!(route(&json!("https://example.com")).is_err());
        assert!(theme(&json!({"bg":"red;alert(1)"})).is_err());
    }
}
