"""Windows upload adapter for the unmodified official LibrePhotos binary.

libvips holds file handles in its operation cache, beyond UploadedFile.close().
Use the maintainer's remedy: https://github.com/libvips/pyvips/issues/249
"""
class UploadCompatibilityMiddleware:
    def __init__(self, get_response):
        import pyvips

        # can_decode() probes an upload with libvips. Its operation cache keeps
        # the staged file open even after UploadedFile.close() on Windows.
        # Disable that cache in the API process; thumbnail sidecars are separate.
        # https://github.com/libvips/pyvips/issues/249
        pyvips.cache_set_max(0)

        self.get_response = get_response

    def __call__(self, request):
        return self.get_response(request)
