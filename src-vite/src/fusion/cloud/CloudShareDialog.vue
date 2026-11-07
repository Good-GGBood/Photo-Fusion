<template>
 <div class="share-scrim" @keydown.esc.stop="!busy&&emit('close')"><section class="share-dialog fusion-panel" role="dialog" aria-modal="true" aria-label="分享设置" ref="dialog" tabindex="-1">
  <div class="section-head"><h2>{{ existing?'编辑分享':'创建分享' }}</h2><button class="btn btn-sm rounded-box" :disabled="busy" @click="emit('close')">关闭 ×</button></div>
  <p v-if="error" class="notice error" role="alert">{{ error }}</p><p v-if="message" role="status">{{ message }}</p>
  <template v-if="saved"><h3>{{ saved.title }}</h3><p>分享已保存 · {{ saved.photo_count }} 张照片 · {{ saved.dynamic?'随原相册更新':'仅限选定照片' }}</p><p>{{ saved.mode==='account'?'只有指定的手机账号可以查看。':saved.password_required?'请将链接和分享密码告知接收者。':'持有链接的人可以查看此分享，直到到期或撤销。' }}</p><button v-if="saved.path" class="btn btn-primary rounded-box" @click="copy">复制链接</button><button class="btn rounded-box" @click="emit('close')">完成</button></template>
  <form v-else @submit.prevent="perform" @input="changed" @change="changed">
   <p>直接分享 Photo Fusion 原库中的照片和相册。隐藏、回收站和排除目录中的照片不可访问。</p>
   <p v-if="allowed===false" class="notice">此账号未开启分享权限。</p><p v-if="!enabled" class="notice">电脑尚未开启手机连接，开启后分享链接才可访问。</p>
   <label>分享名称<input class="input rounded-box" v-model="title" maxlength="150" :disabled="busy" aria-label="分享名称" /></label>
   <label>访问方式<select class="select rounded-box" v-model="mode" :disabled="busy" aria-label="分享访问方式"><option value="link">链接分享</option><option value="account">指定手机账号</option></select></label>
   <template v-if="mode==='account'"><label>接收账号<select class="select rounded-box" v-model="recipientId" :disabled="busy" aria-label="接收手机账号"><option value="">请选择账号</option><option v-if="existing?.recipient&&!users.some(u=>u.id===existing.recipient.id)" :value="existing.recipient.id">{{ existing.recipient.username }}</option><option v-for="user in users" :key="user.id" :value="user.id">{{ user.username }}</option></select></label><div class="inline"><button type="button" class="btn btn-xs" :disabled="userPage===1||busy" @click="loadUsers(userPage-1)">上一页账号</button><span>{{ userPage }}</span><button type="button" class="btn btn-xs" :disabled="!moreUsers||busy" @click="loadUsers(userPage+1)">下一页账号</button></div><small>使用电脑“手机连接”中设置的账号，只授权此分享内的内容。</small></template>
   <template v-else><label v-if="existing" class="inline"><input type="checkbox" class="checkbox checkbox-sm" v-model="replacePassword" :disabled="busy" />更换密码（留空则移除密码）</label><label v-if="replacePassword">分享密码（可不设置）<input class="input rounded-box" type="password" v-model="password" autocomplete="new-password" maxlength="128" :disabled="busy" aria-label="分享密码" /></label></template>
   <label>有效期<select class="select rounded-box" v-model="expiry" :disabled="busy" aria-label="分享有效期"><option v-if="existing" value="keep">保持当前{{ existing.expires_at?' · '+new Date(existing.expires_at).toLocaleString():' · 不过期' }}</option><option value="7">7 天</option><option value="30">30 天</option><option value="never">不过期</option></select></label>
   <div class="share-options"><label v-for="[key,label] in shareFlags" :key="key" class="inline"><input type="checkbox" class="checkbox checkbox-sm" v-model="flags[key]" :disabled="busy" :aria-label="label" />{{ label }}</label></div>
   <small>预览会移除内嵌元数据；允许下载原片时，原片可能仍包含拍摄地点等私人信息。</small>
   <section v-if="preview" class="fusion-panel share-confirm" aria-label="分享内容预览"><strong>{{ preview.title }} · {{ preview.photo_count }} 张照片</strong><p>{{ preview.dynamic?'随原相册成员变化更新':'仅分享选定照片' }}。请核对访问方式及上方的信息选项。</p><div class="share-preview"><CloudMedia v-for="p in preview.photos" :key="p.id" :user-id="userId" :hash="p.image_hash" /></div></section>
   <div class="inline"><button class="btn btn-primary rounded-box" :disabled="busy||!allowed||(mode==='account'&&!recipientId)" data-testid="share-confirm">{{ busy?'正在处理…':existing?'保存修改':preview?'确认分享':'预览分享' }}</button><button type="button" class="btn rounded-box" :disabled="busy" @click="emit('close')">取消</button></div>
  </form>
 </section></div>
