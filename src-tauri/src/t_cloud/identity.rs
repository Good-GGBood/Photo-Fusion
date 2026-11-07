//! Identity contract shared by login, persisted sessions and token refresh.
use base64::Engine;
use serde_json::Value;

pub(crate) fn claims(token: &str) -> Result<i64, String> {
    let encoded = token.split('.').nth(1).ok_or("服务返回的登录凭据无效")?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(encoded)
        .map_err(|_| "服务返回的登录凭据无效")?;
    let payload: Value = serde_json::from_slice(&bytes).map_err(|_| "服务返回的登录凭据无效")?;
    // SimpleJWT >= 5.5 writes "1"; older versions write 1. Match the pinned
    // LibrePhotos api-client jwt.ts contract, without accepting signs/fractions.
    // This is an identifier for /user/<id>/, never a substitute for server auth.
    let id = match &payload["user_id"] {
        Value::String(value) if !value.is_empty() && value.bytes().all(|b| b.is_ascii_digit()) => value.parse::<i64>().ok(),
        Value::Number(value) => value.as_i64(),
        _ => None,
    };
    id.filter(|id| *id > 0).ok_or("登录凭据缺少有效的账号编号，请检查图库服务版本。".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn token(payload: Value) -> String {
        format!("header.{}.signature", base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(serde_json::to_vec(&payload).unwrap()))
    }

    #[test]
    fn reads_current_string_and_legacy_number_ids() {
        for value in [json!("1"), json!(1), json!("42"), json!(42)] {
            assert!(claims(&token(json!({"user_id":value}))).is_ok());
        }
        assert_eq!(claims(&token(json!({"user_id":"42"}))).unwrap(),42);
    }

    #[test]
    fn reads_access_and_refresh_claims_with_unicode() {
        for kind in ["access", "refresh"] {
            assert_eq!(claims(&token(json!({"token_type":kind,"user_id":"7","name":"相册用户 ~?>"}))).unwrap(),7);
        }
    }

    #[test]
    fn rejects_missing_non_integer_non_positive_and_overflow_ids() {
        for value in [json!(null), json!(true), json!(""), json!(" 1"), json!("1 "), json!("+1"), json!("-1"), json!("1.5"), json!("abc"), json!(0), json!(-1), json!(1.5), json!("9223372036854775808"), json!([1])] {
            assert!(claims(&token(json!({"user_id":value}))).is_err(),"unexpected id: {value}");
        }
        assert!(claims(&token(json!({}))).is_err());
    }

    #[test]
    fn rejects_malformed_payloads() {
        for value in ["", "header", "header.!.signature", "header.bm90LWpzb24.signature", "header.bnVsbA.signature"] {
            assert!(claims(value).is_err());
        }
    }

    #[test]
    #[ignore = "requires FUSION_AUTH_FIXTURE from an isolated real LibrePhotos service"]
    fn reads_real_service_obtain_and_refresh_tokens() {
        let path=std::env::var("FUSION_AUTH_FIXTURE").expect("isolated fixture path");
        let fixture:Value=serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        let expected=fixture["userId"].as_i64().unwrap();
        for name in ["access","refresh","renewedAccess","renewedRefresh"] {
            assert_eq!(claims(fixture[name].as_str().expect("real token")).unwrap(),expected,"{name}");
        }
    }
}
