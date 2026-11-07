export const shareFlags=[['can_download','允许下载原片'],['share_location','分享地点和 GPS'],['share_camera_info','分享相机与镜头信息'],['share_timestamps','分享拍摄时间'],['share_captions','分享照片说明'],['share_faces','分享已命名的人物']];
export const shareStatus={active:'有效',revoked:'已撤销',expired:'已过期',unavailable:'暂不可用'};
export function shareMediaKey(path){
 const match=typeof path==='string'&&path.match(/^\/api\/public\/fusion-shares\/([A-Za-z0-9_-]{32})\/media\/([a-f0-9]{64})\/(thumbnail|preview|video|motion)\/$/);
 if(!match)throw new Error('分享媒体地址无效');return `${match[1]}.${match[2]}.${match[3]}`;
}
export function shareOperation(){return `sharing:${crypto.randomUUID()}`;}
export async function copyShare(api,path){const value=await api('sharing-link',{path});await navigator.clipboard.writeText(value.url);return value.url;}
