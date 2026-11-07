<template>
  <section class="fusion-panel">
    <h2>3 · 手机连接与原片投递</h2><p>手机 App 登录此地址，使用上方同一个账号。手机与桌面智能图库共享相册、人脸和搜索。</p>
    <dl><dt>手机服务器地址</dt><dd class="select-text">{{ status.librephotosUrl || '请先保存服务设置' }}</dd><dt>用户名</dt><dd>{{ user?.username || '请先登录或创建账号' }}</dd></dl>
    <small>电脑保持开启，手机和电脑网络互通。账号密码在手机登录；此处投递码只用于“向电脑投递原片”。</small>
    <div class="inline"><button class="btn btn-sm rounded-box" :disabled="busy || demo" @click="startReceiver(true)">启动原片接收器</button><button class="btn btn-sm btn-ghost rounded-box" :disabled="busy || demo" @click="startReceiver(false)">停止</button><button class="btn btn-sm rounded-box" :disabled="busy || demo" @click="showPairing">显示投递码</button><button class="btn btn-sm rounded-box" :disabled="busy" @click="$emit('usb-import')">USB 导入</button></div>
    <div v-if="pairing" class="pairing"><strong>仅交给自己的设备</strong><p>{{ pairing.url }}</p><input class="input input-sm rounded-box" :value="pairing.token" readonly aria-label="手机投递码" @focus="$event.target.select()" /><button class="btn btn-xs rounded-box" @click="pairing = null">隐藏</button></div>
    <details><summary>最近原片投递</summary><article class="phone-job" v-for="job in status.jobs || []" :key="job.id"><strong>{{ job.desktopImported ? '已排队加入本地图库' : labels[job.state] || job.state }}</strong><small>{{ new Date(job.createdAt * 1000).toLocaleString() }} · {{ job.platform }}</small><small v-if="job.result">新增 {{ job.result.copied || 0 }} · 已存在 {{ job.result.duplicate || 0 }} · 失败 {{ job.result.failed || 0 }}</small><p v-if="job.error || job.desktopError" class="error">{{ job.error || job.desktopError }}</p></article><p v-if="!status.jobs?.length">尚无投递任务。</p></details>
    <small>实况照片请发送完整资源：苹果 JPG/HEIC 与配套 MOV，安卓完整动态照片文件。手动投递成功不代表整部手机或后台自动备份已验收。</small>
  </section>
</template>
<script setup>
import { ref } from 'vue';
import { invoke } from '@tauri-apps/api/core';
defineProps({ status: Object, user: Object, busy: Boolean, demo: Boolean });
const emit = defineEmits(['run', 'usb-import']);const pairing = ref(null);
const labels = { receiving:'正在接收', importing:'校验中', done:'已保存原片', issues:'部分资源需核对', failed:'失败，请重试', interrupted:'传输中断', cancelled:'已取消' };
function startReceiver(run) { emit('run', async () => { await invoke('mobile_service', { service: 'receiver', run }); }); }
function showPairing() { emit('run', async () => { pairing.value = await invoke('mobile_pairing'); }); }
</script>
<style scoped>
dl{display:grid;grid-template-columns:110px 1fr;gap:8px;margin:16px 0}dd{overflow-wrap:anywhere;color:var(--color-primary)}dt,small{color:var(--fusion-muted)}small{display:block}details{margin:16px 0}summary{cursor:pointer}.phone-job{padding:10px 0;border-top:1px solid var(--fusion-line)}
</style>
