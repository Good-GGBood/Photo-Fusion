<template>
  <div class="cloud-hub">
    <header class="cloud-banner fusion-panel">
      <div><span class="eyebrow">PHOTO FUSION · 电脑主图库</span><h2>电脑直接使用，手机连接这个图库</h2><p>本地浏览和整理无需登录。手机账号、可访问图库和备份位置都在这台电脑设置。</p></div>
      <button class="btn btn-primary rounded-box" :disabled="demo || busy || !ready" @click="gallery=true">打开智能图库 →</button>
    </header>
    <p v-if="error" class="notice error" role="alert">{{ error }} <button class="btn btn-xs" :disabled="busy" @click="run(refresh)">重试</button></p>
    <p v-if="message" class="notice" role="status">{{ message }}</p>
    <p v-if="busy" role="status">{{ ready ? '正在保存…' : '正在准备本机图库服务，首次启动可能需要一点时间…' }}</p>
    <div class="cloud-layout">
      <section class="fusion-panel">
        <div class="section-head"><h2>手机连接</h2><span class="badge" :class="ready?'badge-success':'badge-ghost'">{{ ready?'服务就绪':'准备中' }}</span></div>
        <label class="check"><input class="toggle toggle-primary" type="checkbox" :checked="status.enabled" :disabled="busy || demo || !ready" @change="toggle($event.target.checked)" />允许手机连接这台电脑</label>
        <p>手机服务器地址：<strong class="server-address">{{ status.url || '服务准备后显示' }}</strong></p>
        <div v-if="status.tlsCode" class="rounded-xl bg-base-200 p-3 my-2">
          <strong class="text-primary">HTTPS 加密传输 · 电脑识别码</strong>
          <div class="font-mono text-lg font-bold tracking-wider select-text my-1">{{ status.tlsCode }}</div>
          <small>首次登录或投递前，请核对手机显示的五组字符。全部相同再确认，识别码不一致请取消。</small>
        </div>
        <div v-if="connectionQr" class="phone-qr" data-testid="phone-connection-qr">
          <svg role="img" aria-label="手机连接二维码" :viewBox="'0 0 ' + connectionQr.size + ' ' + connectionQr.size"
            :width="connectionQr.size * 4" :height="connectionQr.size * 4" shape-rendering="crispEdges">
            <rect width="100%" height="100%" fill="#fff" />
            <path :d="connectionQr.path" fill="#000" />
          </svg>
          <div>
            <strong>扫码连接电脑</strong>
            <p>手机连接同一网络，在「我的 → 连接电脑」点「扫码连接」，对准二维码。</p>
            <small>安卓 0.6.46 起支持。扫码免填地址，仍需账号和密码。</small>
          </div>
        </div>
        <p v-else-if="!status.enabled">开启手机连接并选择局域网地址后，这里会显示连接二维码。</p>
        <p v-if="network.error" class="notice error" role="alert">{{ network.error }}</p>
        <p v-else-if="network.resolvedHost==='127.0.0.1'" class="notice">当前仅本机可用。127.0.0.1 无法供手机连接；请在下方选择电脑的局域网或热点 IPv4。</p>
        <p v-if="network.addressChange" class="notice" role="status">连接地址已从 {{ network.addressChange.from }} 变为 {{ network.addressChange.to }}。请在手机确认更新电脑地址；已有账号和备份记录保留。</p>
        <details class="cloud-details"><summary>连接地址与原片保存位置</summary>
          <label>连接地址模式<select class="select select-sm rounded-box" v-model="hostMode" :disabled="busy"><option value="auto">自动选择局域网地址</option><option value="manual">手动填写 IPv4 / 选择热点地址</option></select></label>
          <label v-if="hostMode==='manual'">电脑 IPv4（可直接输入修改）<input class="input input-sm rounded-box" v-model="host" :disabled="busy" placeholder="例如 192.168.137.1" inputmode="decimal" autocomplete="off" /></label>
          <div v-if="hostMode==='manual'" class="address-choices"><button v-for="address in network.addresses || []" :key="address.host" class="btn btn-xs rounded-box" :disabled="busy || demo" @click="host=address.host">使用 {{ address.host }} · {{ address.name }}</button><button class="btn btn-xs rounded-box" :disabled="busy || demo" @click="host='127.0.0.1'">仅供本机 · 127.0.0.1</button></div>
          <p v-else>自动检测地址：{{ network.addresses?.find(a=>a.physical && a.gateway)?.host || '暂未检测到；将仅供本机使用' }}</p>
          <p>手机连接此电脑的 Windows 移动热点时，选择热点对应的“本地连接”地址（常见为 192.168.137.1，以实际网卡为准），保存后在手机填写显示的完整服务器地址。VMware 等虚拟网卡通常不能用于手机连接。</p>
          <button class="btn btn-xs rounded-box" :disabled="busy || demo" @click="run(detectNetwork)">刷新网卡地址</button>
          <label>手机原片保存目录<div class="inline"><input class="input input-sm rounded-box" v-model="target" :disabled="busy" /><button class="btn btn-sm rounded-box" :disabled="busy || demo" @click="chooseFolder">选择</button></div></label>
          <label class="check"><input class="checkbox checkbox-sm checkbox-primary" type="checkbox" v-model="autoStart" :disabled="busy" />打开 Photo Fusion 时启动服务</label>
          <button class="btn btn-sm rounded-box" :disabled="busy || demo" @click="saveService">保存并重启服务</button>
          <small>各图库的手机原片分别保存在该目录下的独立子文件夹。已有文件保留在原位置；更换地址后，请在手机更新服务器地址。</small>
        </details>
      </section>
      <section class="fusion-panel">
        <h2>{{ selectedAccount ? '编辑手机账号' : '设置手机账号' }}</h2>
        <label>已有账号<select class="select select-sm rounded-box" v-model="selectedAccount" :disabled="busy" @change="selectAccount"><option value="">新建账号</option><option v-for="account in status.accounts || []" :key="account.id" :value="String(account.id)">{{ account.username }}{{ account.enabled?'':' · 已停用' }}</option></select></label>
        <form @submit.prevent="saveAccount">
          <label>手机登录用户名<input class="input input-sm rounded-box" v-model="username" :disabled="busy || !!selectedAccount" autocomplete="off" required maxlength="100" /></label>
          <label>{{ selectedAccount?'设置新密码（留空保留原密码）':'手机登录密码（至少 8 位）' }}<input class="input input-sm rounded-box" type="password" v-model="password" :required="!selectedAccount" minlength="8" autocomplete="new-password" :disabled="busy" /></label>
          <label v-if="password">确认密码<input class="input input-sm rounded-box" type="password" v-model="confirmation" required autocomplete="new-password" :disabled="busy" /></label>
          <fieldset class="cloud-roots"><legend>可访问的图库</legend><label class="check" v-for="library in status.libraries || []" :key="library.id"><input class="checkbox checkbox-sm checkbox-primary" type="checkbox" v-model="allowed" :value="library.id" :disabled="busy" />{{ library.name }}{{ library.id===currentLibraryId?' · 当前图库':'' }}</label></fieldset>
          <small>手机会同步该账号全部已授权图库，照片总数可能大于电脑当前打开的单个图库。</small>
          <label>上传和备份到<select class="select select-sm rounded-box" v-model="uploadLibrary" :disabled="busy"><option :value="currentLibraryId">{{ currentName }} · 当前电脑图库</option></select></label>
          <small>需要备份到其他图库时，先在电脑切换到那个图库，再打开此设置。</small>
          <fieldset class="cloud-roots"><legend>此账号的操作权限（应用于勾选的图库）</legend>
            <p>查看已授权图库始终允许。</p>
            <label class="check"><input class="checkbox checkbox-sm checkbox-primary" type="checkbox" v-model="permissions.upload" :disabled="busy" />上传和备份原片</label>
            <label class="check"><input class="checkbox checkbox-sm checkbox-primary" type="checkbox" v-model="permissions.edit" :disabled="busy" />整理标签、收藏、说明与相册</label>
            <label class="check"><input class="checkbox checkbox-sm checkbox-primary" type="checkbox" v-model="permissions.delete" :disabled="busy" />删除和恢复照片</label>
            <label class="check"><input class="checkbox checkbox-sm checkbox-primary" type="checkbox" v-model="permissions.share" :disabled="busy" />创建照片、相册分享与访问链接</label>
          </fieldset>
          <label class="check"><input class="checkbox checkbox-sm checkbox-primary" type="checkbox" v-model="accountEnabled" :disabled="busy" />启用此手机账号</label>
          <button class="btn btn-sm btn-primary rounded-box" :disabled="busy || demo || !ready || !allowed.length">{{ selectedAccount?'保存账号与权限':'创建手机账号' }}</button>
          <small>保存权限或密码后，手机需要重新登录。密码仅用于服务端验证，不会保存在界面配置中。</small>
        </form>
      </section>
      <section class="fusion-panel"><h2>手机如何使用</h2><ol><li>开启手机连接，创建账号并勾选图库。</li><li>手机连接同一网络，在 App 中选择电脑或扫码连接，首次核对识别码后用账号和密码登录。</li><li>登录后查看电脑图库，选择手机相册进行上传或自动备份。</li></ol><p>桌面和手机通过同一个 Photo Fusion 管理库读取照片、收藏、标签与相册。原片上传完成后会进入所选图库，无需先等待 AI 分析。</p></section>
    </div>
    <div v-if="gallery" class="cloud-native-window" :style="{top:titleHeight+'px'}"><NativeCloudGallery @close="$emit('close')" @settings="gallery=false" /></div>
  </div>
