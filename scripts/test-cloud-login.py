"""Generate JWT fixtures from an EMPTY isolated loopback LibrePhotos service.
Run scripts/test-cloud-integration.py first. Never use a personal account/database.
Then run the shared native Rust identity tests with FUSION_AUTH_FIXTURE set to
work/cloud-login-fix/tokens.json. No credentials or tokens are printed.
"""
from pathlib import Path
from urllib.parse import urlparse
import base64, json, secrets
import requests

ROOT = Path(__file__).resolve().parent.parent

def claims(token):
    value=token.split('.')[1]
    return json.loads(base64.urlsafe_b64decode(value+'='*(-len(value)%4)))

def main():
    qa=json.loads((ROOT/'work/desktop-integration/qa-service.json').read_text(encoding='utf-8'))
    base=qa['url']
    assert urlparse(base).hostname=='127.0.0.1', 'Only isolated loopback test services are allowed'
    assert (Path(qa['work'])/'data').is_dir()
    def api(method,path,body=None,access=None):
        response=requests.request(method,base+'/api/'+path,json=body,headers={'Authorization':'Bearer '+access} if access else {},timeout=25)
        response.raise_for_status()
        return response.json()
    assert api('GET','firsttimesetup/')['isFirstTimeSetup'] is True, 'Refuse to touch an existing account database'
    password=secrets.token_urlsafe(24)
    account={'username':'fusionqalogin','password':password,'email':'qa@example.invalid','first_name':'','last_name':''}
    created=api('POST','user/',account)
    tokens=api('POST','auth/token/obtain/',{'username':account['username'],'password':password})
    payload=claims(tokens['access'])
    expected=int(payload['user_id'])
    assert expected>0
    assert payload['user_id']==str(expected), 'The official current runtime should reproduce the string-id regression'
    user=api('GET',f'user/{expected}/',access=tokens['access'])
    assert user['username']==account['username']
    renewed=api('POST','auth/token/refresh/',{'refresh':tokens['refresh']})
    assert api('GET',f'user/{expected}/',access=renewed['access'])['id']==expected
    denied=requests.post(base+'/api/auth/token/obtain/',json={'username':account['username'],'password':'incorrect-test-password'},timeout=25)
    assert denied.status_code==401
    folder=ROOT/'work/cloud-login-fix';folder.mkdir(parents=True,exist_ok=True)
    fixture={'userId':expected,**tokens,'renewedAccess':renewed['access'],'renewedRefresh':renewed.get('refresh',tokens['refresh'])}
    (folder/'tokens.json').write_text(json.dumps(fixture),encoding='utf-8')
    report={'scope':'Real isolated official LibrePhotos 1.4.0 HTTP APIs; no native WebView cookie or UI interaction claim','claimType':type(payload['user_id']).__name__,'originalParserWouldFail':isinstance(payload['user_id'],str),'signup':True,'login':True,'authenticatedProfile':True,'refresh':True,'renewedProfile':True,'wrongPasswordStatus':denied.status_code,'personalDataUsed':False}
    (folder/'api-verification.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
    print('Real LibrePhotos signup, string-ID JWT login, authenticated profile, refresh and wrong-password 401 passed.')

if __name__=='__main__':main()
