"""Photo Fusion host settings; inherit the official standalone configuration."""
from librephotos.settings.standalone import *  # noqa: F403
import os
import scipy

# Nuitka's compiled package has an empty search path for omitted submodules.
# Admit only our bundled, pinned fftpack compatibility files.
_scipy_extra = os.path.join(os.path.dirname(__file__), 'scipy')
if _scipy_extra not in scipy.__path__:
    scipy.__path__.append(_scipy_extra)

# libvips keeps an extra staged-file handle after the upload view closes its
# own handle. Apply the cache remedy through Django's middleware hook.
MIDDLEWARE = [*MIDDLEWARE, 'fusion_compat.UploadCompatibilityMiddleware']  # noqa: F405
if os.environ.get('PHOTO_FUSION_HOST_CONFIG'):
    MIDDLEWARE = [*MIDDLEWARE, 'fusion_host.DesktopCatalogMiddleware']
    REST_FRAMEWORK = {**REST_FRAMEWORK, 'DEFAULT_AUTHENTICATION_CLASSES': [
        'fusion_host.DesktopAuthentication', *REST_FRAMEWORK.get('DEFAULT_AUTHENTICATION_CLASSES', [])
    ]}
