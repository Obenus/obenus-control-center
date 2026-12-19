import os, sys, pathlib, importlib.util, unittest, time, tempfile, contextlib, io
from unittest.mock import patch
ROOT=pathlib.Path(__file__).resolve().parents[1]
P=pathlib.Path(os.environ.get('NOVA_1_5_1',str(ROOT/'upload/obenus-nova-1.5.1.py')))
s=importlib.util.spec_from_file_location('nova151',P);n=importlib.util.module_from_spec(s);s.loader.exec_module(n)
D='cuchilleriasimon.es';E='other.example'
BODY='[security2:error] ModSecurity: Output filter: Response body too large (over limit of 1048576, total not specified). [uri "/wp-admin/index.php"]'
AH='[proxy_fcgi:error] AH01075: Error dispatching request to : (passing brigade to output filters)'
def domain(name=D):return dict(name=name,monitor=True,logs=[],wordpress=False)
def state(domains=None):
    return {'web_health':{'domains':domains or [domain()],'last_discover':time.time(),'last_logs':1000,'last_http':1000,'baseline_done':True}}
def event(line,ts=1000):
    hits=n.web_health_classify_event(line,n.web_health_all_rules({}))
    return dict(domain=D,ts=ts,line=line,rule_ids=[x['id'] for x in hits],rules={x['id']:x for x in hits},component=n._wh_component_from_line(line))
def cycle(s,now=1001,cfg=None,force=None):
    p={};dt={}
    with patch.object(n,'_wh_global_logs',return_value=[]):
        n.run_web_health(dict({'web_health_enabled':True},**(cfg or {})),s,lambda k,m,t:p.update({k:dict(message=m,threshold=t)}),dt,now=now,force=force)
    return p,dt
def ok(*a,**k):return dict(ok=True,status=200,final_status=200,error=None,sample_ts=time.time())
def fail(*a,**k):return dict(ok=False,status=500,final_status=500,error='HTTP 500',error_class='http_500',sample_ts=time.time())
def seeded(s,rule='http_local',domain=D):
    k=n.web_health_incident_id(rule,domain)
    s['web_health']['incidents']={k:dict(id=k,rule_id=rule,domain=domain,severity='high',title='test incident',ok_streak=0,count=1,first_seen=950)}
    s['alerts']={k:dict(message='test incident',notified=True,normal=0)}
    return k
