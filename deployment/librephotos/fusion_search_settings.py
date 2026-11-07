"""Per-account optional filtering for the existing shared semantic ranker."""

ALLOWED = (0.255, 0.26, 0.29, 0.32)
FIELD = 'fusion_search_min_similarity'


def validate(value):
    if value is None:
        return None
    if type(value) not in (float, int) or value not in ALLOWED:
        raise ValueError('相似度筛选设置无效')
    return float(value)


def get(cat, user_id):
    value = cat.setting(f'fusion.search.minimum.{int(user_id)}')
    if not isinstance(value, dict) or set(value) != {'value'}:
        return None
    try:
        return validate(value['value'])
    except ValueError:
        return None


def set_for_user(cat, user_id, value):
    value = validate(value)
    cat.setting(f'fusion.search.minimum.{int(user_id)}', {'value': value})
    return value
