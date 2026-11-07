"""Real standalone API acceptance using an isolated, empty, generated library.

Reuses the official MIT smoke harness; no personal account or photos touched.
Requires build-time requests/psutil and the editable upstream fork in mobile-client.
"""
from pathlib import Path
import argparse
import json
import os
import sys
import uuid

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'mobile-client/apps/backend/scripts'))
import smoke_standalone as smoke


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--runtime', type=Path, required=True)
    args = parser.parse_args()
    work = ROOT / 'work' / ('librephotos-api-' + str(uuid.uuid4()))
    layout = smoke.Layout(work)
    layout.library.mkdir(parents=True)
    layout.logs.mkdir(parents=True)
    uploads = layout.photos / 'LibrePhotos-Uploads'; uploads.mkdir()
    web, *sidecars = smoke.free_ports(1 + len(smoke.SERVICES))
    env = smoke.app_environment(os.environ, dict(zip(smoke.SERVICES, sidecars, strict=True)))
    env['ALLOW_UPLOAD'] = 'true'
    app = smoke.App([str(args.runtime.resolve() / 'librephotos.exe')], layout, env)
    api = smoke.Api(f'http://127.0.0.1:{web}')
    try:
        app.start(web); smoke.wait_ready(app, api)
        initial = api.json('GET', '/api/firsttimesetup/')
        assert initial['isFirstTimeSetup'] is True, initial
        assert api.request('GET', '/api/manage/user/1/').status_code == 401
        user_id = smoke.log_in(app, api)
        smoke.check_tag(api, '1.4.0')
        configured = api.json('PATCH', f'/api/manage/user/{user_id}/', json={
            'scan_directory': str(layout.library), 'upload_directory': str(uploads)})
        assert Path(configured['scan_directory']) == layout.library, configured
        assert Path(configured['upload_directory']) == uploads, configured
        response = api.request('POST', '/api/scanphotos/', json={})
        assert response.status_code in (200, 202), response.text[:400]
        result = {'version': '1.4.0', 'ready': True, 'initialSetup': True, 'unauthorizedStatus': 401,
                  'jwtLogin': True, 'configureScanAndUpload': True, 'scanSubmissionHttp': response.status_code,
                  'scope': 'isolated empty test library; no AI model/task outcome claim'}
        (ROOT / 'work/librephotos-api-result.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
        print('LibrePhotos real API: setup, 401, JWT, scan/upload directories and scan submission passed.', flush=True)
    finally:
        smoke.clean_up(app)


if __name__ == '__main__': main()
