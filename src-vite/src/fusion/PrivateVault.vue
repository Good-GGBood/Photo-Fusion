<template>
  <dialog
    ref="panel"
    data-pf-private
    aria-labelledby="pf-vault-heading"
    @cancel.prevent="back"
    @keydown.stop="keys"
    @pointerdown="activity"
    @wheel.passive="activity"
    @contextmenu.prevent
    @dragstart.prevent
  >
    <header :inert="!!current && !covered">
      <div class="badge-mark" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7">
          <rect x="4" y="10" width="16" height="12" rx="3" />
          <path d="M7 10V7a5 5 0 0 1 10 0v3m-5 5v3" />
        </svg>
      </div>
      <h1 id="pf-vault-heading">私密相册</h1>
      <div class="grow"></div>
      <template v-if="token">
        <button v-if="!covered" class="plain" @click="changeMode" :disabled="busy">修改密码</button>
        <button class="solid" title="立即锁定 (Ctrl+L)" @click="lock()">立即锁定</button>
      </template>
      <button class="plain x" aria-label="关闭私密相册" title="关闭并锁定" @click="exit">×</button>
    </header>
    <div v-if="message" class="note" :class="{ warning }" role="status">{{ message }}</div>
    <div v-if="covered" class="center" role="status"><p>正在处理文件，请稍候…</p></div>
    <main v-else-if="!token || changing" class="entry">
      <div class="welcome">
        <svg class="illustration" viewBox="0 0 248 142" aria-hidden="true">
          <rect
            x="75"
            y="20"
            width="130"
            height="92"
            rx="7"
            fill="currentColor"
            opacity=".22"
            transform="rotate(10 140 66)"
          />
          <g transform="rotate(-7 106 68)">
            <rect
              x="38"
              y="15"
              width="133"
              height="105"
              rx="7"
              fill="#fffdf6"
              stroke="currentColor"
              stroke-width="2"
            />
            <path fill="#b7d9cf" d="M47 24h115v76H47z" />
            <circle cx="128" cy="46" r="12" fill="#f3b865" />
            <path d="M47 81 80 43l42 43 20-19 20 21v12H47z" fill="#558879" />
            <path d="M47 98q42-32 64-20t51 6v16H47" fill="#185448" />
          </g>
          <g stroke="currentColor" stroke-width="5">
            <path d="M161 81V69a15 15 0 1 1 30 0v12" fill="none" />
            <rect x="152" y="79" width="48" height="39" rx="9" fill="currentColor" />
          </g>
          <circle cx="176" cy="95" r="5" fill="#fffdf6" />
          <path d="M176 96v9" stroke="#fffdf6" stroke-width="4" />
        </svg>
        <h2>
          {{
            changing ? '修改相册密码' : selected ? (creating ? '设置相册密码' : '解锁相册') : '给照片单独上锁'
          }}
        </h2>
        <p v-if="changing">新密码只对这份文件生效。旧备份仍使用原来的密码。</p>
        <p v-else-if="!selected">
          原图、缩略图和照片目录保存在独立的 .pfvault 加密文件中。私密副本不会进入普通图库或手机同步。
        </p>
        <p v-else class="filename">{{ selected.split(/[\\/]/).pop() }}</p>
        <div v-if="!selected && !changing" class="choices">
          <button class="solid" data-vault-open :disabled="busy" @click="choose(false)">打开已有相册</button>
          <button data-vault-create :disabled="busy" @click="choose(true)">新建私密相册</button>
        </div>
        <form v-else @submit.prevent="submit">
          <label v-if="changing"
            >当前密码<input
              ref="oldField"
              type="password"
              v-model="old"
              required
              maxlength="256"
              autocomplete="off"
              :disabled="busy"
          /></label>
          <label
            >{{ creating || changing ? '新密码' : '相册密码'
            }}<input
              ref="passField"
              type="password"
              v-model="pass"
              required
              maxlength="256"
              autocomplete="off"
              :disabled="busy"
          /></label>
          <label v-if="creating || changing"
            >确认新密码<input
              type="password"
              v-model="confirmPass"
              required
              maxlength="256"
              autocomplete="off"
              :disabled="busy"
          /></label>
          <p v-if="creating || changing" class="small">
            至少 12 个字符。请妥善保管密码，忘记后无法找回。{{
              creating ? '请使用新文件名，不会覆盖已有文件。' : ''
            }}
          </p>
          <div class="choices">
            <button type="button" @click="reset" :disabled="busy">
              {{ changing ? '取消' : '返回选择' }}
            </button>
            <button type="submit" class="solid" :disabled="busy">
              {{ busy ? '请稍候…' : changing ? '更新密码' : creating ? '创建并打开' : '解锁' }}
            </button>
          </div>
        </form>
        <p v-if="!selected" class="small">
          仅在电脑端打开。可将文件放在已挂载的 VeraCrypt 盘内。<br />备份时请先锁定相册，再复制整个文件。
        </p>
      </div>
    </main>
    <template v-else>
      <section class="tools" :inert="!!current">
        <div class="grow">
          <strong>{{ total }} 张照片</strong>
          <div class="sub">离开窗口或闲置 5 分钟后自动锁定</div>
        </div>
        <input
          type="search"
          placeholder="按文件名查找"
          aria-label="在私密相册内搜索"
          v-model="query"
          autocomplete="off"
          maxlength="160"
        />
        <button class="solid" data-vault-import :disabled="busy" @click="pick('import')">＋ 加密复制</button>
      </section>
      <p class="hint">导入不会删除或隐藏来源文件。已在普通图库或备份中的原图仍可访问。</p>
      <div v-if="!items.length" class="center">
        <h2>{{ busy ? '正在读取…' : total ? '没有匹配的照片' : '选择照片，创建加密副本' }}</h2>
        <p>
          {{
            total
              ? '试试其他文件名'
              : '支持 JPEG、PNG 和 WebP 静态照片，单张不超过 64 MiB、5000 万像素，每次最多 200 张。'
          }}
        </p>
      </div>
      <div v-else class="tiles" :key="`tiles-${page}`" :inert="!!current">
        <button class="tile" v-for="(photo, i) in items" :key="photo.id" :title="photo.name" @click="show(i)">
          <VaultImage :token="token" :id="photo.id" thumb @locked="lock" />
          <span dir="auto">{{ photo.name }}</span>
        </button>
      </div>
      <footer :inert="!!current">
        <span class="grow sub">{{ query ? '找到 ' + count + ' 张' : '仅保存在此加密文件中' }}</span>
        <button :disabled="busy || page === 0" @click="list(page - 1)">上一页</button>
        <span>{{ page + 1 }} / {{ Math.max(1, Math.ceil(count / 24)) }}</span>
        <button :disabled="busy || (page + 1) * 24 >= count" @click="list(page + 1)">下一页</button>
      </footer>
      <div v-if="current" class="viewer" @click.self="view = -1">
        <div class="tools" :inert="!!question">
          <button @click="view = -1" ref="returnBtn">返回</button>
          <div class="grow caption">
            <b dir="auto">{{ current.name }}</b>
            <div class="sub">
              {{ current.width }} × {{ current.height }} · {{ (current.size / 1048576).toFixed(2) }} MiB
            </div>
          </div>
          <button class="solid" @click="lock()">立即锁定</button>
          <button @click="question = 'export'">导出原图</button>
          <button class="danger" @click="question = 'remove'">移除</button>
        </div>
        <div class="stage" :inert="!!question">
          <button aria-label="上一张" @click="step(-1)" :disabled="!view && !page">‹</button>
          <VaultImage :key="current.id" :token="token" :id="current.id" @locked="lock" />
          <button aria-label="下一张" @click="step(1)" :disabled="page * 24 + view + 1 >= count">›</button>
        </div>
        <div class="counter">{{ page * 24 + view + 1 }} / {{ count }}</div>
        <div
          v-if="question"
          class="ask"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="vault-confirm"
          @keydown.stop="keys"
        >
          <div class="confirm">
            <h2 id="vault-confirm">
              {{ question === 'remove' ? '移除这张私密照片？' : '导出未加密的原图？' }}
            </h2>
            <p>
              {{
                question === 'remove'
                  ? '此操作不可撤销。如果这是唯一的副本，照片将丢失。外部原图不受影响。'
                  : '新文件不受相册密码保护，可能被普通图库或同步软件发现。请选择一个新文件名。'
              }}
            </p>
            <div class="choices">
              <button autofocus @click="question = ''">取消</button>
              <button :class="question === 'remove' ? 'danger' : 'solid'" @click="confirmAction">
                {{ question === 'remove' ? '确认移除' : '选择保存位置' }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </template>
  </dialog>
</template>

<script setup>
import { computed, nextTick, onMounted, onBeforeUnmount, ref, watch } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open, save } from '@tauri-apps/plugin-dialog';
import VaultImage from './VaultImage.vue';

