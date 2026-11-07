// The backend evaluates the original native SQL rules. UI only describes them.
const fields={favorite:'收藏',tag:'标签',person:'人物',album:'原片目录',collection:'收藏集',date:'日期',taken_date:'拍摄日期',file_type:'文件类型',name:'文件名',file_name:'文件名',file_size:'文件大小',width:'宽度',height:'高度',flag:'选片状态'};
const operators={is:'是',is_not:'不是',has:'包含',not_has:'不包含',contains:'包含',not_contains:'不包含',empty:'为空',not_empty:'不为空',equals:'等于',before:'早于',after:'晚于',between:'介于',within:'最近',relative:'相对日期',on_this_day:'历史上的今天',gt:'大于',lt:'小于'};
export function ruleText(rule){const value=rule.value_label??(typeof rule.value==='boolean'?(rule.value?'是':'否'):typeof rule.value==='string'?rule.value:JSON.stringify(rule.value));return `${fields[rule.field]||rule.field} · ${operators[rule.operator]||rule.operator}${['empty','not_empty'].includes(rule.operator)?'':` · ${value}`}`;}
export function smartPage(value,selected){
  const count=selected?value?.photo_count:value?.count;
  if(!value||!Array.isArray(value.results)||!Number.isSafeInteger(count)||count<value.results.length||value.results.length>(selected?100:10)||!(value.next_cursor===null||typeof value.next_cursor==='string'&&value.next_cursor.length<=4096)||!Number.isSafeInteger(value.evaluated_at))throw new Error('规则分页响应无效');
  if(selected&&(value.album?.id!==selected||!Array.isArray(value.album.rules)))throw new Error('规则相册响应不一致');
  if(new Set(value.results.map(item=>item.id)).size!==value.results.length)throw new Error('规则结果包含重复编号');
  if(selected&&value.results.some(p=>typeof p.id!=='string'||typeof p.image_hash!=='string'||!['image','video'].includes(p.type)))throw new Error('规则照片响应无效');
  return {...value,count};
}
