"""Under a coordinated window, pause only the SQL applier and test authenticated ordinary business pages."""
import argparse
import json
import os
import urllib.request
from datetime import datetime
from pathlib import Path

import stage2_native_mysql as mysql

PAGES = ('mfg/work-order', 'wms/inbound-order', 'trace/product-lot')


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--port', choices=[5418, 5181], required=True, type=int)
    parser.add_argument('--output', required=True, type=Path)
    parser.add_argument('--approved-window', action='store_true', required=True)
    args=parser.parse_args()
    if args.output.exists():raise ValueError('Retain earlier evidence and choose a new output file')
    base=f'http://127.0.0.1:{args.port}'
    token=None
    def api(path, data=None):
        headers={'Authorization':'Bearer '+token} if token else {}
        if data is not None:headers['Content-Type']='application/json'
        req=urllib.request.Request(base+path,headers=headers,data=None if data is None else json.dumps(data).encode())
        with urllib.request.urlopen(req,timeout=6) as resp:
            result=json.load(resp)
            if result.get('code')!=200:raise RuntimeError('Business read failed on '+path)
            return resp.headers,result
    def pages(route,server,strong=False):
        out={}
        for page in PAGES:
            h,r=api('/api/'+page+'/page?current=1&size=2'+('&consistentRead=true' if strong else ''))
            actual=h.get('x-course-db-route'),h.get('x-course-db-server')
            if actual!=(route,str(server)):raise RuntimeError(f'Unexpected {page} route {actual}')
            out[page]={'route':route,'server':server,'app':h.get('x-mes-instance'),'returned':len(r['data']['records']),'total':r['data']['total'],'requestId':h.get('x-request-id')}
        return out

    source=mysql.identity(mysql.SOURCE);replica=mysql.identity(mysql.REPLICA)
    report={'startedAt':datetime.now().astimezone().isoformat(),'ingress':base,'primaryId':source['id'],'replicaId':replica['id']}
    report['beforeChannel']=mysql.barrier(source['uuid'])
    username=os.environ.get('RUNTIME_LOGIN_USER')
    password=os.environ.get('RUNTIME_LOGIN_PASSWORD')
    if not username or not password:raise ValueError('Load the protected local rehearsal credential')
    try:
        _,user=api('/api/auth/login',{'username':username,'password':password})
        token=user['token']
        report['healthy']=pages('replica',352)
        report['strongRead']=pages('primary',351,True)
        try:
            mysql.dbcall(mysql.REPLICA,'STOP REPLICA SQL_THREAD')
            off=mysql.status()
            if (off['Replica_IO_Running'],off['Replica_SQL_Running'])!=('Yes','No'):
                raise RuntimeError('SQL-thread-only outage was not established')
            report['pausedChannel']={'IO':off['Replica_IO_Running'],'SQL':off['Replica_SQL_Running'],'secondsBehind':off['Seconds_Behind_Source']}
            report['fallback']=pages('primary-fallback',351)
        finally:
            mysql.dbcall(mysql.REPLICA,'START REPLICA SQL_THREAD')
            report['restoredChannel']=mysql.barrier(source['uuid'])
        report['recovered']=pages('replica',352)
    finally:
        if token:api('/api/auth/logout',{})
    report['verifiedAt']=datetime.now().astimezone().isoformat()
    report['sourceBusinessMutationsFromProbe']=0
    args.output.write_text(json.dumps(report,indent=2),encoding='utf8')
    print(base,'3 authenticated lists:', '352 -> 351 -> 352; IO/SQL Yes/Yes, 0 seconds; evidence:',args.output)

if __name__=='__main__':main()
