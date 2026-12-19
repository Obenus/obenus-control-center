"""Offline regression tests for 1.5.7. No live server, network or Telegram."""
import os, pathlib, importlib.util, unittest, time, tempfile, contextlib, io
from unittest.mock import patch
ROOT=pathlib.Path(__file__).resolve().parents[1]
P=pathlib.Path(os.environ.get('NOVA_UNDER_TEST',str(ROOT/'upload/obenus-nova-1.5.7.py')))
spec=importlib.util.spec_from_file_location('nova157',P);n=importlib.util.module_from_spec(spec);spec.loader.exec_module(n)
D='cuchilleriasimon.es'
def domain(name=D, logs=None):
    return dict(name=name,monitor=True,logs=logs or [],wordpress=False)
def state(domains=None):
    return {'web_health':{'domains':domains or [domain()],'last_discover':time.time(),'last_logs':1000,'last_http':1000,'baseline_done':True,'log_backlog':False}}
def cycle(s,now=1001,cfg=None,force=None):
    p={};dt={}
    with patch.object(n,'_wh_global_logs',return_value=[]):
        n.run_web_health(dict({'web_health_enabled':True},**(cfg or {})),s,lambda k,m,t:p.update({k:dict(message=m,threshold=t)}),dt,now=now,force=force)
    return p,dt
def seed(s,rule='php_warning',**kw):
    k=n.web_health_incident_id(rule,D)
    s['web_health'].setdefault('incidents',{})[k]=dict(dict(id=k,domain=D,rule_id=rule,title='test',severity='medium',count=20,first_seen=950,last_seen=980,ok_streak=0,status='activa'),**kw)
    return k
def event(rule,line,domain=D,ts=1000):
    return dict(ts=ts,domain=domain,line=line,rule_ids=[rule],source='error_log',rules={})
class New(unittest.TestCase):
    def setUp(self):
        p=patch.object(n,'_WH_TEST_ALLOW_PREFIXES',(tempfile.gettempdir(),));p.start();self.addCleanup(p.stop)
        n._WH_LINE_HOLD.clear()
    def test_warning_not_fastcgi_outage(self):
        ids=[r['id'] for r in n.web_health_classify_event("AH01071: Got error 'PHP message: PHP Warning: Attempt to read property post_type on null'",n.web_health_all_rules({}),'error_log')]
        self.assertIn('php_warning',ids)
        self.assertNotIn('ah01071',ids)
        self.assertNotIn('php_notice',ids)
    def test_missing_script_not_fastcgi_outage(self):
        ids=[r['id'] for r in n.web_health_classify_event("AH01071: Got error 'Primary script unknown'",n.web_health_all_rules({}),'error_log')]
        self.assertNotIn('ah01071',ids)
    def test_apache_local_time(self):
        old=os.environ.get('TZ')
        try:
            os.environ['TZ']='CET-1';time.tzset()
            line='[Sat Dec 19 08:44:51.315186 2026] PHP Warning: test'
            self.assertEqual(n._wh_parse_log_ts(line,None),time.mktime((2026,12,19,8,44,51,0,0,-1)))
        finally:
            if old is None: os.environ.pop('TZ',None)
            else: os.environ['TZ']=old
            time.tzset()
    def test_warning_no_scan_no_recovery(self):
        s=state();k=seed(s)
        cycle(s,1001);cycle(s,1002)
        self.assertIn(k,s['web_health']['incidents'],'did not read logs at all')
    def test_warning_missing_log_no_recovery(self):
        with tempfile.TemporaryDirectory() as d:
            s=state([domain(logs=[str(pathlib.Path(d)/'missing.log')])]);k=seed(s)
            cycle(s,1061,force={'logs':True});cycle(s,1121,force={'logs':True})
            self.assertIn(k,s['web_health']['incidents'],'missing log cannot confirm absence')
    def test_warning_evicted_by_other_domain(self):
        s=state([domain(),domain('other.test')]);k=seed(s)
        s['web_health']['event_buf']=[event('php_warning','PHP Warning: original',ts=990) for _ in range(20)]+[event('php_fatal','PHP Fatal error: other',domain='other.test') for _ in range(500)]
        cycle(s,1001);cycle(s,1002)
        self.assertIn(k,s['web_health']['incidents'],'20 warnings still inside time window')
    def test_old_log_does_not_trigger_fallback(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'error.log';p.write_text('')
            s=state([domain(logs=[str(p)])]);now=time.time()
            _,c,_=n.web_health_read_incremental(str(p),{},4096);s['web_health']['cursors']={str(p):c}
            old=time.strftime('[%a %b %d %H:%M:%S %Y]',time.localtime(now-3600))
            p.write_text(old+' PHP Fatal error: stale record\n')
            cycle(s,now,force={'logs':True})
            self.assertNotIn(n.web_health_incident_id('php_fatal',D),s['web_health']['incidents'])
    def test_expected_403_old_evidence_not_close_dns_failure(self):
        s=state();k=seed(s,'http_local',what='HTTP 403')
        s['web_health']['http_domain']={D:dict(ok=False,status=None,final_status=None,error='DNS failure',sample_ts=1000,complete=True)}
        cycle(s,1001,cfg={'web_health_auth_ok_domains':[D]})
        self.assertIn(k,s['web_health']['incidents'],'DNS failure is not expected authentication')
    def test_warning_recovery_after_two_actual_scans(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'error.log';p.write_text('')
            s=state([domain(logs=[str(p)])]);k=seed(s)
            _,c,_=n.web_health_read_incremental(str(p),{},4096);s['web_health']['cursors']={str(p):c}
            cycle(s,1061,force={'logs':True});cycle(s,1121,force={'logs':True})
            self.assertNotIn(k,s['web_health']['incidents'])
            self.assertIn(k,s['web_health']['verified_recoveries'])
if __name__=='__main__':unittest.main(verbosity=2)