</template>
<script setup>
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { phoneQr } from './phoneQr.js';
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import NativeCloudGallery from './cloud/NativeCloudGallery.vue';
const props=defineProps({libraryId:String,demo:Boolean,openGallery:Boolean});
defineEmits(['close','usb-import','imported']);
const titleHeight=document.querySelector('[data-tauri-drag-region]')?40:0;
const status=ref({}),ready=ref(false),busy=ref(false),gallery=ref(false),error=ref(''),message=ref('');
const selectedAccount=ref(''),username=ref(''),password=ref(''),confirmation=ref(''),allowed=ref([]),uploadLibrary=ref(''),accountEnabled=ref(true);
const permissions=ref({upload:true,edit:true,delete:false,share:false});
const host=ref('127.0.0.1'),hostMode=ref('manual'),network=ref({}),target=ref(''),autoStart=ref(true);
const currentLibraryId=computed(()=>props.libraryId||status.value.currentLibrary);
const currentName=computed(()=>status.value.libraries?.find(x=>x.id===currentLibraryId.value)?.name||'当前图库');
const connectionQr = computed(() => {
  if (!ready.value || props.demo || network.value.error || network.value.resolvedHost === '127.0.0.1') return null;
  return phoneQr(status.value);
});
let alive=true;
async function run(operation){if(busy.value||props.demo)return;busy.value=true;error.value='';message.value='';try{await operation();}catch(e){if(alive)error.value=String(e?.message||e);}finally{if(alive)busy.value=false;}}
async function detectNetwork(){const value=await invoke('mobile_network_status');if(alive)network.value=value;}
async function refresh(){await detectNetwork();if(!alive)return;host.value=network.value.host;hostMode.value=network.value.hostMode;target.value=network.value.target;autoStart.value=network.value.autoStart;const value=await invoke('cloud_host_status');if(!alive)return;status.value=value;network.value=value.network||network.value;if(!uploadLibrary.value)uploadLibrary.value=currentLibraryId.value;ready.value=true;host.value=value.host;}

