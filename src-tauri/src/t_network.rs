//! Windows IP Helper inventory; policy is independent of service/configuration state.
use serde::{Deserialize, Serialize};
use std::net::Ipv4Addr;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Address {
    pub host: String,
    pub name: String,
    pub physical: bool,
    pub gateway: bool,
    pub metric: u32,
}
impl Address {
    fn automatic(&self) -> bool {
        self.physical && self.gateway && self.host.parse::<Ipv4Addr>().is_ok_and(|ip| ip.is_private())
    }
}
pub fn mode(value: Option<&str>) -> Result<&str, String> {
    match value.unwrap_or("manual") {
        "auto" => Ok("auto"),
        "manual" => Ok("manual"),
        _ => Err("未知连接地址模式".into()),
    }
}
pub fn resolve(host: &str, selected_mode: &str, addresses: &[Address]) -> Result<String, String> {
    let selected_mode = mode(Some(selected_mode))?;
    if selected_mode == "auto" {
        let mut candidates: Vec<_> = addresses.iter().filter(|a| a.automatic()).collect();
        // A still usable binding wins: do not interrupt transfers for a metric change.
        candidates.sort_by_key(|a| (a.host != host, a.metric, &a.host));
        return Ok(candidates.first().map_or("127.0.0.1", |a| a.host.as_str()).into());
    }
    let ip: Ipv4Addr = host.parse().map_err(|_| "请填写电脑的本机或局域网 IPv4 地址")?;
    if !ip.is_loopback() && !ip.is_private() {
        return Err("当前仅支持本机或私有局域网地址，请勿绑定公网或所有网卡。".into());
    }
    if !ip.is_loopback() && !addresses.iter().any(|a| a.host == ip.to_string()) {
        return Err(format!("保存的地址 {host} 已不属于这台电脑。请改用自动选择局域网地址，或选择当前网卡地址后保存。"));
    }
    Ok(ip.to_string())
}

pub fn update_binding(config: &serde_json::Value, addresses: &[Address]) -> Result<serde_json::Value, String> {
    let mut next = config.clone();
    let host = config["host"].as_str().unwrap_or("127.0.0.1");
    let resolved = resolve(host, mode(config["hostMode"].as_str())?, addresses)?;
    if host != resolved {
        next["host"] = serde_json::json!(resolved);
        next["addressChange"] = serde_json::json!({"from":host,"to":resolved});
    }
    Ok(next)
}

