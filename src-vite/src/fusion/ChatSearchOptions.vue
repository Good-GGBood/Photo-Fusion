<template>
  <div class="chat-panel">
    <h2>图片来源</h2>
    <div v-for="app in sources" :key="app.key" class="app-row" :class="{ chosen: options[app.key] }">
      <label>
        <svg v-if="app.key==='wechat'" viewBox="0 0 32 32" aria-hidden="true">
          <rect width="32" height="32" rx="10" fill="#65dfa7"/>
          <path d="M6 14a9 8 0 1 1 4 6.6L6.5 22l.9-3.5A8 8 0 0 1 6 14Z" fill="#103b31"/>
          <path d="M25 24l.7 3-3.1-1.4A7 6.5 0 1 1 25 24Z" fill="#f1fff9" stroke="#65dfa7" stroke-width="1.1"/>
        </svg>
        <svg v-else viewBox="0 0 32 32" aria-hidden="true">
          <rect width="32" height="32" rx="10" fill="#83caff"/>
          <rect x="6" y="7" width="20" height="17" rx="4" fill="#133951"/>
          <circle cx="12" cy="12" r="2" fill="#83caff"/>
          <path d="M8 21l5-5 3 3 5-6 3 4v4Z" fill="#eff9ff"/>
        </svg>
        <span>{{ app.name }}</span>
        <input type="checkbox" :aria-label="app.name" :checked="options[app.key]" :disabled="disabled" @change="patch(app.key, $event.target.checked)" />
      </label>
      <label class="preview-option">
        <input type="checkbox" :checked="options[app.previews]" :disabled="disabled || !options[app.key]" @change="patch(app.previews, $event.target.checked)" />
        {{ app.hint }}
      </label>
    </div>
    <button type="button" class="primary wide" :disabled="disabled || (!options.wechat && !options.qq)" v-if="!searching" @click="$emit('search')">
      {{ starting ? '正在定位…' : '搜索聊天图片' }}
    </button>
    <button v-else class="wide" :disabled="stopping" @click="$emit('stop')">{{ stopping ? '正在停止…' : '停止搜索并保留结果' }}</button>
    <div class="chat-path">
      <strong>{{ options.extra ? '指定的聊天目录' : '自动定位' }}</strong>
      <small v-if="options.extra">{{ options.extra }}</small>
      <small v-else>查找文档、图片、下载中的常用目录，支持多个账号。</small>
      <button :disabled="disabled" @click="$emit('choose')">{{ options.extra ? '更换目录' : '指定聊天目录' }}</button>
      <button v-if="options.extra" :disabled="disabled" @click="patch('extra', null)">恢复自动</button>
      <small>可选择 xwechat_files、WeChat Files、Tencent Files 或账号目录。</small>
    </div>
  </div>
</template>

<script setup>
const props = defineProps({
  options: { type: Object, required: true }, disabled: Boolean, searching: Boolean, starting: Boolean, stopping: Boolean,
});
const emit = defineEmits(['update:options', 'search', 'stop', 'choose']);
const sources = [
  { key: 'wechat', name: '微信', previews: 'wechatPreviews', hint: '包含微信聊天预览图' },
  { key: 'qq', name: 'QQ', previews: 'qqPreviews', hint: '包含 QQ 缩略图' },
];
function patch(key, value) { emit('update:options', { ...props.options, [key]: value }); }
</script>

<style scoped>
.chat-panel h2{font-size:17px;font-weight:600}
.chat-panel button{color:#e9edf0;background:#ffffff08;border:1px solid #ffffff25;border-radius:9px;cursor:pointer;padding:9px 10px;line-height:1.5}
.chat-panel button:hover:enabled{background:#ffffff15}
.chat-panel button:disabled{opacity:.5;cursor:default}
.chat-panel .primary{color:#113126;background:#b3e5ca;font-weight:650}
.chat-panel .primary:hover:enabled{background:#c8f4da}
.chat-panel .app-row{padding:13px;border:1px solid #ffffff22;border-radius:12px;margin:12px 0;background:#141e25}
.chat-panel .app-row.chosen{border-color:#b3e5ca55;background:#b3e5ca08}
.app-row label{display:flex;align-items:center;gap:9px;cursor:pointer}
.app-row svg{width:30px;height:30px;flex:none}
.app-row span{flex:1;font-size:16px;font-weight:600}
.app-row input{width:16px;height:16px;accent-color:#b3e5ca;flex:none}
.preview-option{margin-top:12px;font-size:12px;color:#c1ced8}
.preview-option:has(input:disabled){opacity:.65}
.chat-panel .wide{width:100%;margin:4px 0 18px}
.chat-path{border-top:1px solid #ffffff18;padding-top:15px}
.chat-path small{display:block;font-size:12px;color:#a8b7c2;overflow-wrap:anywhere;margin:5px 0}
.chat-path button{padding:5px 9px;font-size:12px;margin:5px 6px 6px 0}
</style>
