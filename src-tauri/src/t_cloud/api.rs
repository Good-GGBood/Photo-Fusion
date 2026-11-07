//! Contracts follow the pinned MIT LibrePhotos packages/api-client endpoints.
use base64::Engine;
use reqwest::{Client, Method};
use serde_json::{Value, json};
use tauri::{Manager, webview::Cookie};
use super::{CloudState, Session};
use super::identity::claims;

pub(crate) fn origin() -> Result<String, String> {
    Ok(crate::t_mobile::origin(&crate::t_mobile::config()?, 8000))
}

fn response_error(status: u16, body: &Value) -> String {
    if status == 401 { return "登录未通过或会话已过期，请检查账号和密码。新服务请先创建账号。".into(); }
    let details: Vec<_> = body["errors"].as_array().into_iter().flatten()
        .filter_map(|error| error["message"].as_str()).take(3).collect();
    let message = if details.is_empty() {
        body["detail"].as_str().or_else(|| body["message"].as_str()).unwrap_or("") .to_owned()
    } else { details.join("；") };
    // Server diagnostics can contain local paths; never echo a request payload/token.
    if message.is_empty() { format!("相册服务返回 HTTP {status}，请检查服务状态和账号权限。") }
    else { format!("相册服务 HTTP {status}：{}", message.chars().take(600).collect::<String>()) }
}

pub(crate) async fn http(base: &str, method: Method, path: &str, body: Option<&Value>, access: &str) -> Result<Value, (u16, String)> {
    let client = Client::builder().redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(25)).build().map_err(|_| (0,"无法初始化相册连接".into()))?;
    let mut request = client.request(method, format!("{base}/api/{path}"));
    if origin().ok().as_deref()==Some(base) {
        if let Some(secret)=super::host::secret(){request=request.header("X-Photo-Fusion-Desktop",secret);}
    }
    if !access.is_empty() { request = request.bearer_auth(access); }
    if let Some(body) = body {
        request = request.header("Content-Type", "application/json")
            .body(serde_json::to_vec(body).map_err(|_| (0,"请求内容无效".into()))?);
    }
    let mut response = request.send().await.map_err(|_| (0,"无法连接相册服务，请先启动服务并等待就绪。".into()))?;
    let status = response.status().as_u16();
    if response.content_length().is_some_and(|length| length > 16 * 1024 * 1024) {
        return Err((status,"相册响应过大，请分页读取。".into()));
    }
    let mut bytes=Vec::new();
    while let Some(chunk)=response.chunk().await.map_err(|_| (status,"读取相册响应失败".into()))? {
        if bytes.len()+chunk.len()>16*1024*1024 {return Err((status,"相册响应过大，请缩小搜索范围。".into()));}
        bytes.extend_from_slice(&chunk);
    }
    let value = if bytes.is_empty() { Value::Null } else {
        serde_json::from_slice(&bytes).map_err(|_| (status,format!("相册服务返回了非 JSON 内容（HTTP {status}）")))?
    };
    if !(200..300).contains(&status) { return Err((status,response_error(status,&value))); }
    Ok(value)
}

pub(crate) fn save_session(app: &tauri::AppHandle, state: &CloudState, session: Session) -> Result<(), String> {
    let webview = app.get_webview("main").ok_or("桌面窗口不可用")?;
    let url: reqwest::Url = session.origin.parse().map_err(|_| "相册地址无效")?;
    let host = url.host_str().ok_or("相册地址无效")?;
    for (name,value,http_only) in [("access",&session.access,false),("refresh",&session.refresh,false),("jwt",&session.access,true)] {
        let cookie = Cookie::build((name, value.as_str())).domain(host.to_owned()).path("/")
            .http_only(http_only).secure(url.scheme()=="https").same_site(tauri::webview::cookie::SameSite::Lax)
            .max_age(tauri::webview::cookie::time::Duration::seconds(token_lifetime(value))).build();
        webview.set_cookie(cookie).map_err(|_| "无法保存相册登录会话")?;
    }
    *state.session.lock().map_err(|_| "登录状态不可用")? = Some(session);
    Ok(())
}

pub(crate) fn read_session(app: &tauri::AppHandle, state: &CloudState) -> Result<Session, String> {
    let base = origin()?;
    let webview = app.get_webview("main").ok_or("桌面窗口不可用")?;
    let cookies = webview.cookies_for_url(base.parse().map_err(|_| "相册地址无效")?)
        .map_err(|_| "无法恢复相册登录会话")?;
    let get = |name: &str| cookies.iter().find(|cookie| cookie.name()==name && cookie.path()==Some("/")).map(|cookie| cookie.value().to_owned());
    let access = get("access").unwrap_or_default();
    let refresh = get("refresh").unwrap_or_default();
    if access.is_empty() && refresh.is_empty() {
        *state.session.lock().map_err(|_| "登录状态不可用")? = None;
        return Err("请先登录相册账号".into());
    }
    let user_id = claims(if access.is_empty(){&refresh}else{&access})?;
    let session = Session { origin:base,access,refresh,user_id };
    *state.session.lock().map_err(|_| "登录状态不可用")? = Some(session.clone());
    Ok(session)
}

