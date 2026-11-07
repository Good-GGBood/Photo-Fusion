# Photo Fusion 0.7.1 登录兼容修复

0.7.0 桌面登录在账号密码已通过服务验证后，可能错误显示“登录凭据缺少账号编号”。原因是新版本 SimpleJWT 把 `user_id` 写成文本 `"1"`，桌面原实现只读取 JSON 整数 `1`。

0.7.1 的原生 Rust 登录、保存会话的恢复和令牌刷新共用同一个编号解析器，同时接受正整数及只含 ASCII 数字的文本。缺失、零、负数、小数、布尔值、带空格或超出 i64 范围的编号仍被拒绝。服务端继续验证令牌和权限，客户端读取编号不作为授权依据。

沿用固定 LibrePhotos 源码的 `packages/api-client/src/transport/jwt.ts` 兼容规则，没有更换认证服务、重置密码或新建用户数据库。使用原账号重新登录即可。

来源：[LibrePhotos 固定源码](https://github.com/LibrePhotos/librephotos/blob/3735817d309579eb17cd2051f8c353197f62857c/packages/api-client/src/transport/jwt.ts)、[SimpleJWT 5.5.0](https://github.com/jazzband/djangorestframework-simplejwt/blob/v5.5.0/rest_framework_simplejwt/tokens.py)。上游许可及版权说明保留。

回归测试直接编译产品的 `src-tauri/src/t_cloud/identity.rs`，通过 `scripts/test-cloud-identity/Cargo.toml` 独立运行。真实 API 检查使用空的隔离测试服务，运行 `scripts/test-cloud-login.py` 后，设置 `FUSION_AUTH_FIXTURE=work/cloud-login-fix/tokens.json`，再运行 `cargo test --manifest-path scripts/test-cloud-identity/Cargo.toml -- --include-ignored`，覆盖服务实际签发的登录和刷新令牌。私有测试令牌只保存在 work 中，不进入源码或便携包。

验证范围：编号兼容、错误输入拒绝、真实官方服务账号创建、登录、读取个人资料、令牌刷新、错误密码拒绝及 Windows 正式编译。用户在实际运行的 Windows 修复版中，使用原有 `pc` 账号确认可以成功登录；未将此项扩大为所有内嵌页面和手机备份的完整端到端验收。