</template>
<script setup>
import {nextTick,onMounted,onUnmounted,ref} from 'vue';
import CloudMedia from './CloudMedia.vue';
import {copyShare,shareFlags,shareOperation} from './sharing.mjs';
const props=defineProps({api:Function,userId:[Number,String],source:Object,existing:Object});const emit=defineEmits(['close','saved']);
const title=ref(props.existing?.title||''),mode=ref(props.existing?.mode||'link'),recipientId=ref(props.existing?.recipient?.id||''),password=ref(''),replacePassword=ref(!props.existing),expiry=ref(props.existing?'keep':'7');
const flags=ref(Object.fromEntries(shareFlags.map(([key])=>[key,!!props.existing?.[key]]))),preview=ref(null),saved=ref(null),busy=ref(false),error=ref(''),message=ref(''),allowed=ref(null),enabled=ref(true),dialog=ref(null);
const users=ref([]),userPage=ref(1),moreUsers=ref(false);let alive=true,operation=shareOperation(),frozen=null,editOptions=null,previousFocus;
function changed(){preview.value=null;frozen=null;editOptions=null;operation=shareOperation();error.value='';}
function options(){return {mode:mode.value,title:title.value,recipient_id:mode.value==='account'?Number(recipientId.value):null,...flags.value,...expiry.value==='keep'?{}:{expires_at:expiry.value==='never'?null:new Date(Date.now()+Number(expiry.value)*86400000).toISOString()},...mode.value==='link'&&replacePassword.value?{password:password.value}:{}};}
async function loadUsers(page){try{const value=await props.api('sharing-users',{page});if(alive){users.value=value.results;moreUsers.value=!!value.next;userPage.value=page;}}catch(e){if(alive)error.value=String(e);}}
async function perform(){if(busy.value||!allowed.value)return;busy.value=true;error.value='';try{
 if(props.existing){editOptions??=options();const result=await props.api('sharing-change',{id:props.existing.id,...editOptions,revision:props.existing.revision,operation_id:operation,action:'update'});if(alive){saved.value=result;emit('saved',result);}}
 else if(!preview.value){const draft={...options(),...props.source};const value=await props.api('sharing-preview',draft);if(alive){frozen=draft;preview.value=value;await nextTick();dialog.value?.querySelector('[data-testid="share-confirm"]')?.scrollIntoView({block:'nearest'});}}
 else if(frozen){const result=await props.api('sharing-create',{...frozen,preview_token:preview.value.preview_token,operation_id:operation});if(alive){saved.value=result;emit('saved',result);}}
 }catch(e){if(alive)error.value=String(e);}finally{if(alive)busy.value=false;}}
async function copy(){try{await copyShare(props.api,saved.value.path);if(alive)message.value='分享链接已复制。';}catch(e){if(alive)error.value='无法复制链接，请重试。';}}
onMounted(async()=>{previousFocus=document.activeElement;dialog.value?.focus();try{const value=await props.api('sharing-capabilities');if(alive){allowed.value=value.can_create;enabled.value=value.enabled;}}catch(e){if(alive)error.value=String(e);}await loadUsers(1);});
onUnmounted(()=>{alive=false;previousFocus?.focus?.();});
</script>
<style scoped>
.share-scrim{position:fixed;inset:0;z-index:80;display:grid;place-items:center;background:color-mix(in srgb,var(--color-base-content) 25%,transparent);padding:24px}.share-dialog{background:var(--color-base-100);color:var(--color-base-content);width:min(680px,95vw);max-height:90vh;overflow:auto;padding:24px;outline:none}.share-dialog form>label{display:grid;gap:5px;margin:14px 0}.share-dialog form>label.inline{display:flex}.share-options{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px;margin:22px 0}.share-dialog small{display:block;color:var(--fusion-muted);margin:8px 0}.share-preview{display:grid;grid-template-columns:repeat(5,1fr);gap:6px;margin:12px 0;height:90px}.share-confirm{margin:18px 0}.share-dialog form>.inline{margin-top:20px}.share-dialog .inline{gap:8px}
</style>