fn token_lifetime(token:&str)->i64{
    let now=chrono::Utc::now().timestamp();
    token.split('.').nth(1).and_then(|s|base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(s).ok())
        .and_then(|bytes|serde_json::from_slice::<Value>(&bytes).ok()).and_then(|v|v["exp"].as_i64())
        .map(|exp|(exp-now).clamp(1,31_536_000)).unwrap_or(300)
}

pub(crate) async fn authenticated(app: &tauri::AppHandle, state: &CloudState, method: Method, path: &str, body: Option<&Value>) -> Result<Value, String> {
    // Serialize native refreshes: rotating the same refresh token twice can
    // invalidate a concurrent request from the jobs/catalog poll.
    let _guard=state.auth_lock.lock().await;
    let mut session = read_session(app,state)?;
    match http(&session.origin,method.clone(),path,body,&session.access).await {
        Ok(value) => Ok(value),
        Err((401,_)) if !session.refresh.is_empty() => {
            let tokens = http(&session.origin,Method::POST,"auth/token/refresh/",Some(&json!({"refresh":session.refresh})),"")
                .await.map_err(|(_,error)| error)?;
            session.access = tokens["access"].as_str().ok_or("刷新登录失败，请重新登录")?.to_owned();
            if let Some(refresh) = tokens["refresh"].as_str() { session.refresh = refresh.to_owned(); }
            session.user_id = claims(&session.access)?;
            save_session(app,state,session.clone())?;
            http(&session.origin,method,path,body,&session.access).await.map_err(|(_,error)| error)
        },
        Err((_,error)) => Err(error),
    }
}

fn profile(value: Value) -> Value {
    json!({"id":value["id"],"username":value["username"],"isAdmin":value["is_superuser"],
        "scanDirectory":value["scan_directory"],"uploadDirectory":value["upload_directory"],"photoCount":value["photo_count"]})
}

pub(crate) async fn self_profile(app: &tauri::AppHandle, state: &CloudState) -> Result<Value, String> {
    let session = read_session(app,state)?;
    authenticated(app,state,Method::GET,&format!("user/{}/",session.user_id),None).await.map(profile)
}

#[tauri::command]
pub async fn cloud_login(app: tauri::AppHandle, state: tauri::State<'_,CloudState>, username: String, password: String) -> Result<Value,String> {
    if username.trim().is_empty() || password.is_empty() { return Err("请填写用户名和密码".into()); }
    let base=origin()?;
    let credentials=json!({"username":username.trim().to_lowercase(),"password":password});
    let result=http(&base,Method::POST,"auth/token/obtain/",Some(&credentials),"").await.map_err(|(_,e)|e)?;
    let access=result["access"].as_str().ok_or("服务未返回登录凭据")?.to_owned();
    let user_id=claims(&access)?;
    let session=Session{origin:base,access,refresh:result["refresh"].as_str().unwrap_or("").to_owned(),user_id};
    save_session(&app,&state,session)?;
    self_profile(&app,&state).await
}

#[tauri::command]
pub async fn cloud_signup(app: tauri::AppHandle, state: tauri::State<'_,CloudState>, account: Value) -> Result<Value,String> {
    let base=origin()?;
    let setup=http(&base,Method::GET,"firsttimesetup/",None,"").await.map_err(|(_,e)|e)?;
    if setup["isFirstTimeSetup"]!=true { return Err("此服务已有账号，请使用原账号登录。其他用户可在桌面图库的用户管理中创建。".into()); }
    let mut fields=serde_json::Map::new();
    for name in ["username","password","email","first_name","last_name"] {
        let value=account[name].as_str().unwrap_or("");
        if value.len()>2048 { return Err("账号内容过长".into()); }
        fields.insert(name.into(),if name=="username" {json!(value.trim().to_lowercase())}else{json!(value)});
    }
    let created=http(&base,Method::POST,"user/",Some(&Value::Object(fields)),"").await.map_err(|(_,e)|e)?;
    let username=account["username"].as_str().unwrap_or("").to_owned();
    let password=account["password"].as_str().unwrap_or("").to_owned();
    match cloud_login(app,state,username,password).await {
        Ok(user)=>Ok(json!({"created":true,"user":user})),
        Err(error)=>Ok(json!({"created":true,"id":created["id"],"loginError":error})),
    }
}

#[tauri::command]
pub async fn cloud_session(app:tauri::AppHandle,state:tauri::State<'_,CloudState>)->Result<Value,String>{
    match read_session(&app,&state) {
        Ok(_)=>self_profile(&app,&state).await,
        Err(_)=>Ok(Value::Null),
    }
}