const emit = defineEmits(['close']);
const panel = ref(null),
  oldField = ref(null),
  passField = ref(null),
  returnBtn = ref(null);
const pass = ref(''),
  old = ref(''),
  confirmPass = ref(''),
  creating = ref(false),
  changing = ref(false);
const message = ref(''),
  warning = ref(false),
  busy = ref(false),
  covered = ref(false),
  selected = ref('');
const token = ref(''),
  items = ref([]),
  total = ref(0),
  count = ref(0),
  page = ref(0),
  query = ref('');
const question = ref(''),
  view = ref(-1),
  current = computed(() => items.value[view.value]);
let generation = 0,
  revision = 0,
  last = 0,
  lastSent = 0,
  timer,
  searchTimer,
  unlisten,
  disposed = false;
const errors = {
  invalid: '无法验证相册或照片。请确认文件格式，必要时从备份恢复。',
  password: '密码不正确，或相册的密钥信息已损坏。',
  weak: '请设置至少 12 个字符的密码。',
  image: '无法读取图片，请检查格式和大小。',
  extension: '请选择扩展名为 .pfvault 的私密相册文件。',
  exists: '文件已存在，请使用其他名称。原文件没有被覆盖。',
  busy: '无法独占打开文件，请先关闭其他正在使用它的程序。',
  export_extension: '请保留默认的图片扩展名。',
  partial: '写入未完成。目标位置可能留有未加密的部分文件，请检查。',
  batch: '一次最多选择 200 张照片。',
  storage: '无法读写文件，请检查磁盘空间和目录权限。',
};
function notice(text = '', error = false) {
  message.value = text;
  warning.value = error;
}
function failed(e) {
  if (e === 'locked') {
    lock();
    return;
  }
  notice(errors[e] || '操作未完成，请重试。', true);
}
function clearSecrets() {
  pass.value = old.value = confirmPass.value = '';
}
function reset() {
  clearSecrets();
  notice();
  creating.value = changing.value = false;
  if (!token.value) selected.value = '';
}
function erase() {
  generation++;
  revision++;
  clearTimeout(searchTimer);
  clearSecrets();
  token.value = '';
  query.value = '';
  items.value = [];
  total.value = count.value = page.value = 0;
  view.value = -1;
  question.value = '';
  covered.value = busy.value = changing.value = false;
  if (!creating.value) selected.value = '';
}
function lock() {
  const active = Boolean(token.value);
  erase();
  creating.value = false;
  selected.value = '';
  notice(active ? '相册已锁定。' : '');
  void invoke('vault_lock').catch(() => notice('无法确认后台锁定，请退出应用。', true));
}
function exit() {
  lock();
  emit('close');
}
function back() {
  if (covered.value || busy.value) {
    lock();
    return;
  }
  if (question.value) question.value = '';
  else if (current.value) view.value = -1;
  else if (changing.value || (!token.value && selected.value)) reset();
  else exit();
}
function globalLock(e) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'l') {
    e.preventDefault();
    e.stopImmediatePropagation();
    lock();
  }
}
function keys(e) {
  activity();
  if (e.key === 'Escape') {
    e.preventDefault();
    back();
    return;
  }

  if (!current.value || question.value || busy.value) return;
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault();
    void step(e.key === 'ArrowLeft' ? -1 : 1);
  }
}
function cmd(op, extra = {}) {
  return invoke('vault_command', { request: { op, token: token.value, ...extra } });
}
function activity() {
  if (!token.value) return;
  const now = Date.now();
  if (now - last >= 300000 || now < last) {
    lock();
    return;
  }
  last = now;
  if (!busy.value && now - lastSent > 5000) {
    const g = generation;
    lastSent = now;
    void cmd('activity').catch(() => {
      if (g === generation) lock();
    });
  }
}
async function choose(create) {
  if (busy.value) return;
  reset();
  busy.value = true;
  const g = generation;
  try {
    const opts = { filters: [{ name: 'Photo Fusion 私密相册', extensions: ['pfvault'] }] };
    const path = create
      ? await save({ ...opts, title: '新建私密相册', defaultPath: 'Private.pfvault' })
      : await open({ ...opts, title: '打开私密相册', multiple: false });
    if (!path || g !== generation) return;
    if (!create && !/\.pfvault$/i.test(path)) return failed('extension');
    selected.value = create && !/\.pfvault$/i.test(path) ? path + '.pfvault' : path;
    creating.value = create;
    await nextTick();
    passField.value?.focus();
  } catch {
    notice('文件选择未完成，请重试。', true);
  } finally {
    if (g === generation) {
      busy.value = false;
      await nextTick();
      passField.value?.focus();
    }
  }
}
function changeMode() {
  if (changing.value) return reset();
  reset();
  changing.value = true;
  nextTick(() => oldField.value?.focus());
}
async function submit() {
  if (busy.value) return;
  const g = generation;
  if (creating.value || changing.value) {
    if (Array.from(pass.value.trim()).length < 12) return failed('weak');
    if (pass.value !== confirmPass.value) return notice('两次输入的新密码不一致。', true);
  }
  busy.value = true;
  notice();
  const updating = changing.value;
  const payload = updating
    ? { password: old.value, replacement: pass.value }
    : { path: selected.value, password: pass.value };
  clearSecrets();
  try {
    const call = cmd(updating ? 'change' : creating.value ? 'create' : 'unlock', payload);
    payload.password = '';
    payload.replacement = '';
    const result = await call;
    if (g !== generation) return;
    if (updating) {
      reset();
      notice('密码已更新。请锁定后重新备份相册。');
      return;
    }
    creating.value = false;
    selected.value = '';
    token.value = result.token;
    last = lastSent = Date.now();
    await list(0);
  } catch (e) {
    if (g === generation) failed(e);
  } finally {
    if (g === generation) busy.value = false;
  }
}
async function list(index, position = -1) {
  const r = ++revision,
    g = generation;
  if (!token.value) return;
  try {
    const result = await cmd('list', { query: query.value, page: index });
    if (r !== revision || g !== generation) return;
    items.value = result.items;
    total.value = result.total;
    count.value = result.count;
    page.value = result.page;
    view.value = position === -2 ? items.value.length - 1 : position;
  } catch (e) {
    if (g === generation) failed(e);
  }
}
watch(query, () => {
  revision++;
  clearTimeout(searchTimer);
  if (token.value) searchTimer = setTimeout(() => list(0), 200);
});
watch(question, async (value) => {
  await nextTick();
  if (value) panel.value?.querySelector('.ask button')?.focus();
  else if (current.value) returnBtn.value?.focus();
});
function show(i) {
  view.value = i;
  notice();
  nextTick(() => returnBtn.value?.focus());
}
async function step(n) {
  if (!current.value || busy.value || question.value) return;
  const target = view.value + n;
  if (target >= 0 && target < items.value.length) show(target);
  else if (target < 0 && page.value) await list(page.value - 1, -2);
  else if (target >= items.value.length && (page.value + 1) * 24 < count.value) await list(page.value + 1, 0);
}
async function pick(op) {
  if (busy.value || !token.value) return;
  const g = generation;
  const id = current.value?.id || '';
  notice();
  covered.value = busy.value = true;
  await nextTick();
  try {
    if (g !== generation) return;
    const result = await cmd(op, { id });
    if (g !== generation) return;
    if (!result) return;
    if (op === 'export') {
      view.value = -1;
      notice('已导出未加密的原图。');
      return;
    }
    query.value = '';
    await nextTick();
    clearTimeout(searchTimer);
    await list(0);
    if (g === generation)
      notice(
        '已加密 ' +
          result.added +
          ' 张，重复 ' +
          result.duplicates +
          ' 张，跳过 ' +
          result.skipped +
          ' 张。' +
          (result.stopped ? '导入已中断，请检查文件及磁盘空间。' : ''),
        result.stopped || result.skipped > 0,
      );
  } catch (e) {
    if (g === generation) {
      view.value = -1;
      failed(e);
    }
  } finally {
    // Keep images unmounted until the native main window is foreground again.
    // WebView2 itself can remain unfocused after a native picker closes.
    if (g === generation) {
      let active = await cmd('foreground').catch(() => false);
      if (!active && g === generation && !document.hidden) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        if (g === generation) active = await cmd('foreground').catch(() => false);
      }
      if (g !== generation) return;
      if (document.hidden || active !== true) lock();
      else {
        covered.value = busy.value = false;
        await nextTick();
        if (g === generation) (returnBtn.value ?? panel.value?.querySelector('[data-vault-import]'))?.focus();
      }
    }
  }
}
async function confirmAction() {
  const op = question.value;
  question.value = '';
  if (op === 'export') return pick('export');
  if (busy.value || !current.value || op !== 'remove') return;
  const g = generation;
  busy.value = true;
  try {
    await cmd('remove', { id: current.value.id });
    if (g === generation) {
      view.value = -1;
      notice('已移除私密副本。');
      await list(page.value);
    }
  } catch (e) {
    if (g === generation) {
      view.value = -1;
      failed(e);
    }
  } finally {
    if (g === generation) busy.value = false;
  }
}
function blur() {
  if (covered.value) return;
  if (token.value || pass.value || old.value || confirmPass.value || selected.value) lock();
}
function visibility() {
  if (document.hidden) lock();
}
onMounted(async () => {
  panel.value.showModal();
  window.addEventListener('keydown', globalLock, true);
  window.addEventListener('blur', blur);
  document.addEventListener('visibilitychange', visibility);
  timer = setInterval(() => {
    if (token.value && (Date.now() - last >= 300000 || Date.now() < last)) lock();
  }, 1000);
  try {
    unlisten = await listen('vault-locked', () => {
      if (token.value) lock();
    });
    if (disposed) unlisten();
  } catch {
    if (!disposed) exit();
  }
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', globalLock, true);
  disposed = true;
  clearInterval(timer);
  clearTimeout(searchTimer);
  window.removeEventListener('blur', blur);
  document.removeEventListener('visibilitychange', visibility);
  unlisten?.();
  erase();
  void invoke('vault_lock').catch(() => {});
});
</script>