class NewAudit(unittest.TestCase):
    def setUp(self):
        p=patch.object(n,'_WH_TEST_ALLOW_PREFIXES',(tempfile.gettempdir(),));p.start();self.addCleanup(p.stop)
    def test_selftest(self):self.assertTrue(n.web_health_selftest()[0])
    def test_recovery_delivered_once(self):
        s=state();k=seeded(s);w=s['web_health'];w['http_fail']={D:2};w['http_domain']={D:{'ok':False,'error':'500'}}
        notifications=[]
        with patch.object(n,'web_health_http_probe',side_effect=ok),patch.object(n,'telegram',side_effect=lambda *a,**kw:notifications.append(a[1])),patch.object(n,'report_line'):
            for t,force in [(1001,{'http':True}),(1002,{'http':True}),(1003,{})]:
                p,_=cycle(s,t,force=force);n.apply_alert_transitions({},s,p,t,False)
        print('RECOVERY DELIVERY',len(notifications),'open alerts',list(s['alerts']),'history',len(w['history']))
        self.assertEqual(len(notifications),1);self.assertNotIn(k,s['alerts'])
    def test_modsec_standalone(self):
        inc=n.web_health_correlate([event(BODY)])
        self.assertTrue(any(x['rule_id']=='modsec_body' for x in inc))
    def test_apache_timestamp(self):
        sample='[Sat Dec 19 08:08:22.008539 2026] [security2:error] ModSecurity: Output filter: Response body too large'
        self.assertNotEqual(n._wh_parse_log_ts(sample,123),123)
    def test_unrelated_reset_not_correlated(self):
        inc=n.web_health_correlate([event(BODY),event('AH01075: Connection reset by peer',1001)])
        self.assertFalse(any(x['rule_id']=='corr_modsec_body' for x in inc))
    def test_log_threshold_across_runs(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'error.log';p.write_text('')
            s=state([dict(domain(),logs=[str(p)])]);w=s['web_health']
            _,c,_=n.web_health_read_incremental(str(p),{},4096);w['cursors']={str(p):c}
            for t in (1061,1121):
                with p.open('a') as f:f.write('PHP Warning: test\n'*10)
                probs,_=cycle(s,t,force={'logs':True})
            self.assertTrue(any('php_warning' in k for k in probs))
    def test_partial_raw_secret_not_persisted(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'error.log';p.write_text('')
            _,c,_=n.web_health_read_incremental(str(p),{},4096)
            p.write_text('Authorization: Bearer synthetic_secret')
            _,c,_=n.web_health_read_incremental(str(p),c,4096)
            self.assertNotIn('synthetic_secret',str(c))
    def test_json_secret(self):
        self.assertNotIn('synthetic_secret',n.sanitize_web_text('{"password":"synthetic_secret"}'))
    def test_loopback_rejected_by_default(self):
        with patch.object(n,'_wh_host_ips',return_value={'127.0.0.1','::1'}):
            self.assertTrue(n._wh_ip_blocked('127.0.0.1',set()))
    def test_dns_rebinding_pin(self):
        # verify opener is called with original name, not validated IP; no actual network
        from unittest.mock import MagicMock
        op=MagicMock();resp=op.open.return_value;resp.status=200;resp.read.return_value=b'OK'
        with patch.object(n,'_wh_resolve_allowed',return_value=(True,None,1,'93.184.216.34')),patch.object(n.urllib.request,'build_opener',return_value=op):
            n.web_health_http_probe('https://example.test/')
        req=op.open.call_args[0][0]
        self.assertEqual(req.host,'93.184.216.34');self.assertEqual(req.get_header('Host'),'example.test')
    def test_discovery_budget(self):
        s=state()
        def slow(*a,**k):time.sleep(.4);return [domain()]
        start=time.monotonic()
        with patch.object(n,'discover_plesk_web_domains',side_effect=slow):
            cycle(s,cfg={'web_health_max_seconds':.25},force={'discover':True})
        elapsed=time.monotonic()-start;print('DISCOVERY BUDGET',elapsed);self.assertLess(elapsed,.35)
    def test_old_log_rotation_tail(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/'error.log';p.write_text('')
            _,c,_=n.web_health_read_incremental(str(p),{},4096)
            p.write_text('PHP Fatal error: old tail\n');p.rename(p.with_suffix('.1'));p.write_text('new\n')
            lines,c,_=n.web_health_read_incremental(str(p),c,4096)
            self.assertIn('PHP Fatal error: old tail',lines)
    def test_disabled_no_new_alert(self):
        s=state();k=seeded(s);s['alerts'][k]['notified']=False
        p,_=cycle(s,cfg={'web_health_enabled':False})
        messages=[]
        with patch.object(n,'telegram',side_effect=lambda *a,**kw:messages.append(a[1])),patch.object(n,'report_line'):
            n.apply_alert_transitions({},s,p,1001,False)
        self.assertFalse(messages)
    def test_http_fallback_masks_tls(self):
        s=state();calls=[]
        def probe(url,*a,**kw):
            calls.append(url)
            if url.startswith('https'):return dict(ok=False,error='certificate',error_class='tls',sample_ts=time.time())
            return ok()
        with patch.object(n,'web_health_http_probe',side_effect=probe):
            cycle(s,force={'http':True})
        self.assertFalse(s['web_health']['http_domain'][D]['ok'])
    def test_auth_ok_masks_other_failed_endpoint(self):
        s=state()
        def probe(url,*a,**kw):
            return dict(ok=False,protected=True,error='HTTP 403',final_status=403) if url.endswith('/') else fail()
        with patch.object(n,'web_health_http_probe',side_effect=probe):
            cycle(s,cfg={'web_health_auth_ok_domains':[D],'web_health_extra_urls':{D:['https://'+D+'/app']}},force={'http':True})
        self.assertFalse(s['web_health']['http_domain'][D]['ok'])
    def test_endpoint_partial_round_recovery(self):
        s=state();w=s['web_health'];k=seeded(s)
        def probe(url,*a,**kw):
            if url.endswith('/app'):time.sleep(.15);return fail()
            return ok()
        with patch.object(n,'web_health_http_probe',side_effect=probe):
            for t in (1001,1002):
                cycle(s,t,cfg={'web_health_max_seconds':.05,'web_health_extra_urls':{D:['https://'+D+'/app']}},force={'http':True})
        self.assertIn(k,w['incidents'])
    def test_global_recovery_unrelated_sample(self):
        s=state([domain(E)]);w=s['web_health'];k=seeded(s,'global_stack','a.example,b.example')
        with patch.object(n,'web_health_http_probe',side_effect=ok):
            for t in (1001,1002):cycle(s,t,force={'http':True})
        self.assertIn(k,w['incidents'])
    def test_old_key_migration(self):
        s=state();w=s['web_health'];old='web_http_'+D
        w['incidents']={old:dict(id=old,rule_id='http_local',domain=D,severity='high',title='old',count=1)}
        w['http_fail']={D:2};w['http_domain']={D:{'ok':False,'error':'500'}}
        cycle(s)
        self.assertEqual(len(w['incidents']),1)
    def test_count_not_inflated_without_sample(self):
        s=state();k=seeded(s);w=s['web_health'];w['http_fail']={D:2};w['http_domain']={D:{'ok':False,'error':'500'}}
        count=w['incidents'][k]['count']
        cycle(s);self.assertEqual(w['incidents'][k]['count'],count)
    def test_duplicate_definitions(self):
        import ast,collections
        counts=collections.Counter(x.name for x in ast.parse(P.read_text()).body if isinstance(x,ast.FunctionDef))
        self.assertFalse([k for k,v in counts.items() if v>1])
if __name__=='__main__':unittest.main(verbosity=2)