function selectAccount(){const account=status.value.accounts?.find(x=>String(x.id)===selectedAccount.value);username.value=account?.username||'';allowed.value=[...(account?.libraries||[currentLibraryId.value])];uploadLibrary.value=currentLibraryId.value;accountEnabled.value=account?.enabled??true;permissions.value={upload:account?.permissions?.upload??true,edit:account?.permissions?.edit??true,delete:account?.permissions?.delete??false,share:account?.permissions?.share??false};password.value='';confirmation.value='';}
async function toggle(enabled){await run(async()=>{status.value=await invoke('cloud_host_toggle',{enabled});message.value=enabled?'手机连接已开启，请使用电脑设置的账号登录。':'手机连接已关闭。电脑本地相册可继续使用。';});}
async function saveAccount(){await run(async()=>{if(password.value!==confirmation.value)throw Error('两次输入的密码不一致。');if(!allowed.value.includes(uploadLibrary.value))throw Error('请勾选上传目标图库的访问权限。');status.value=await invoke('cloud_host_account',{libraryId:currentLibraryId.value,enabled:!!status.value.enabled,account:{username:username.value.trim(),password:password.value,libraries:allowed.value,uploadLibrary:uploadLibrary.value,enabled:accountEnabled.value,permissions:permissions.value}});selectedAccount.value=String(status.value.accounts.find(x=>x.username===username.value.trim().toLowerCase())?.id||'');message.value=status.value.enabled?'手机账号已保存，请在手机使用上方电脑地址登录。':'手机账号已保存。开启“允许手机连接这台电脑”后即可登录。';});password.value='';confirmation.value='';}
async function chooseFolder(){await run(async()=>{const value=await open({directory:true,multiple:false});if(typeof value==='string')target.value=value;});}
async function saveService(){await run(async()=>{ready.value=false;for(const service of ['librephotos','receiver'])await invoke('mobile_service',{service,run:false});await invoke('mobile_configure',{libraryId:currentLibraryId.value,host:host.value.trim(),hostMode:hostMode.value,target:target.value.trim(),autoStart:autoStart.value});if(autoStart.value)await invoke('mobile_service',{service:'receiver',run:true});await refresh();message.value='连接设置已保存，图库服务已重新启动。';});}
onMounted(()=>run(async()=>{await refresh();allowed.value=[currentLibraryId.value];if(props.openGallery)gallery.value=true;}));
let networkTimer=setInterval(async()=>{if(busy.value||props.demo)return;try{await detectNetwork();if(alive&&status.value.url)status.value.url='https://'+network.value.host+':8000';}catch{}},10000);
onUnmounted(()=>{clearInterval(networkTimer);alive=false;password.value='';confirmation.value='';});
</script>
<style scoped>
.phone-qr{display:flex;flex-wrap:wrap;align-items:center;gap:16px;margin:16px 0}
.phone-qr svg{flex:none;max-width:100%;height:auto;outline:1px solid var(--fusion-line);border-radius:8px}
.phone-qr div{flex:1 1 148px;min-width:0}
.phone-qr p{line-height:1.65;margin:6px 0}
.phone-qr small{color:var(--fusion-muted)}
.cloud-banner{display:flex;gap:20px;justify-content:space-between;align-items:center;margin-bottom:16px}.cloud-layout{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;align-items:start}.cloud-roots{border:1px solid var(--fusion-line);padding:12px;border-radius:12px;max-height:220px;overflow:auto;margin:12px 0}.cloud-details{border-top:1px solid var(--fusion-line);margin-top:20px;padding-top:16px}.cloud-details summary{cursor:pointer;color:var(--color-primary)}.cloud-native-window{position:fixed;inset:0;z-index:1100;background:var(--color-base-300)}.cloud-hub form>small,.cloud-details>small{display:block;margin-top:8px}.address-choices{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0}.server-address{user-select:text;overflow-wrap:anywhere}ol{list-style:decimal;padding-left:22px}li{margin:8px 0}@media(max-width:950px){.cloud-layout{grid-template-columns:1fr}.cloud-banner{align-items:flex-start;flex-direction:column}}
</style>