#[cfg(windows)]
pub fn inventory() -> Result<Vec<Address>, String> {
    use windows::Win32::{
        Foundation::{ERROR_BUFFER_OVERFLOW, ERROR_NO_DATA, ERROR_SUCCESS},
        NetworkManagement::{IpHelper::*, Ndis::IfOperStatusUp},
        Networking::WinSock::{AF_INET, IpDadStatePreferred, SOCKADDR_IN},
    };
    // API-owned linked-list pointers remain valid only inside this aligned buffer.
    let mut size = 15_000u32;
    for _ in 0..4 {
        if size > 4 * 1024 * 1024 { return Err("网卡信息超出允许大小".into()); }
        let mut buffer = vec![0u64; (size as usize).div_ceil(8)];
        let head = buffer.as_mut_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
        let result = unsafe { GetAdaptersAddresses(AF_INET.0 as u32,
            GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER | GAA_FLAG_INCLUDE_GATEWAYS,
            None, Some(head), &mut size) };
        if result == ERROR_BUFFER_OVERFLOW.0 { continue; }
        if result == ERROR_NO_DATA.0 { return Ok(Vec::new()); }
        if result != ERROR_SUCCESS.0 { return Err(format!("无法读取当前网卡，Windows 错误 {result}")); }
        let mut addresses = Vec::new();
        unsafe {
            let mut next = head;
            while let Some(adapter) = next.as_ref() {
                next = adapter.Next;
                if adapter.OperStatus != IfOperStatusUp { continue; }
                let name = adapter.FriendlyName.to_string().unwrap_or_default();
                let mut row = MIB_IF_ROW2 { InterfaceLuid: adapter.Luid, ..Default::default() };
                // Bit 0 is HardwareInterface, per MIB_IF_ROW2 documentation.
                let physical = GetIfEntry2(&mut row) == ERROR_SUCCESS
                    && row.InterfaceAndOperStatusFlags._bitfield & 1 != 0
                    && matches!(adapter.IfType, 6 | 71);
                let mut gateway = adapter.FirstGatewayAddress;
                let mut has_gateway = false;
                while let Some(item) = gateway.as_ref() {
                    gateway = item.Next;
                    if !item.Address.lpSockaddr.is_null() && item.Address.iSockaddrLength as usize >= std::mem::size_of::<SOCKADDR_IN>() {
                        let socket = &*(item.Address.lpSockaddr.cast::<SOCKADDR_IN>());
                        has_gateway |= socket.sin_family == AF_INET && socket.sin_addr.S_un.S_addr != 0;
                    }
                }
                let mut unicast = adapter.FirstUnicastAddress;
                while let Some(item) = unicast.as_ref() {
                    unicast = item.Next;
                    if item.DadState != IpDadStatePreferred || item.Address.lpSockaddr.is_null()
                        || (item.Address.iSockaddrLength as usize) < std::mem::size_of::<SOCKADDR_IN>() { continue; }
                    let socket = &*(item.Address.lpSockaddr.cast::<SOCKADDR_IN>());
                    if socket.sin_family != AF_INET { continue; }
                    let ip = Ipv4Addr::from(socket.sin_addr.S_un.S_addr.to_ne_bytes());
                    if !ip.is_private() { continue; }
                    addresses.push(Address { host: ip.to_string(), name: name.clone(), physical,
                        gateway: has_gateway, metric: adapter.Ipv4Metric });
                }
            }
        }
        addresses.sort_by_key(|a| (!a.automatic(), a.metric, a.host.clone()));
        addresses.dedup_by(|a,b| a.host == b.host);
        return Ok(addresses);
    }
    Err("网卡正在变化，请稍后重试".into())
}
#[cfg(not(windows))]
pub fn inventory() -> Result<Vec<Address>, String> {
    Err("自动选择局域网地址目前支持 Windows；可手动设置本机地址。".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn address(ip: &str, physical: bool, gateway: bool, metric: u32) -> Address {
        Address { host: ip.into(), name: "fixture".into(), physical, gateway, metric }
    }
    #[test] fn preserves_explicit_local_mode() {
        let a = vec![address("10.1.1.2",true,true,10)];
        assert_eq!(mode(None).unwrap(), "manual");
        assert_eq!(resolve("127.0.0.1","manual",&a).unwrap(),"127.0.0.1");
        assert!(mode(Some("unknown")).is_err());
    }
    #[test] fn manual_stale_never_retargets() {
        let a=vec![address("10.1.1.2",true,true,10)];
        assert!(resolve("10.1.1.9","manual",&a).unwrap_err().contains("已不属于"));
        assert_eq!(resolve("10.1.1.2","manual",&a).unwrap(),"10.1.1.2");
    }
    #[test] fn auto_avoids_virtual_and_gatewayless() {
        let a=vec![address("192.168.145.1",false,true,1),address("172.31.48.1",false,false,1),
            address("10.2.2.2",true,false,1),address("10.1.1.2",true,true,20)];
        assert_eq!(resolve("192.168.145.1","auto",&a).unwrap(),"10.1.1.2");
    }
    #[test] fn auto_preserves_live_binding_and_recovers_after_change() {
        let a=vec![address("10.1.1.2",true,true,30),address("192.168.1.2",true,true,10)];
        assert_eq!(resolve("10.1.1.2","auto",&a).unwrap(),"10.1.1.2");
        assert_eq!(resolve("10.1.1.9","auto",&a).unwrap(),"192.168.1.2");
        assert_eq!(resolve("10.1.1.9","auto",&[]).unwrap(),"127.0.0.1");
        assert_eq!(resolve("127.0.0.1","auto",&a).unwrap(),"192.168.1.2");
    }
    #[test] fn no_wildcard_public_link_local_or_malformed() {
        for ip in ["0.0.0.0","8.8.8.8","169.254.1.2","::","bad"] {
            assert!(resolve(ip,"manual",&[]).is_err());
        }
        assert_eq!(resolve("bad","auto",&[address("8.8.8.8",true,true,1)]).unwrap(),"127.0.0.1");
    }
    #[test] fn binding_recovery_preserves_private_config_and_repeat_is_noop() {
        let before=serde_json::json!({"host":"10.1.1.9","hostMode":"auto","token":"fixture-secret",
            "target":"fixture-originals","libraryId":"fixture-library","autoStart":true,"port":8765,
            "futureField":{"keep":true}});
        let a=vec![address("10.1.1.2",true,true,10)];
        let next=update_binding(&before,&a).unwrap();
        assert_eq!(next["host"],"10.1.1.2");
        for key in ["hostMode","token","target","libraryId","autoStart","port","futureField"] { assert_eq!(before[key],next[key]); }
        assert_eq!(next,update_binding(&next,&a).unwrap());
        let offline=update_binding(&next,&[]).unwrap();
        assert_eq!(offline["host"],"127.0.0.1");
        assert_eq!(update_binding(&offline,&a).unwrap()["host"],"10.1.1.2");
    }
}