#[tauri::command]
pub async fn cloud_logout(app:tauri::AppHandle,state:tauri::State<'_,CloudState>)->Result<(),String>{
    if let Ok(session)=read_session(&app,&state) {
        let _=http(&session.origin,Method::POST,"auth/token/blacklist/",Some(&json!({"refresh":session.refresh})),&session.access).await;
    }
    if let Some(webview)=app.get_webview("main") {
        let url=origin()?.parse().map_err(|_|"相册地址无效")?;
        for cookie in webview.cookies_for_url(url).map_err(|_|"无法清理登录状态")? {
            if ["access","refresh","jwt"].contains(&cookie.name()) { webview.delete_cookie(cookie).map_err(|_|"无法清理登录状态")?; }
        }
    }
    *state.session.lock().map_err(|_|"登录状态不可用")?=None;
    if let Some(view)=app.get_webview("fusion-cloud") { let _=view.close(); }
    Ok(())
}

#[tauri::command]
pub async fn cloud_request(app:tauri::AppHandle,state:tauri::State<'_,CloudState>,action:String,payload:Option<Value>)->Result<Value,String>{
    if !matches!(action.as_str(),"health"|"setup") {super::host::ensure(&app,&state).await?;}
    let data=payload.unwrap_or(json!({}));
    match action.as_str() {
        "health"|"setup"=>{
            let path=if action=="health" {"healthz/ready/"}else{"firsttimesetup/"};
            http(&origin()?,Method::GET,path,None,"").await.map_err(|(_,e)|e)
        },
        "jobs"|"job"=>{
            let path=job_read_path(&action,&data)?;
            authenticated(&app,&state,Method::GET,&path,None).await
        },
        "scan"=>authenticated(&app,&state,Method::POST,"scanphotos/",Some(&json!({}))).await,
        "repair-media"=>authenticated(&app,&state,Method::POST,"fusion-media/repair/",Some(&json!({}))).await,
        "scan-faces"=>authenticated(&app,&state,Method::POST,"scanfaces/",Some(&json!({}))).await,
        "cluster-faces"=>authenticated(&app,&state,Method::POST,"trainfaces/",Some(&json!({}))).await,
        "cancel-job"=>{
            let id=data["id"].as_u64().filter(|id|*id>0&&*id<=i64::MAX as u64).ok_or("任务编号无效")?;
            authenticated(&app,&state,Method::POST,&format!("jobs/{id}/cancel/?errors_limit=0"),Some(&json!({}))).await
        },
        "profile"=>self_profile(&app,&state).await,
        _=>Err("不支持的桌面相册操作".into()),
    }
}

fn job_read_path(action:&str,data:&Value)->Result<String,String>{
    if action=="job" {
        let id=data["id"].as_u64().filter(|v|*v>0&&*v<=i64::MAX as u64).ok_or("任务编号无效")?;
        let offset=match data.get("offset"){None=>0,Some(value)=>value.as_u64().filter(|v|*v<=i64::MAX as u64).ok_or("错误页码无效")?};
        return Ok(format!("jobs/{id}/?errors_limit=25&errors_offset={offset}"));
    }
    let page=data["page"].as_u64().unwrap_or(1).clamp(1,100_000);
    let mut path=format!("jobs/?page={page}&page_size=30&mine=true&errors_limit=0");
    if let Some(value)=data.get("anchor").filter(|v|!v.is_null()){
        let anchor=value.as_u64().filter(|v|*v<=i64::MAX as u64).ok_or("任务快照编号无效")?;
        path.push_str(&format!("&task_anchor={anchor}"));
    }
    Ok(path)
}

#[cfg(test)]
mod task_read_paths {
    use super::*;
    #[test]fn task_list_and_anchor_are_bounded(){
        assert_eq!(job_read_path("jobs",&json!({})).unwrap(),"jobs/?page=1&page_size=30&mine=true&errors_limit=0");
        assert!(job_read_path("jobs",&json!({"page":2,"anchor":12})).unwrap().ends_with("errors_limit=0&task_anchor=12"));
        assert!(job_read_path("jobs",&json!({"page":u64::MAX})).unwrap().contains("page=100000&"));
        assert!(job_read_path("jobs",&json!({"anchor":"../other"})).is_err());
    }
    #[test]fn error_detail_never_requests_the_whole_history(){
        assert_eq!(job_read_path("job",&json!({"id":7,"offset":25})).unwrap(),"jobs/7/?errors_limit=25&errors_offset=25");
        assert!(job_read_path("job",&json!({"id":7})).unwrap().ends_with("errors_offset=0"));
    }
    #[test]fn error_detail_rejects_invalid_identifiers_and_offsets(){
        for id in [json!(0),json!(-1),json!(u64::MAX),json!("7/other")] {assert!(job_read_path("job",&json!({"id":id})).is_err());}
        for offset in [json!(-1),json!(u64::MAX),json!("next"),json!(null)] {assert!(job_read_path("job",&json!({"id":1,"offset":offset})).is_err());}
    }
}
