"""Shared operation permissions, independent of the HTTP framework."""
import json


def permit(grant, action):
    if grant is not None and not json.loads(grant['permissions']).get(action, False):
        raise PermissionError({'upload':'此账号没有上传权限','edit':'此账号只有查看权限，不能整理照片','delete':'此账号没有删除或恢复权限','share':'此账号没有创建分享的权限，请在电脑手机连接设置中开启'}[action])