<style scoped>
dialog {
  --line: color-mix(in srgb, var(--color-base-content) 13%, transparent);
  --soft: color-mix(in srgb, var(--color-base-content) 69%, transparent);
  --accent: var(--color-primary);
  position: fixed;
  inset: 0;
  margin: auto;
  color: var(--color-base-content);
  background: var(--color-base-100);
  border: 1px solid var(--line);
  border-radius: 22px;
  box-shadow: 0 20px 80px #0004;
  width: min(1060px, 96vw);
  height: min(780px, 94vh);
  max-width: none;
  max-height: none;
  padding: 0;
  overflow: hidden;
  font-size: 14px;
}
dialog[open] {
  display: flex;
  flex-direction: column;
}
dialog::backdrop {
  background: #101720a8;
  backdrop-filter: blur(5px);
}
header,
footer,
.tools,
.choices {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 16px 24px;
  flex-wrap: wrap;
}
header {
  border-bottom: 1px solid var(--line);
  padding-block: 14px;
}
.badge-mark {
  color: var(--accent);
  width: 22px;
}
h1 {
  font-size: 18px;
  font-weight: 680;
}
.grow {
  flex: 1;
  min-width: 0;
}
button,
input {
  border: 1px solid var(--line);
  padding: 9px 15px;
  border-radius: 11px;
  min-height: 40px;
  font: inherit;
  color: inherit;
  background: var(--color-base-100);
}
button {
  cursor: pointer;
  font-weight: 600;
}
button:not(:disabled):hover {
  background: var(--color-base-200);
  border-color: var(--accent);
}
button:disabled {
  opacity: 0.45;
  cursor: default;
}
button.solid,
button.solid:hover {
  color: var(--color-primary-content);
  background: var(--accent);
  border-color: var(--accent);
}
button.solid:hover {
  filter: brightness(0.92);
}
input:focus-visible,
button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.plain {
  border-color: transparent;
  background: transparent;
}
.x {
  font-size: 25px;
  line-height: 1;
  padding: 4px 10px;
}
.entry {
  flex: 1;
  min-height: 0;
  overflow: auto;
  display: flex;
  padding: 20px;
}
.welcome,
.center,
.confirm {
  margin: auto;
  text-align: center;
  width: min(420px, 100%);
  display: grid;
  gap: 14px;
}
.center {
  padding: 20px;
}
.illustration {
  width: 176px;
  margin: auto;
  color: var(--accent);
}
h2 {
  font-size: 23px;
  font-weight: 700;
  line-height: 1.28;
}
p,
.sub {
  line-height: 1.7;
  color: var(--soft);
  overflow-wrap: anywhere;
}
.small,
.sub,
.hint {
  font-size: 13px;
}
form {
  display: grid;
  gap: 12px;
}
label {
  text-align: left;
  display: grid;
  gap: 5px;
  font-weight: 550;
}
input {
  font-weight: 400;
  min-width: 0;
}
.choices {
  padding: 4px 0;
}
.choices button {
  flex: 1;
  min-width: max-content;
  min-height: 44px;
}
.note {
  padding: 10px 22px;
  color: var(--color-base-content);
  background: var(--color-base-200);
  max-height: 100px;
  overflow: auto;
}
.warning,
.danger {
  color: color-mix(in srgb, var(--color-error) 68%, var(--color-base-content));
}
.hint {
  padding: 0 24px 12px;
}
.tools strong {
  font-size: 18px;
}
.tiles {
  flex: 1;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(164px, 100%), 1fr));
  align-content: start;
  gap: 15px;
  overflow: auto;
  padding: 8px 22px 24px;
}
.tile {
  padding: 4px;
  min-width: 0;
  display: grid;
  text-align: left;
  border-radius: 15px;
  gap: 4px;
}
.tile span,
.caption b {
  display: block;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.tile span {
  padding: 3px 6px 6px;
  font-weight: 500;
}
footer {
  padding-block: 10px;
  border-top: 1px solid var(--line);
}
.viewer,
.ask {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  background: var(--color-base-100);
  z-index: 1;
}
.stage {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 54px minmax(0, 1fr) 54px;
  align-items: center;
  grid-template-rows: minmax(0, 1fr);
  background: #111416;
}
.stage button {
  border: 0;
  font-size: 36px;
  color: white;
  background: transparent;
  padding-inline: 4px;
}
.stage button:hover:not(:disabled) {
  background: #ffffff25;
}
.counter {
  text-align: center;
  padding: 10px;
}
.ask {
  background: #0e1118b5;
  padding: 18px;
}
.confirm {
  padding: 26px;
  background: var(--color-base-100);
  border-radius: 18px;
}
@media (max-height: 680px) {
  .illustration {
    width: 105px;
  }
  .welcome {
    gap: 9px;
  }
  header {
    padding-block: 8px;
  }
}
@media (max-width: 600px) {
  .tools,
  header,
  footer {
    padding: 10px 12px;
    gap: 6px;
  }
  .tools .grow {
    flex-basis: 100%;
  }
  .tools input {
    width: 110px;
    flex: auto;
  }
  .hint {
    padding-inline: 12px;
  }
  .tiles {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    padding-inline: 12px;
    gap: 8px;
  }
  .stage {
    grid-template-columns: 35px minmax(0, 1fr) 35px;
  }
  button {
    padding-inline: 10px;
  }
  .confirm {
    padding: 16px;
  }
  .choices {
    gap: 6px;
  }
}
</style>
